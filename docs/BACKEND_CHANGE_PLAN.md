# Backend Change Plan

## Purpose and status

This plan maps mobile client requirements to the current backend source. Implementation paths for steps 2-11 are present; step 1 records proposed contract decisions but still needs owner agreement. Step 12 has rollout and migration tooling, but item-price, auth-token, invoice-number, and reliability migrations have not been run. Deployment, owner sign-off, and runtime/integration verification remain pending. These statements describe this checkout, not a deployed environment. The API retains `GET /api/invoice/all` and `POST /api/invoice/send`; invoice writes prefer `POST /api/invoice/create` and `PUT /api/invoice/:invoiceId`, with deprecated `POST /api/invoice/edit` compatibility.

For the existing single-merchant data model, use the authenticated user's `_id` as the tenant key (`merchant`). If the product intends multiple users to share one account, agree on the canonical tenant identifier before implementing tenant-scoped indexes or authorization.

## Step-by-step implementation status

### 1. Agree and publish the target contract

**Status: contract decisions documented in this repository; external owner sign-off and deployment remain pending.**

1. Tenant for this implementation is the authenticated merchant user's `_id`, stored as `merchant`. `organizationId` is not used for invoice scoping.
2. New invoice numbers use `INV-000001` format and a monotonically increasing per-merchant sequence that does not reset by year.
3. An atomic counter increment reserves each number. Gaps are allowed if invoice insertion fails; numbers are never reused. A unique `{ merchant, number }` index is the final collision guard. This uses the plan's atomic-allocation fallback rather than requiring multi-document transactions for number allocation.
4. `POST /api/invoice/create` creates and returns the canonical number. `PUT /api/invoice/:invoiceId` updates an invoice scoped to the authenticated merchant. `POST /api/invoice/edit` is a migration adapter; it requires `invoiceId` for updates and rejects a client-supplied number without an ID. Submitted number is never used as an update key.
5. Publish the proposed contract in `src/docs/API.md`, Swagger schemas, and controller route docs. Those source documents are not evidence of external owner approval or deployment.

**Acceptance status:** route and schema documentation is updated. Tenant semantics and the migration/release sequence still require backend/client owner approval before production rollout.

**Acceptance:** backend and mobile owners approve example requests/responses and migration sequencing.

### 2. Fix tenant ownership checks

**Status: implemented for invoice create/update and PDF/send lookup.**

1. Invoice create/update queries the customer by both `_id` and authenticated `merchant`.
2. Every referenced item is checked against the authenticated merchant. Invoice writes use allow-listed fields; bounds are applied to line count, quantity, and numeric amount inputs.
3. PDF/send lookup scopes the payment and invoice to the authenticated merchant, then checks the populated customer and item ownership.
4. Update lookup uses both invoice ID and merchant. Foreign/missing invoice, customer, item, and payment references are not returned as accessible records.
5. Update cannot change invoice number, merchant, payment relationship, or customer. Legacy input `number` is accepted only for transition compatibility and is ignored; `/edit` rejects a number without `invoiceId` to avoid silently creating another invoice.

**Acceptance status:** enforced in the active source paths. Integration verification remains pending.

**Acceptance:** cross-merchant customer, item, invoice, and payment IDs cannot be read, attached, updated, or sent through any route.

### 3. Replace client-assigned invoice numbers with atomic allocation

**Status: implemented in source; additive migration, deployment, then legacy-index cleanup remain pending.**

1. Added a per-merchant `InvoiceCounter` with an atomic `$inc` allocator.
2. Uses the documented atomic-allocation fallback: a number can be skipped if invoice persistence fails, and collision against an existing invoice retries with the next number. This avoids number reuse and concurrent duplicate allocation without requiring MongoDB transactions.
3. The model declares a unique `{ merchant: 1, number: 1 }` index. `scripts/migrateInvoiceNumberIndexes.js` checks per-merchant duplicates, seeds counters from existing `INV-<digits>` values, and creates the new index additively. Apply it before deploying the new server code; after deployment is confirmed, explicitly use `--finalize-legacy-indexes` to drop the old global/number-customer indexes.
4. Create assigns the number server-side. Update uses invoice ID plus merchant; number-based upsert has been removed.
5. Create/update return the canonical invoice document and assigned number.

**Acceptance status:** source paths are implemented. Concurrent allocation and migration are not runtime-verified; deploy only after additive indexes/counters succeed, and finalize legacy indexes after the new code is live.

