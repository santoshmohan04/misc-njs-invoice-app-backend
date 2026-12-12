# Phase 6 payment integrity remediation

## Release verdict: BLOCKED

The six Phase 5 findings have targeted remediations and isolated regression
coverage. This is not a production-readiness determination: historical
reconciliation and deployment, actual mobile-client compatibility, real
provider behavior, and production topology are not verified. Provider charging
and automated refund accounting remain unavailable. In particular, reporting
preflight and aggregation are separate reads rather than one consistent
snapshot; concurrent legacy writers can invalidate the preflight. Stop legacy
writers during reconciliation, and resolve this risk before relying on
reports for a live migration.

All write tests used disposable loopback MongoDB. Synthetic secrets and inert
Stripe/SMTP doubles were used; no configured database, real credentials, real
Stripe or SMTP were used. The HTTP refund test stubs signature verification.
Synthetic migration tests are not production migration execution.

## Findings and remediation

| Finding | Before: Phase 5 | Root cause and implementation | After: isolated evidence |
|---|---|---|---|
| Stale failure webhook | FAIL: completion was reversed to failed, invoice collected 0 and due 20.90 | State, reference and applicability checks preceded the transaction. Provider decisions, settlement and event marker now share a transaction; success wins over an earlier failure, and a failure after success is ignored. | PASS: concurrent and deliberately paused failure after completion leave payment completed, paid 10.00, due 10.90; duplicate success has one marker. |
| Historical collection inference | FAIL: zero `amount_paid` yielded revenue 10 and unrelated create changed invoice to 10/10.90 | Requested amount was used as a fallback. Ambiguous history and inconsistent invoice balances now fail closed with 409 `ACCOUNTING_RECONCILIATION_REQUIRED`; no amounts are guessed. | PASS: zero/missing and legacy-double cases return 409 for report and unrelated create, with raw record and invoice unchanged; currency mismatch and paid invoice without settlement also return 409. |
| Unsupported refunds | FAIL: `refund.created` returned 200 and stored a marker | Only one refund event was explicitly rejected. `charge.refunded`, `charge.refund.*` and `refund.*` are rejected before marker lookup or creation. | PASS: five synthetic event types rejected on duplicate delivery; HTTP `refund.created` returns 503 without marker creation. |
| Archived reversal | FAIL: reversed archived invoice retained debt but outstanding report omitted it | Reports selected issued invoices only. An archived reversal flags its restored debt while leaving the lifecycle archived; outstanding and aging include flagged invoices. | PASS: complete/archive/cancel each 200; archived invoice paid 0.00, due 20.90, outstanding and aging each show 20.90 even when issued 400 days ago. |
| Precision | FAIL: 12345678901234.56 USD reported as 12345678901234.6 | BSON doubles and numeric JSON could lose precision before aggregation. New payments use Decimal128, decimal-string input/output and minor-unit arithmetic. | PASS: numeric input 400; decimal string create 201, completion 200, raw Decimal128 and revenue both exactly 12345678901234.56. USD 0.01, JPY 1 and KWD 0.001 also tested. |
| Delayed completion | RISK: a stale completion after cancellation was accepted | Status operations had no operation identity. Mandatory `expectedVersion` and persisted last operation distinguish a safe immediate retry from a stale request. | PASS: complete v0 200, immediate retry v0 200, cancel v1 200, delayed completion v0 409 with cancelled state retained; explicit new completion v2 200. Conflicting concurrent v0 operations yield 200/409. |

Phase 5 before-fix values are from [QA_PAYMENT_PHASE5_AUDIT.md](QA_PAYMENT_PHASE5_AUDIT.md).
An initial Phase 6 refund regression run had 5 failed and 1 passed; the initial
webhook regression had 2 failed and 1 passed. These were pre-fix reproductions,
not the final suite results.

## Final isolated Jest runs

| Separate run | Suites passed / failed / skipped | Tests passed / failed / skipped | Exit |
|---|---:|---:|---:|
| Default suite | 19 / 0 / 6 | 131 / 0 / 150 | 0 |
| Payment accounting, replica set | 1 / 0 / 0 | 28 / 0 / 0 | 0 |
| Webhook and transition integrity, replica set | 1 / 0 / 0 | 8 / 0 / 0 | 0 |
| Refund and OpenAPI | 1 / 0 / 0 | 7 / 0 / 0 | 0 |
| Internal API integration, replica set | 1 / 0 / 0 | 14 / 0 / 0 | 0 |
| Standalone MongoDB rejection | 1 / 0 / 0 | 1 / 0 / 0 | 0 |
| Index and webhook-index migration | 1 / 0 / 0 | 3 / 0 / 0 | 0 |
| Existing payment and billing | 3 / 0 / 0 | 16 / 0 / 0 | 0 |

