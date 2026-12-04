# Backend Improvement Status

## Review scope

Status below was cross-checked against the checked-out source and package manifests on 2026-12-04. This is a source review; tests were not rerun, and runtime behavior has not been independently confirmed. "Implemented" means the code path is present, not that it has passed production or device validation. The implementation plan and client handoff are in [`docs/BACKEND_CHANGE_PLAN.md`](docs/BACKEND_CHANGE_PLAN.md) and [`docs/CLIENT_INTEGRATION_GUIDE.md`](docs/CLIENT_INTEGRATION_GUIDE.md).

## Status summary

| Area | Status | Current state |
|---|---|---|
| Password hashing | **Implemented** | User model hashes passwords through bcrypt pre-save middleware. |
| Login rate limiting / lockout | **Implemented** | Login has a strict IP limiter; failed login attempts also lock an account. |
| General API rate limiting | **Implemented** | `/api/*` has a general limiter. A stricter per-user limiter exists in configuration but is not mounted in the central route tree. |
| Token refresh and revocation | **Partial** | Refresh tokens are persisted and current-session logout revokes the presented token. Refresh does not rotate tokens or detect reuse; logout-all removes legacy user token entries but does not mark dedicated refresh-token documents revoked. Those documents may remain until cleanup, although refresh also checks the user token entry. |
| Password reset / email verification | **Not implemented** | No routes or service flows were found. |
| Invoice/customer/item ownership | **Implemented in invoice paths** | Create/update validate customer and item ownership; invoice updates, payment lookup, PDF, and send are merchant-scoped. Runtime verification remains pending. |
| Invoice number allocation | **Partial: source implemented, DB migration pending** | An atomic per-merchant sequence and unique `{ merchant, number }` schema index are implemented. Existing database indexes must be migrated before rollout. |
| Invoice idempotency | **Not implemented** | No idempotency key or operation record exists for invoice create or send. |
| Server-side invoice accounting / snapshots | **Not implemented** | Request validation accepts client-provided line subtotals and totals; values use numeric fields. No tax model, defined decimal strategy, or immutable issued snapshot exists. |
| Invoice list pagination/search/filters | **Not implemented** | Invoice `/all` returns all merchant invoices. Other resources have pagination options, but invoice route does not pass them. |
| Invoice delivery state / retry safety | **Partial** | Email is sent synchronously and a success response follows `sendMail`; no durable delivery state or idempotent retry record is present. Audit service logs some invoice actions asynchronously. |
| Invoice lifecycle / immutable audit history | **Not implemented** | No invoice status-transition, archive, void, or issued/paid immutability policy is implemented in the invoice model/service. |
| Analytics | **Partial** | Reporting endpoints exist, but date basis, timezone, status, and currency aggregation semantics are not consistently defined. |
| Request tracing / errors | **Partial** | `x-correlation-id` is generated/echoed and response helpers include it. Stable machine-readable error codes and API version/deprecation policy were not found. Some log calls include submitted data or personal identifiers and need redaction review. |
| Transactions / durable audit | **Not implemented for invoice workflow** | Invoice save, customer counter update, and audit persistence are not one transaction. Audit writes are fire-and-forget via `setImmediate`. |
| CI / dependency policy | **Partial** | Jest tests and npm scripts exist. No CI workflow or documented supported Node/dependency upgrade policy was found in the repository file inventory. |

## Confirmed unresolved findings

### High priority: unresolved

1. **Invoice sending uses `nodemailer.createTransporter`.** The installed Nodemailer API is `createTransport`; the current service calls `createTransporter`. The send path also removes the temporary PDF only after successful mail delivery, so failure cleanup is not guaranteed.
2. **Customer and payment statistics construct ObjectIds without `new`.** Those repositories call `mongoose.Types.ObjectId(merchantId)` as a function. The invoice repository was corrected to use `new mongoose.Types.ObjectId(...)`; customer/payment statistics still need the same source fix. Runtime confirmation has not been performed here.

### Resolved in source since the previous review

- The invoice schema no longer declares `payment` as both a real field and a virtual; the virtual relationship remains. The earlier recorded test failure was against the previous source and has not been rerun after this change.
- Invoice create versus update is now explicit; the old `lastErrorObject.updatedExisting` upsert handling has been removed.
- Invoice statistics now join payment records by `Payment.invoice` and use completed payment status for paid amounts. The broader analytics currency/date semantics remain open.
- Invoice create/update now check customer and item ownership, updates scope by invoice ID plus merchant, and PDF/send lookup scopes payment, invoice, customer, and items to the authenticated merchant. These changes are source-reviewed but not integration-tested.
- Server-side invoice-number allocation and its migration script are implemented in source. Production rollout is pending successful migration of existing indexes and confirmation of the deployment.

### Data integrity and reliability

- **Customer summary counters are not reconciled on invoice updates.** Invoice creation increments customer totals, but changing an existing invoice total does not adjust that aggregate. Reconcile counters or derive them from invoice/payment records; make related writes durable/transactional where supported.
- **Client supplies financial totals.** `invoiceValidations.js` validates nonnegative values but does not recalculate subtotals, discounts, or total from owned item data.
- **Related writes can partially succeed.** Invoice persistence, customer counters, and audit persistence are separate. A failure after invoice save can leave state inconsistent. Audit persistence is asynchronous and best-effort.
- **Email URL trusts the incoming Host header.** `invoiceController.js` builds the payment URL from `req.protocol` and `req.get('host')`; use a configured public origin.
- **Invoice listing is unbounded.** The invoice service does not forward pagination options to its repository.
- **Invoice number index migration is pending.** The model now declares `{ merchant, number }` uniqueness, but the existing database may still have the old global `number` and `{ number, customer }` indexes. Run `npm run migrate:invoice-number-indexes` in dry-run mode, inspect conflicts, back up the database, then apply before deploying this code.

### Architecture and operations

- Active implementation is under `src/`; legacy root-level controller copies remain. Clearly mark or remove them after confirming no imports depend on them.
- PDF/email work is synchronous. A durable queue/outbox is not implemented; whether it is needed depends on required retry and volume guarantees.
- Jest coverage exists, but no CI workflow was found. Add CI and integration checks for startup, invoice create/update behavior, tenant isolation, payment state, reporting, and email/PDF failure cleanup.
- Set and document a supported Node.js LTS version and dependency maintenance process. Avoid bulk framework upgrades before compatibility checks.

## Existing implementation that should not be reported as missing

- bcrypt password hashing, login rate limiting, account lockout, configured JWT expiry, and token revocation paths are present, though refresh rotation/reuse detection is not.
- Customer, item, and payment APIs have pagination support in their active controllers; this does not currently extend to invoice listing.
- Reporting endpoints and Stripe webhook duplicate-event handling exist; their presence does not settle the analytics semantics or invoice accounting gaps listed above.
- Request correlation IDs, centralized response helpers, and centralized error handling exist; stable error codes and redacted logging remain open work.

## Validation note

The prior review recorded `npm test -- --runInBand` as failing two suites because of the invoice schema conflict, with three suites passing and Jest teardown warnings associated with asynchronous audit writes. The schema conflict has since been corrected in source, but this result has not been rerun. The current implementation changes have not been runtime- or integration-verified. See `models/invoice.js`, `models/invoiceCounter.js`, `src/services/invoiceService.js`, `src/repositories/invoiceRepository.js`, and `scripts/migrateInvoiceNumberIndexes.js`.