**Acceptance:** concurrent creates for one tenant receive distinct numbers and different tenants may use the same number. Failed inserts do not reuse a reserved number. Create retry behavior is covered under step 5; runtime verification remains pending.

### 4. Make invoice calculations server-authoritative

**Status: implemented in source for new/updated invoices; accounting policy and legacy data migration still need owner review.**

1. `src/utils/money.js` uses integer minor units (`BigInt`) for calculations and persists invoice and catalog monetary values as MongoDB `Decimal128`; monetary response fields are decimal strings. Currency and precision derive from the merchant's `base_currency` and `Intl` currency metadata. Existing item prices are migrated by `npm run migrate:item-prices-decimal128` (dry-run, backup, then `-- --apply`); conversion cannot recover precision already lost when the old number was saved.
2. Item `price` is the catalog unit price. `taxRateBps` is an optional integer from 0 to 10000 (basis points). Invoice `discount` is a fixed currency amount, allocated proportionally across lines using largest remainder, with ties resolved by line order. Tax is calculated on each line after allocated discount and rounded half-up to the currency's minor unit. Submitted subtotal/line subtotal/total are accepted for request compatibility but ignored.
3. Create/update request inputs are customer, issue/due dates, item IDs and quantities, plus optional discount. Server loads owned item prices and tax rates; current customer and item details are copied into a versioned draft snapshot. The client must not submit authoritative prices or tax settings.
4. First send freezes `issuedSnapshot`; PDF export uses that snapshot. Once frozen, the invoice cannot be edited. Legacy invoices without snapshots use a best-effort snapshot from current referenced records when sent; historical accuracy for those records cannot be reconstructed automatically.
5. Item create/update accepts `taxRateBps`. Review catalog tax configuration and the fixed-discount policy with the product/accounting owner before rollout.

**Acceptance status:** calculation and snapshot paths and item price migration are present in source. Cross-platform rounding, migration results, and legal/accounting policy review remain unverified.

### 5. Add idempotency to create and send

**Status: implemented in source; unique indexes must be migrated before deployment.**

1. `POST /api/invoice/create`, create-through-legacy `POST /api/invoice/edit`, and `POST /api/invoice/send` require `Idempotency-Key` (8–128 ASCII letters, digits, `.`, `_`, `:`, or `-`). Scope is authenticated tenant plus operation. Reuse a key only for retries of the identical logical request.
2. `IdempotencyRecord` stores request hash, processing lease, completed response, and expiry. Matching completed requests replay the saved result; body mismatch returns 409; an active operation returns 409. Records expire after 24 hours. Invoice creation also stores its key/hash on the invoice with a unique partial index, allowing recovery after the generic record expires or a process stops after invoice insertion.
3. Delivery keys/results are retained in `invoice_deliveries`; one active/unresolved delivery per invoice is enforced by a unique partial index. A definite failed send can be intentionally retried with a new key. An ambiguous provider outcome is not automatically retried.
4. The implementation uses persistent unique claims, leases, and resource-level recovery instead of a MongoDB multi-document transaction. It does not promise atomic commit across invoice and idempotency record; the resource-level key is the create recovery mechanism.

**Acceptance status:** code is present. Run `npm run migrate:invoice-reliability-indexes` in dry-run mode, resolve reported conflicts, back up, then use `npm run migrate:invoice-reliability-indexes -- --apply` before deploying. Retry and concurrency behavior is not integration-tested.

### 6. Define invoice delivery states and retry behavior

**Status: implemented in source; provider configuration, operations workflow, and database indexes must be verified before deployment.**

1. `invoice_deliveries` records `queued`, `sending`, `sent`, `failed`, or `outcome_unknown`, attempt count, timestamps, provider message ID, and bounded error metadata. `POST /api/invoice/send` returns its delivery DTO; `GET /api/invoice/:invoiceId/delivery` returns account-scoped history.
2. `sent` is recorded only after Nodemailer reports the target recipient in its accepted list. Send URLs use configured `frontendUrl`, not the incoming Host header.
3. Responses expose stable codes for key conflicts, active deliveries, provider rejection/failure, and unknown outcome. Definite failures release the active invoice lock and permit intentional retry with a new key. Network errors that may occur after provider acceptance become `outcome_unknown`; the lock remains, and operators must reconcile provider logs before resolving/retrying. There is not yet an admin reconciliation endpoint.
4. Queue/attempt/failure/acceptance audit events use durable audit writes. Audit metadata avoids message body and recipient address. A post-acceptance audit failure is logged and does not change accepted provider state.

