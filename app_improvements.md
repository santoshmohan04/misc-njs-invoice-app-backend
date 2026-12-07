# Backend Improvement Status

## Review scope

Status below was cross-checked against the checked-out source and package manifests on 2026-12-07. This is a source review; no tests, migrations, or runtime flows were run for this review. "Implemented" means a code path is present, not that it is deployed or has passed production validation. The implementation plan and client handoff are in [`docs/BACKEND_CHANGE_PLAN.md`](docs/BACKEND_CHANGE_PLAN.md) and [`docs/CLIENT_INTEGRATION_GUIDE.md`](docs/CLIENT_INTEGRATION_GUIDE.md).

## Status summary

The client owner reports that invoice create/update, create idempotency-key persistence, server-number display, bounded pagination, detail/delivery-history/status API calls, decimal-string/status types, and issued-form locking have been implemented in the separate client repository. This report is recorded in [`docs/CLIENT_INTEGRATION_GUIDE.md`](docs/CLIENT_INTEGRATION_GUIDE.md) and is not independently verified here. Issued snapshot export, delivery-state UI, and send idempotency/retry are still reported pending; backend release and migrations remain unconfirmed.

| Area | Status | Current state |
|---|---|---|
| Password hashing | **Implemented** | User model hashes passwords through bcrypt pre-save middleware. |
| Login rate limiting / lockout | **Implemented** | Login has a strict IP limiter; failed login attempts also lock an account. |
| General API rate limiting | **Implemented** | `/api/*` has a general limiter. A stricter per-user limiter exists in configuration but is not mounted in the central route tree. |
| Token refresh and revocation | **Implemented in source; migration pending** | Refresh rotates tokens, detects reuse and revokes the family; logout/logout-all/reset revoke refresh records. New refresh tokens are stored as SHA-256 hashes. Apply the legacy token cleanup migration before rollout. |
| Password reset / email verification | **Implemented in source; mail/deployment verification pending** | One-time hashed reset/verification tokens, expiry, rate limits, mail links, and audit events are implemented. Verification is recorded but does not gate login. |
| Invoice/customer/item ownership | **Implemented in invoice paths** | Create/update validate customer and item ownership; invoice updates, payment lookup, PDF, and send are merchant-scoped. Runtime verification remains pending. |
| Invoice number allocation | **Partial: source implemented, DB migration pending** | An atomic per-merchant sequence and unique `{ merchant, number }` schema index are implemented. Existing database indexes must be migrated before rollout. |
| Invoice idempotency | **Implemented in source; DB migration pending** | Create/send require idempotency keys; operation hashes, leases, replay records, create-resource recovery, and delivery uniqueness are implemented. Apply reliability indexes before rollout. |
| Server-side invoice accounting / snapshots | **Implemented in source; migrations and policy review pending** | BigInt minor-unit calculations persist Decimal128 values; prices/tax rates come from owned catalog items, discounts allocate proportionally, and first send freezes a snapshot used for PDF. Existing item prices need conversion; legacy history and accounting policy need review. |
| Invoice list pagination/search/filters | **Implemented in source; performance review pending** | Invoice `/all` bounds `limit`/`skip` and supports search, status/date filters, allowed sorting, compact relations, and metadata. Detail endpoint and compound indexes are present. |
| Invoice delivery state / retry safety | **Implemented in source; operational verification pending** | Durable delivery records and audit events expose queued/sending/sent/failed/outcome_unknown states; success follows provider recipient acceptance. Ambiguous outcomes stay locked for operator reconciliation; there is no reconciliation API yet. |
| Invoice lifecycle / immutable audit history | **Implemented in source; legacy review pending** | Draft/issued/paid/void/archived transitions, archive instead of delete, issued snapshot protection, status history, and payment-driven paid state are present. Existing statusless invoices need manual classification. |
| Analytics | **Implemented in source; policy review pending** | Reports use documented UTC date bases/status inclusion and group by currency. Historical payment timestamps/currency still need review. |
| Request tracing / errors | **Implemented in source; infrastructure review pending** | `X-Correlation-ID`, `X-API-Version: 1`, top-level error codes, and rate-limit `Retry-After` are present. `/api/v2` and the 90-day deprecation notice are documented policies, not implemented route/version enforcement. General request logs omit IP/UA/query/body; application logs need ongoing review. |
| Transactions / durable audit | **Partial** | Status history is stored with invoice status changes and selected delivery/auth events use durable audit writes. Several related multi-document flows are not transactional. A send-versus-archive race remains between delivery check and status transition. |
| CI / dependency policy | **Partial** | Jest tests and npm scripts exist. No CI workflow or documented supported Node/dependency upgrade policy was found in the repository file inventory. |

## Confirmed unresolved findings

### Resolved in source since the previous review

