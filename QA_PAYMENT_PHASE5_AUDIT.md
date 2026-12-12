# Phase 5: independent payment accounting and release audit

## Verdict: FAIL

Do not release payment accounting. Five independently reproduced behaviors
violate accounting or the approved refund policy. Existing Jest suites pass,
but do not cover these cases. Historical reconciliation, provider charging,
and real mobile/deployment compatibility remain blocked or unverified.

All write tests used disposable MongoDB on loopback. Stripe and email were
replaced with inert test doubles; no real provider or SMTP service was invoked.
The webhook HTTP probe stubbed signature construction, so it did **not** test
real signature verification. Synthetic invoice fixtures included direct model
insertion; the large-amount result does not establish that the normal invoice
creation UI can create that invoice.

## Test runs: actual separate results

| Invocation | Suites passed / failed / skipped | Tests passed / failed / skipped | Blocked in run |
|---|---:|---:|---:|
| Default `npm test -- --silent` | 18 / 0 / 5 | 124 / 0 / 137 | 0 |
| `qaPaymentAccounting` replica set | 1 / 0 / 0 | 23 / 0 / 0 | 0 |
| `qaInternalIntegration` replica set | 1 / 0 / 0 | 14 / 0 / 0 | 0 |
| `qaPaymentStandalone` | 1 / 0 / 0 | 1 / 0 / 0 | 0 |
| `qaIndexes` | 1 / 0 / 0 | 3 / 0 / 0 | 0 |
| Existing `payment`, `invoicePayment`, `servicesBilling` | 3 / 0 / 0 | 16 / 0 / 0 | 0 |

These are overlapping invocations and must not be added together. Payment
index migration tests are included in the 23 accounting tests. All reported
Jest commands exited 0; the default run warned about an open handle. The
standalone test confirms 503 and no partial settlement, not support for
standalone settlement. Exact terminal summaries and log locations are in
[QA_TEST_EXECUTION_LOG.md](QA_TEST_EXECUTION_LOG.md).

The independent script emitted **15 observations: 9 PASS, 5 FAIL, 1 RISK**.
These are not Jest test counts. Its exit code 0 means the probe completed,
not that the five failed behaviors passed. Earlier probe attempts had a
registration fixture error and two overly strict decimal-string formatting
assertions; they were corrected and are not represented as application
failures.

## Independent accounting comparisons

Values below are independently computed expected totals compared with actual
HTTP responses and persisted synthetic documents, not merely a count of the
existing tests.

| Scenario | Expected | Actual | Result |
|---|---|---|---|
| USD 20.90 invoice; completed 4 + 6; pending 3 | Paid 10.00, due 10.90, `issued`; revenue 10; aging/outstanding 10.90 | Create 201/201/201, complete 200/200; invoice and reports match; payments 4 and 6 completed, pending paid 0 | PASS |
| Failed then cancelled pending 3 | No change to collected 10.00 or due 10.90 | 200/200; payment paid 0; invoice 10.00/10.90 | PASS |
| Complete remaining 10.90 and repeat | Paid 20.90, due 0, `paid`; repeat does not double count | 201, 200, 200; invoice 20.90/0.00; three completed records | PASS |
| Overpayment of 11 against due 10.90 | 409; no extra collection | 409; previous state retained | PASS |
| Cancel the completed 10.90 | Paid 10.00, due 10.90, `issued` | 200; cancelled payment paid 0; invoice 10.00/10.90 | PASS |
| Same creation key / changed payload | 201 replay same record / 409 conflict | 201/201/409, one payment document | PASS |
| Concurrent 10 and 15 on total 20.90 | One 200 and one 409; no overcollection | 200/409; winner 15, one completed, invoice 15.00/5.90 | PASS for this interleaving |
| Invoice save failure mid-settlement | 503; pending payment and invoice unchanged | 503; payment `pending`, invoice `issued`, 0.00/20.90 | PASS for injected failure |
| USD and KWD invoices | USD paid 1/due 19; KWD paid 0.001/due 20.899; separate totals | 201/201/200/200; persisted invoice totals agree; report amounts are separate, mixed-currency statistics `totalAmount` null | PASS for these values |
| Revenue, outstanding, aging, trends, top customers and payment statistics | Partial fixture: revenue/collected 10; due 10.90; two successful of three payments | HTTP 200; all reported amounts match; top customer and trend 10 | PASS for this fixture |
| Delayed completion after cancellation | Distinguish stale retry from intentional new completion | 200; cancelled payment became completed and invoice paid 20.90 again | RISK: no operation identity/version |
| Failure webhook races a completion | A stale failure must not undo the newly completed payment | Completion 200, then stale handler changed payment to `failed`, invoice paid 0.00/due 20.90 | FAIL |
| Legacy completed row with `amount_paid: 0` | Unknown collection remains unresolved | Revenue reported 10; pending create 201 set invoice paid 10.00/due 10.90 | FAIL |
| Synthetic `refund.created` webhook | Non-2xx, no processed marker | HTTP 200 and processed marker created | FAIL |
| Full payment, archive, then cancel | Do not silently hide the restored 20.90 debt | All three transitions 200; archived invoice due 20.90, outstanding report empty | FAIL |
| Seeded invoice and payment 12345678901234.56 USD | Revenue equals invoice paid 12345678901234.56 | Create 201, complete 200; invoice exact, revenue `12345678901234.6` | FAIL |

The existing accounting suite additionally passed one full payment, same-row
concurrent completion, JPY precision, creation already completed, rejection
of a mismatched success event and `charge.refunded` rejection. It does not
prove correctness for all schedules, values, clients or data histories.

## Release-blocking defects and causes