**Acceptance status:** implementation and endpoints are present; SMTP/provider behavior, audit persistence under outage, and recovery operations have not been integration-tested.

### 7. Formalize invoice lifecycle and immutable history

**Status: implemented in source; existing records need rollout inventory and runtime verification. The client invoice form is reported to block issued-invoice edits; client source is outside this repository and this was not independently verified.**

1. Statuses are `draft`, `issued`, `paid`, `void`, and `archived`. Partial payments are not supported. First successful provider acceptance moves draft to issued; payment completion moves issued to paid. Draft/issued can be voided or archived; paid can only be archived; void can be archived; archived is terminal. Refunds do not rewrite paid history.
2. Drafts may be edited. Once an issued snapshot has been frozen, accounting fields cannot be edited even if provider acceptance is uncertain. Issued/paid values are retained for history; corrections require void/archive and a separate replacement invoice process.
3. `DELETE /api/invoice/:invoiceId` archives; no hard delete is exposed. `PATCH /api/invoice/:invoiceId/status` supports void/archive with an optional reason.
4. Invoice document status history records actor, transition, reason, and timestamp in the same MongoDB document update. Durable audit log events are also written for user-initiated transitions and payment completion. The active-delivery check and status update are separate operations, so a send/archive race is still possible and should be closed with an atomic claim or transaction before relying on this as a strict invariant.
5. Draft save captures a customer/item snapshot; first send freezes `issuedSnapshot`. PDF/export reads the frozen snapshot.

**Acceptance status:** transitions and snapshot restrictions are present. Existing statusless records need an inventory review; no status backfill is automatic because old sent state cannot be inferred reliably.

### 8. Add paginated invoice list and detail APIs

**Status: implemented in source; query performance and deployed-contract verification remain pending. The client now reports bounded pagination/detail/status API support, not independently verified in this repository.**

1. `GET /api/invoice/all` now uses bounded `limit` (1–100) and `skip` (max 10000); it supports text search, status, issue-date range, and allow-listed sort fields/order.
2. List rows are compact and include customer, payment, and latest delivery summaries. Pagination returns `limit`, `skip`, `total`, and `hasMore`.
3. `GET /api/invoice/:invoiceId` returns a tenant-scoped detail with snapshot and related records. Search/customer queries and related records remain tenant-scoped.
4. Compound tenant/date/status indexes are included in the reliability index migration. Validate explain plans and latency with production-like data before adding further indexes.

**Acceptance status:** bounded query code and indexes are present. Offset pagination can shift during concurrent inserts; use cursor pagination if measurements show this is problematic.

### 9. Complete authentication and session behavior

**Status: implemented in source; migration, mail configuration, and client adoption remain pending.**

1. Defaults are 15-minute access tokens and 7-day refresh tokens, configurable through `JWT_ACCESS_EXPIRATION` and `JWT_REFRESH_EXPIRATION`. Password inputs are preserved exactly and bcrypt-hashed.
2. Refresh rotates the refresh token, marks its predecessor consumed, retains a family marker, and revokes the family when a consumed token is reused. The response is `{ accessToken, refreshToken, tokenType, expiresIn }`; the rotated refresh is also sent in supported headers/cookies. Rotation uses atomic compare-and-set on the predecessor, but successor creation and access-token persistence are not one MongoDB transaction.
3. Logout revokes the presented refresh token; logout-all and password reset revoke all dedicated refresh-token records and user access tokens.
4. Password reset uses a generic request response, hashed one-time tokens (30-minute expiry), and session revocation. Email verification uses hashed one-time tokens (24-hour expiry). Verification status is recorded but is not yet required for login.
5. Refresh tokens are stored as SHA-256 hashes for new sessions. After deploying code that reads both formats, `npm run migrate:auth-token-storage` reports normalized-email conflicts, hashes legacy refresh token records, and removes raw refresh tokens from `User.tokens`.
6. Native clients can use response body or `x-refresh-token`; browser clients can use the configured HTTP-only cookies.

**Acceptance status:** flows are present. Verify concurrent refresh/reuse and email delivery in a non-production environment; existing raw-token cleanup migration and client rollout remain pending.

### 10. Make list/reporting semantics explicit

**Status: implemented in source and API documentation; accounting/date data review remains pending.**

