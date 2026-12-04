# Backend Change Plan

## Purpose and status

This plan maps mobile client requirements to backend code. Steps 1-6 are implemented in source, but the number and reliability index migrations, deployment, and integration verification remain pending. Steps 7-12 remain proposed or partially implemented as described below. The API retains `GET /api/invoice/all` and `POST /api/invoice/send`; invoice writes prefer `POST /api/invoice/create` and `PUT /api/invoice/:invoiceId`, with a deprecated `POST /api/invoice/edit` adapter.

For the existing single-merchant data model, use the authenticated user's `_id` as the tenant key (`merchant`). If the product intends multiple users to share one account, agree on the canonical tenant identifier before implementing tenant-scoped indexes or authorization.

## Step-by-step implementation status

### 1. Agree and publish the target contract

**Status: contract decisions documented in this repository; external owner sign-off and deployment remain pending.**

1. Tenant for this implementation is the authenticated merchant user's `_id`, stored as `merchant`. `organizationId` is not used for invoice scoping.
2. New invoice numbers use `INV-000001` format and a monotonically increasing per-merchant sequence that does not reset by year.
3. An atomic counter increment reserves each number. Gaps are allowed if invoice insertion fails; numbers are never reused. A unique `{ merchant, number }` index is the final collision guard. This uses the plan's atomic-allocation fallback rather than requiring multi-document transactions for number allocation.
4. `POST /api/invoice/create` creates and returns the canonical number. `PUT /api/invoice/:invoiceId` updates an invoice scoped to the authenticated merchant. `POST /api/invoice/edit` is a migration adapter; it requires `invoiceId` for updates and rejects a client-supplied number without an ID. Submitted number is never used as an update key.
5. Publish the contract in `src/docs/API.md`, Swagger schemas, and controller route docs. Other contract decisions from later steps (accounting, lifecycle, pagination, errors/versioning) remain open and must not be inferred from this numbering contract.

**Acceptance status:** route and schema documentation is updated. Coordinate tenant semantics and the migration/release sequence with the backend owner before production rollout.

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

### 3. Replace client-assigned invoice numbers with transactional allocation

**Status: implemented in source; database migration must be run before rollout.**

1. Added a per-merchant `InvoiceCounter` with an atomic `$inc` allocator.
2. Uses the documented atomic-allocation fallback: a number can be skipped if invoice persistence fails, and collision against an existing invoice retries with the next number. This avoids number reuse and concurrent duplicate allocation without requiring MongoDB transactions.
3. The model declares a unique `{ merchant: 1, number: 1 }` index. `scripts/migrateInvoiceNumberIndexes.js` checks for per-merchant duplicates, seeds counters from existing `INV-<digits>` values, creates the new index, then drops legacy global/number-customer indexes. Run dry-run first, review, back up, and apply before deploying the new server code.
4. Create assigns the number server-side. Update uses invoice ID plus merchant; number-based upsert has been removed.
5. Create/update return the canonical invoice document and assigned number.

**Acceptance status:** source paths are implemented. Concurrent allocation and migration are not runtime-verified; do not deploy until the index migration is applied successfully.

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

1. Define `draft`, `issued`, `partially_paid` (if supported), `paid`, `void`, and `archived` semantics and allowed transitions.
2. Permit draft edits; prohibit rewriting accounting fields on issued/paid invoices. Use credit/void flows for corrections where legally/product-required.
3. Define deletion rules. Prefer soft-delete/archive for records with accounting history.
4. Store status transition audit events and actor/timestamp/reason.
5. Clarify whether customer/item snapshots are created on draft save or issue; issued records must use a stable snapshot.

**Acceptance:** invalid transitions are rejected consistently and issued/paid invoice history remains explainable and exportable.

### 8. Add paginated invoice list and detail APIs

1. Add bounded pagination (cursor preferred for large/changing lists; otherwise capped `limit` and `skip`).
2. Add tenant-scoped search, status/date filters, and allow-listed sort fields/directions.
3. Return a compact response with invoice ID, number, status, dates, customer summary, total, currency, and payment/delivery summaries. Do not populate full customer/item records for every row.
4. Return pagination metadata and a stable invoice detail endpoint for full snapshot data.
5. Add indexes based on measured query patterns, including tenant plus common sort/filter fields.

**Acceptance:** list results are bounded, stable under pagination, scoped to the tenant, and the mobile client can render rows without fetching every record.

### 9. Complete authentication and session behavior

1. Keep password hashing and configured access/refresh expiration, but document exact expiry and token storage expectations.
2. Rotate refresh tokens on every successful refresh in one atomic operation. Revoke the old token and store a token-family/reuse marker; on reuse, revoke the family/session and require re-authentication.
3. Revoke the current refresh session on logout and all sessions on logout-all in both the refresh-token store and legacy token representation during migration.
4. Add password reset and email verification token flows with one-time use, expiry, rate limits, and audit events.
5. Return a stable typed refresh DTO. Decide whether mobile clients use secure headers/body storage while browser clients use HTTP-only cookies; avoid requiring cookies for native clients.
6. Migrate away from storing raw refresh tokens in multiple user documents where practical; store a hash of refresh tokens at rest.

**Acceptance:** stolen/reused refresh tokens cannot silently extend a session; logout/reset actions revoke the intended session(s); mobile receives a stable response shape.

### 10. Make list/reporting semantics explicit

1. Preserve existing aggregate endpoints where useful, but document date basis, timezone, status inclusion, and currency handling for each metric.
2. Never sum values across currencies without conversion; return per-currency aggregates or an explicitly defined conversion basis.
3. Add aggregate endpoints only where client aggregation over paginated data cannot answer the question.
4. Include supported filters and bounded date ranges.

**Acceptance:** analytics definitions are documented and totals cannot silently mix currency or date semantics.

### 11. Standardize operational responses and logs

1. Keep correlation IDs and decide on a single public header (`X-Request-ID` or `X-Correlation-ID`); echo it in every response and include it in logs.
2. Add stable error `code` fields while retaining human-readable `message` fields for compatibility.
3. Remove request bodies, invoice payloads, passwords, tokens, email addresses, and financial details from general logs. Log identifiers and redacted metadata only.
4. Add API versioning and deprecation policy to API docs and Swagger.
5. Document rate limits, `Retry-After`, and limits for login, refresh/reset, invoice send, and other expensive operations.

**Acceptance:** support can trace a request by ID and clients can branch on error codes without parsing messages; logs do not expose credentials or unnecessary personal/financial data.

### 12. Migrate safely and release in stages

1. Inventory existing invoices for duplicate numbers, missing ownership links, invalid totals, and records without snapshots.
2. Add indexes and new fields with a migration script; do not drop old indexes or fields until data has been checked and the new application version is live.
3. Introduce the new response fields and endpoints compatibly, then update the client, then make server-authoritative fields required.
4. Use feature flags or a staged rollout for number allocation, send deduplication, and snapshot exports.
5. Monitor duplicate-key errors, idempotency conflicts, delivery outcomes, refresh reuse events, and list latency.

**Acceptance:** migration is repeatable, rollback strategy is documented, and rollout metrics show correct behavior before legacy paths are removed.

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