1. **Webhook time-of-check/time-of-use race (FAIL).**
   [stripeWebhookService.js](src/services/stripeWebhookService.js) checks a
   failure event against the previously read payment before
   [paymentSettlementService.js](src/services/paymentSettlementService.js)
   opens its transaction. A controlled barrier paused the failure handler
   after reading pending, then completed the payment; resuming the handler
   reversed it to failed. Move applicable provider/reference/state validation
   inside the same transaction and define ordering/reconciliation for
   conflicting events. Provider-success prechecks outside the transaction
   warrant additional race testing; no additional success race is claimed
   reproduced.
2. **Historical collection is guessed (FAIL).** Settlement and
   [paymentAccounting.js](src/utils/paymentAccounting.js) fall back from zero
   or missing `amount_paid` to requested `amount`. Reports and unrelated
   payment creation can therefore invent revenue. Quarantine ambiguous rows
   and reconcile from authoritative evidence; do not auto-backfill a guess.
3. **Unsupported refund event acknowledged (FAIL).** Only
   `charge.refunded` is explicitly rejected; the default switch branch records
   `refund.created` as processed. The synthetic HTTP callback returned 200 and
   stored the event marker without applying refund accounting. Handle all
   relevant refund event types as unacknowledged/manual reconciliation.
4. **Archived reversal hides outstanding money (FAIL).** A completed payment
   can be reversed after its invoice is archived. The transaction restores
   `amount_due` but retains `archived`; outstanding reports filter to
   `issued`. Establish an approved lifecycle/reversal policy and prevent a
   debt from disappearing from the appropriate reconciliation report.
5. **Large-amount reporting loses cents (FAIL).**
   [payment.js](models/payment.js) stores payment money as BSON double, then
   aggregation converts it with `$toDecimal`; the observed accepted amount
   lost $0.04 in reported revenue versus the Decimal128 invoice. Specify and
   enforce a safe representation/range across storage and aggregation; test
   exact per-currency boundaries and migration compatibility.
6. **Provider processing unavailable (BLOCKED).**
   [paymentService.js](src/services/paymentService.js) intentionally returns
   503 `PROVIDER_PROCESSING_UNAVAILABLE`; no reservation/charging path is
   implemented or tested. This is safe fail-closed behavior, not a working
   payment-provider release.

## Other compatibility, security and concurrency risks

- Status updates have no transition operation ID or expected version. The
  completion/cancel/completion sequence above may be a deliberate new
  completion or a delayed retry; the server cannot distinguish them. The
  creation idempotency key does not solve this ambiguity.
- In the partial fixture, invoice-list `amount_paid` was `10.00` but its
  singular `payment.amountPaid` was `4`. The list uses an unsorted
  `justOne` virtual, so clients must not interpret it as the aggregate; use
  invoice-level totals and the detail's plural payments. See
  [invoice.js](models/invoice.js) and
  [invoiceRepository.js](src/repositories/invoiceRepository.js).
- Payment schema status has no enum; unknown or Boolean raw legacy values
  require manual review. Report invoice lookups filter payment owner but do
  not independently validate currency, whereas settlement checks it.
- Concurrent duplicate status changes on one row and different payment rows
  were tested locally. No claim is made about every failure, retry, sharded
  topology, event ordering, process crash or MongoDB write-concern scenario.
- Webhook authentication and access control were not independently
  penetration-tested. The refund acknowledgement and stale-event findings
  are integrity concerns; this audit is not a full security assessment.

## Client contract and migration

The mobile app source is not in this checkout; its actual payment/report
compatibility is **NOT TESTED**. [mobileContract.test.js](tests/mobileContract.test.js)
covers invoice/customer contracts, not payment creation or report DTOs.
Clients must persist a new 8-128 character `Idempotency-Key` for each
independent payment and reuse it only for identical creation retries, handle
201 replay, 400, 409 and 503, represent multiple payment records and reversals,
and read per-currency report arrays without summing currencies. Payment
statistics `totalAmount` is null with multiple currencies. Avoid using the
singular invoice-list payment as a total. A client cannot safely infer whether
a post-reversal completion is a stale retry from the present API alone.
Provider payment UI must remain disabled while the provider endpoint returns
503. Update and verify the actual mobile app and its deployed contract before
release.

The generated OpenAPI comments in
[paymentController.js](src/controllers/paymentController.js) still describe
charging through the process endpoint and omit the creation key. API.md has
been corrected to describe verified behavior and known limitations; the
generated contract still needs correction and client verification.

See [QA_PAYMENT_MIGRATION_DRY_RUN.md](QA_PAYMENT_MIGRATION_DRY_RUN.md) for all
six synthetic anomaly categories, index behavior, non-destructive migration
guidance and why production counts are unknown. Existing non-unique User email
indexes also require manual review: the fresh-schema test passed, while the
legacy-index test demonstrated that duplicates are not automatically fixed.

## BLOCKED / NOT TESTED and next steps

- **BLOCKED:** actual historical-data audit and reconciliation, production
  deployment configuration/topology, working provider charging, mobile
  application compatibility, and release approval.
- **NOT TESTED:** real Stripe/SMTP, real webhook signature verification,
  production data and credentials, sharded clusters, failover/write-concern
  variants, a deployed mobile UI and broad security penetration testing.
- The optional TypeScript runtime-validation tool could not start because its
  local executable was missing. The Jest and independent MongoDB executions
  above ran directly and are reported separately.
- Fix the five observed defects and the status-operation ambiguity; implement
  reviewed migration/reconciliation tooling without guessing historical
  values. Add durable regression tests for each failure and exact monetary
  boundaries. Update generated OpenAPI and client DTO/retry handling, then
  repeat all isolated suites and a separately authorized deployment rehearsal.