1. Date filters are UTC instants with a maximum 366-day range; omitted ranges default to the most recent 366 days. Revenue dates use `paid_on`, then `processedAt`, then legacy `createdAt`; monthly trends group by UTC month.
2. Revenue includes completed payments; payment analytics include all statuses; invoice aging includes issued invoices and uses issue date for filtering and elapsed UTC days past due for buckets; outstanding includes issued invoices; top customers excludes void/archived invoices (and can include legacy invoices without a status).
3. Reports group by currency and never convert or sum across currencies. Top customer totals are split per currency.

**Acceptance status:** implemented; confirm definitions with product/accounting owners and inspect legacy payment timestamps/currency values.

### 11. Standardize operational responses and logs

**Status: implemented in source and API docs; infrastructure-level log review remains pending.**

1. `X-Correlation-ID` is the single public request identifier. The server validates or generates it, echoes it, and includes it in response metadata and request logs. Responses include `X-API-Version: 1`.
2. Error envelopes have stable top-level `code` plus compatible `message`; unspecified errors use `HTTP_<status>`.
3. General request logs omit IP, user-agent, query string, request body, and error message. Logger metadata redacts keys associated with credentials, personal data, and money.
4. `/api` currently emits `X-API-Version: 1`; a future `/api/v2` breaking-change route family is a documented policy, not implemented. The 90-day notice period is also a policy, not automatically enforced. The legacy `/invoice/edit` route sends `Deprecation: true` and a successor `Link` header; no sunset date is set.
5. Limits and `Retry-After` behavior are documented: general 100/15m, login/register 5/15m, refresh 30/15m, recovery 5/hour, send 10/hour per IP.

**Acceptance status:** source contracts are present. Verify reverse-proxy behavior, log sinks, and actual rate-limit handling in deployment.

### 12. Migrate safely and release in stages

**Status: rollout tooling and sequence documented; database changes and deployment are pending.**

1. `npm run audit:invoice-migration-readiness` performs a read-only inventory of duplicate tenant numbers, missing ownership fields, invalid/missing totals, customer/item ownership mismatches, total BSON types, and invoices without snapshots/status. Resolve ambiguous legacy status/snapshot records manually.
2. Run dry-runs and back up before applying item-price, invoice-number, and reliability-index migrations. Add the scoped number index/counters while old code remains; deploy the new code; then remove legacy number indexes. Run the auth-token hash migration after the new code is live so old token records remain readable through the transition.
3. Roll out API/client changes in staging, then a small production cohort, then general availability. Existing fields/routes remain compatible during transition; no destructive data migration should precede backup and owner review.
4. This implementation uses staged deployment rather than a runtime feature-flag framework. Rollback after per-tenant duplicate invoice numbers exist is forward-only; retain the pre-migration database backup and old application artifact.
5. Monitor duplicate-key errors, idempotency conflicts, delivery outcomes/unknowns, refresh reuse events, rate limits, report currency groups, and list latency. No monitoring dashboards or alert rules are included in this change set.

**Acceptance status:** scripts are idempotent/read-only by default and rollout policy is documented. No migration has been run and no deployment metrics are available.

## Current code areas to update

- Invoice model, counter, and indexes: `models/invoice.js`, `models/invoiceCounter.js`
- Invoice routes and request validation: `src/controllers/invoiceController.js`, `src/validations/invoiceValidations.js`
- Invoice business logic and export/send: `src/services/invoiceService.js`
- Invoice queries and statistics: `src/repositories/invoiceRepository.js`
- Auth/session logic and refresh persistence: `src/services/authService.js`, `src/repositories/refreshTokenRepository.js`, `models/refreshToken.js`, `models/user.js`
- Rate limits and request/error handling: `src/config/security.js`, `src/middlewares/requestContext.js`, `src/middlewares/errorHandler.js`, `src/helpers/responseHelper.js`
- API docs/schemas: `src/docs/API.md`, `src/config/swagger.js`, `src/contracts/dto.schemas.js`
- Invoice index/counter migration: `scripts/migrateInvoiceNumberIndexes.js` (`npm run migrate:invoice-number-indexes`)

## Release gate

Before production rollout, backend and mobile owners should sign off on the contract and migration plan. Add integration coverage for concurrent invoice creation, retries with matching/mismatching idempotency keys, cross-tenant access attempts, decimal rounding, immutable exports, send provider failures, refresh rotation/reuse, and paginated filtering. This document proposes that verification; it does not claim those checks have been run.