- The invoice schema no longer declares `payment` as both a real field and a virtual; the virtual relationship remains. This source review did not run tests.
- Invoice create versus update is now explicit; the old `lastErrorObject.updatedExisting` upsert handling has been removed.
- Invoice statistics now join payment records by `Payment.invoice` and use completed payment status for paid amounts. The broader analytics currency/date semantics remain open.
- Invoice create/update now check customer and item ownership, updates scope by invoice ID plus merchant, and PDF/send lookup scopes payment, invoice, customer, and items to the authenticated merchant. These changes are source-reviewed but not integration-tested.
- Server-side invoice-number allocation and its migration script are implemented in source. Production rollout is pending successful migration of existing indexes and confirmation of the deployment.
- Server-side monetary calculations, draft/issued snapshots, create/send idempotency, and durable delivery tracking are now implemented in source. The reliability-index migration, provider behavior, concurrency, rounding, and legacy invoice handling remain unverified.
- Customer and payment statistics now construct ObjectIds with `new`.
- Invoice lifecycle transitions, paginated/searchable lists, detail lookup, refresh rotation/reuse detection, password reset, email verification, per-currency analytics, request codes/version headers, and redacted request logging are implemented in source. Deployment and runtime verification remain pending.

### Data integrity and reliability

- **Customer summary counters are not reconciled on invoice updates.** Invoice creation increments customer totals, but changing an existing invoice total does not adjust that aggregate. Reconcile counters or derive them from invoice/payment records; make related writes durable/transactional where supported.
- **Related writes can partially succeed.** Invoice persistence, customer counters, and audit persistence are separate. A failure after invoice save can leave state inconsistent. Invoice-create auditing and several routine events remain asynchronous; status history and selected delivery/auth actions use durable writes.
- **Email sending remains synchronous.** A durable queue/outbox is not implemented. Ambiguous SMTP outcomes are marked `outcome_unknown` and need operator reconciliation; no operator endpoint exists yet.
- **Invoice lists use offset pagination.** Queries are bounded and indexed, but concurrent insertions can shift pages. Consider cursor pagination if production measurements show user-visible gaps or duplicates.
- **Invoice number index migration is pending.** Run the dry-run, apply additive indexes/counters, deploy the new code, then explicitly run `npm run migrate:invoice-number-indexes -- --finalize-legacy-indexes` to remove old global/compound indexes.
- **Invoice reliability index migration is pending.** Run `npm run migrate:invoice-reliability-indexes` in dry-run mode, inspect duplicate groups, back up, and apply before deploying idempotency/delivery code.
- **Item price Decimal128 migration is pending.** Run `npm run migrate:item-prices-decimal128` in dry-run mode, inspect invalid values, back up, and apply before enabling server accounting. It cannot restore precision already lost in old BSON doubles.
- **Refresh-token and email normalization migration is pending.** Run `npm run migrate:auth-token-storage` in dry-run mode, resolve normalized email conflicts, back up, and apply before rollout.
- **Legacy invoice statuses/snapshots need manual review.** Run `npm run audit:invoice-migration-readiness`; statusless records are not automatically classified because historic send state may not be recoverable.

### Architecture and operations

- Active implementation is under `src/`; legacy root-level controller copies remain. Clearly mark or remove them after confirming no imports depend on them.
- Jest and integration-test dependencies/scripts exist, but no CI workflow was found in this repository. Add CI checks for startup, invoice create/update behavior, tenant isolation, payment state, reporting, and email/PDF failure cleanup.
- Set and document a supported Node.js LTS version and dependency maintenance process. Avoid bulk framework upgrades before compatibility checks.

## Improvements to consider

- Close the race between checking for an active delivery and archiving/voiding an invoice. Use an atomic state claim or a MongoDB transaction where deployment topology supports it.
- Reconcile customer invoice counters on update, or remove them as authoritative summaries and derive them from invoice/payment records.
- Add an operator-only delivery reconciliation path for `outcome_unknown`, with audit history and safeguards against duplicate sends.
- Consider cursor pagination for invoice lists if measured page shifts become a user problem; current offset pagination is bounded to `skip <= 10000`.
- Normalize historical payment currency casing and timestamps before relying on cross-period reports.
- Add CI, a supported Node.js LTS declaration, and dependency upgrade checks after the current API behavior is covered by integration tests.

## Existing implementation that should not be reported as missing

- bcrypt password hashing, login rate limiting, account lockout, configured JWT expiry, refresh rotation/reuse detection, and token revocation paths are present. Legacy raw refresh-token cleanup remains a deployment migration.
- Customer, item, payment, and invoice APIs have bounded pagination support in their active controllers; invoice pagination is offset-based and has the limitations described above.
- Reporting endpoints and Stripe webhook duplicate-event handling exist; their presence does not settle the analytics semantics or invoice accounting gaps listed above.
- Request correlation IDs, response helpers, generic stable error codes, and logger redaction exist; review production log sinks and reverse-proxy handling.

## Validation note

No test suite or migration was run for this status update. JavaScript syntax checks are not a substitute for API, MongoDB, email-provider, Stripe, or client integration verification. See `models/invoice.js`, `models/invoiceCounter.js`, `src/services/invoiceService.js`, `src/repositories/invoiceRepository.js`, and the migration scripts for implementation details.