These runs overlap and must not be added together. The default run skipped
opt-in suites, including live tests; the separately invoked integration suites
ran with `QA_INTERNAL=1`. Production and external-service scenarios are
**BLOCKED/NOT TESTED**, not counted as passed. Exact commands, earlier failed
run and full-log locations are in [QA_TEST_EXECUTION_LOG.md](QA_TEST_EXECUTION_LOG.md).

## Independent accounting comparisons

| Synthetic scenario | Independently expected and actual after fix |
|---|---|
| Invoice USD 20.90; completed 4 + 6 | Paid 10.00, due 10.90, status issued; revenue 10 and outstanding 10.90. |
| Add remaining 10.90 | Paid 20.90, due 0, status paid; repeated completion does not double count. |
| Overpayment | HTTP 409; pending payment and invoice unchanged. |
| Concurrent payment settlements | At most the outstanding amount is collected; competing updates serialize or return 409. |
| Injected invoice write failure | HTTP 503; pending payment and invoice remain unchanged. |
| Injected webhook marker failure | Payment and invoice roll back and no marker remains; retry settles once. |
| Three currencies | Revenue grouped separately: USD 0.01, JPY 1, KWD 0.001; mixed-currency aggregate `totalAmount` is null. |
| Reports | Revenue, payment statistics, outstanding, aging, monthly trends and top customers agree with completed records in the tested partial-payment fixture. |

These are assertions against synthetic persisted records and responses, not a
proof for all transaction schedules or all monetary magnitudes. Other cases,
including multiple partials, creation-key replay, failed/cancelled/pending,
reversal and payment-index migration, are covered by the accounting suite.

## Changes and client contract

- Storage and settlement: `models/payment.js`, `models/invoice.js`,
  `src/services/paymentSettlementService.js`, `src/utils/paymentAccounting.js`,
  `src/services/stripeWebhookService.js`.
- API and reports: payment and reporting services, controllers, validation,
  repositories, invoice service and webhook route; OpenAPI in
  `src/config/swagger.js` and controller annotations; `src/docs/API.md`.
- Regression: `tests/qaPaymentAccounting.test.js`,
  `tests/qaPaymentWebhookIntegrity.test.js`,
  `tests/paymentRefundIntegrity.test.js` and affected existing unit and
  integration tests.

Clients must send a decimal-string payment amount, retain and reuse the
creation idempotency key only for identical retries, read decimal-string
response amounts, and send the current `expectedVersion` on status updates.
An identical immediate retry may return 200; stale/different operations return
409 and require a fresh read and explicit user action. Handle 409
reconciliation/overpayment, 503 provider/refund outcomes, multiple payments,
per-currency report arrays and nullable mixed-currency statistics. The
singular invoice-list payment is not an aggregate. These are breaking changes
for clients using numeric amounts or omitting the status version.

**NOT TESTED:** the actual mobile repository, its UI, deployed OpenAPI consumers,
real Stripe signatures/delivery, SMTP, sharded clusters, failovers and
production-scale reporting. `mobileContract.test.js` does not prove payment
client compatibility. Refund events remain unacknowledged for manual
reconciliation; retrying them does not perform a refund.

## Migration and remaining risks

**BLOCKED:** inventory and reconcile historical data using authoritative
evidence before enabling the new accounting path. Existing BSON double
precision loss cannot be recovered by converting types. Ambiguous completed
records, mismatched currency/owner, missing invoice or conflicting balances
must not be auto-filled from requested amounts. The index migration only
changes indexes; it does not reconcile balances. See
[QA_PAYMENT_MIGRATION_DRY_RUN.md](QA_PAYMENT_MIGRATION_DRY_RUN.md). No
production migration was generated or run in Phase 6.

Require a transaction-capable replica set or sharded cluster and validated
deployment procedures; standalone writes fail closed. Reports run preflight
queries over tenant history and can have performance and read-consistency
implications. The code and synthetic checks do not establish completeness of
historical detection or correctness under concurrent legacy writes. The
currently unused `paymentRepository.analyticsByDateRange` groups requested
amounts by status without grouping currency or reconciliation preflight; it
must not be exposed as collected revenue without correction and tests.
Provider charging is disabled; signature verification, refunds and external
settlement need separate implementation and testing. Do not interpret
passing isolated tests as release approval.
