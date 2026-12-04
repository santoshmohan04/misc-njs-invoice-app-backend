# Backend Change Plan

## Purpose and status

This plan maps the mobile client requirements to the backend implementation. Steps 1-3 are implemented in source, with the invoice index migration and production rollout still pending. Later steps remain proposed work. The API retains `GET /api/invoice/all` and `POST /api/invoice/send`; invoice writes now prefer `POST /api/invoice/create` and `PUT /api/invoice/:invoiceId`, with a deprecated `POST /api/invoice/edit` adapter.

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

**Acceptance:** concurrent creates for one tenant receive distinct numbers and different tenants may use the same number. Failed inserts do not reuse a reserved number. Request-level idempotency is still deferred to step 5, so a client retry can create a second invoice until that step ships.

### 4. Make invoice calculations server-authoritative

1. Select a decimal-safe representation: MongoDB `Decimal128`, or integer minor units with an explicit currency scale. Avoid binary floating-point arithmetic for persisted accounting values.
2. Define how unit price, quantity, line discounts, invoice discounts, taxes, and rounding are represented and applied. Validate supported currency codes and precision.
3. Accept editable inputs (item ID, quantity, and explicitly supported discount/tax inputs), load owned item prices and tax settings server-side, then calculate line and invoice totals on the server.
4. Ignore or reject client-submitted totals; return server-calculated totals and currency precision.
5. At issue time, persist an immutable snapshot containing the invoice number, currency, customer identity/address fields, item descriptions/prices, quantities, discounts, taxes, rounding results, and final totals. Generate exports from this snapshot.

**Acceptance:** the same request produces the same server totals across supported platforms; later edits to catalog/customer records do not change issued invoice exports.

### 5. Add idempotency to create and send

1. Define an `Idempotency-Key` header for invoice creation and send requests; require a bounded, opaque key for these mutations.
2. Persist key, tenant, operation, request hash, processing state, response/result reference, and expiry under a unique index such as `{ tenant, operation, key }`.
3. Atomically claim the key before processing. A repeat with the same body returns the original result; a repeat with a different body returns a stable conflict error; an in-progress request returns a retryable response.
4. Keep invoice creation and idempotency result persistence transactionally consistent.
5. For sending, record a delivery operation and provider acceptance/result. Use provider idempotency support where available; otherwise use a durable outbox/worker and deduplicate local delivery jobs. Never claim success before provider acceptance.

**Acceptance:** repeating a timed-out create does not create another invoice; repeating send does not enqueue or send another message for the same idempotency key.

### 6. Define invoice delivery states and retry behavior

1. Add delivery records or invoice delivery metadata with states such as `queued`, `sending`, `sent`, and `failed`, timestamps, attempt count, and provider message/reference ID.
2. Return delivery state from send and invoice detail/list APIs.
3. Separate permanent validation failures from transient provider/network failures using stable machine-readable error codes and retry guidance.
4. Audit the actor, invoice, operation, outcome, and provider reference without storing message contents or sensitive customer details unnecessarily.
5. Ensure audit/delivery records are durable. Do not rely solely on fire-and-forget `setImmediate` writes for required business history.

**Acceptance:** `sent` means provider acceptance; failed and retryable attempts are visible and safely repeatable.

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
