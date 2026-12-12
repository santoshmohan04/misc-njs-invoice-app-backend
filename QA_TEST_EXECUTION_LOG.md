# QA test execution log

Date: 2026-12-11, local development server at `http://localhost:3333`.
No real credentials, tokens, personal data or email links are recorded here.
All payloads below are synthetic. Database contents were not modified by the
Phase 1 live checks. No email or payment-provider action was triggered during
Phase 1. See the Phase 2 safety incident below.

## Initial availability

`GET /health`: expected 200, observed 200 with JSON `success:true` and message
`Server is healthy`. This check does not prove database connectivity.

## Existing test suite

Command, with `NODE_ENV=test`, a deliberately unreachable test MongoDB URL and
synthetic JWT secrets set in the test process:

```powershell
npm test -- --json --outputFile=<session-results-file> --silent
```

Result: **16 suites passed; 122 tests passed, 0 failed**. The tests primarily
mock services, repositories, models, or authentication; they do not prove a
live integration. Jest emitted duplicate-index warnings and an open-handle
warning after the successful run. No dependency installation was performed.

| Test file | Passed | Failed |
|---|---:|---:|
| middlewaresAndErrors.test.js | 5 | 0 |
| changePassword.test.js | 7 | 0 |
| passwordReset.test.js | 9 | 0 |
| controllers.test.js | 13 | 0 |
| servicesBilling.test.js | 7 | 0 |
| qaFixes.test.js | 5 | 0 |
| servicesCore.test.js | 7 | 0 |
| listPagination.test.js | 16 | 0 |
| invoicePayment.test.js | 8 | 0 |
| auth.test.js | 3 | 0 |
| invoice.test.js | 21 | 0 |
| payment.test.js | 1 | 0 |
| repositories.test.js | 4 | 0 |
| customer.test.js | 1 | 0 |
| mobileContract.test.js | 11 | 0 |
| customerAddressService.test.js | 4 | 0 |

This run occurred before adding the two opt-in QA files. Its synthetic MongoDB
setting was not used to verify persistence.

## Live non-mutating checks

```powershell
$env:QA_LIVE='1'
npx jest qaLive --runInBand --silent
Remove-Item Env:QA_LIVE
```

Result: **96 passed, 0 failed**. An initial invocation using a Windows
backslash path as Jest's regex selector found no tests; it executed zero cases.
The successful run used the name selector shown above.

| Cases | Request / input | Expected | Actual | Result |
|---:|---|---|---|---|
| 1 | GET /health | 200, JSON, `success:true` | 200 and asserted fields | PASS |
| 84 | 42 protected methods, canonical and legacy; no access token, no body | 401, JSON, `success:false` | 401 and asserted fields for each | PASS |
| 1 | POST /api/user/register `{}` | 400, JSON, `success:false` | 400 and asserted fields | PASS |
| 1 | POST /api/user/login with malformed email and nonempty password | 400, JSON, `success:false` | 400 and asserted fields | PASS |
| 1 | POST /api/user/refresh `{}` | 400, JSON, `success:false` | 400 and asserted fields | PASS |
| 1 | POST /api/user/verify `{}` | 400, JSON, `success:false` | 400 and asserted fields | PASS |
| 1 | POST /api/user/password-reset/request with malformed email | 400, JSON, `success:false` | 400 and asserted fields | PASS |
| 1 | POST /api/user/password-reset/confirm with short token and short password | 400, JSON, `success:false` | 400 and asserted fields | PASS |
| 1 | POST /api/user/email-verification/confirm with short token | 400, JSON, `success:false` | 400 and asserted fields | PASS |
| 2 | POST canonical and legacy Stripe webhook `{}` without signature | 400, `success:false` | 400 and asserted field | PASS |
| 1 | GET /api/user/user with malformed access token | 401, `success:false` | 401 and asserted field | PASS |
| 1 | POST /api/user/login with malformed JSON | 400, `success:false` | 400 and asserted field | PASS |

Exact endpoint-to-result mapping is in section 3 of
[QA_API_TEST_REPORT.md](QA_API_TEST_REPORT.md), and the executable request
matrix is in `tests/qaLive.test.js`. The fixed synthetic ObjectId was
`000000000000000000000001`. The script checks selected response fields, not
every error field or every response contract, and did not verify database state.

Two further read-only observations, not part of the 96 automated cases:

| Request | Expected | Observed |
|---|---|---|
| GET /api/customer/all, no token | 401 and general API rate limit policy | 401; `RateLimit-Policy: 100;w=900`; `AUTHENTICATION_REQUIRED` |
| GET /customer/all, no token | same general policy for legacy equivalent | 401; no `RateLimit-Policy`; `AUTHENTICATION_REQUIRED` |

The second observation and route mounting establish QA-02; it is not a
load-test or proof that route-specific authentication limiters are bypassed.

## Isolated registration contract

```powershell
$env:QA_REGRESSION='1'
npx jest qaRegistrationContract --runInBand --silent
Remove-Item Env:QA_REGRESSION
```

The controller and real auth service execute; persistence and audit are mocked.
The first fixture used an email rejected by Joi and returned 400 instead of
201; **this was a test setup failure**, not an application defect. The fixture
was corrected to a syntactically valid synthetic email and rerun:

| Scenario | Expected | Actual | Result |
|---|---|---|---|
| Valid registration, mocked repository | 201 per documented contract | 200 | FAIL, QA-01 |

No live user was created. The regression test is opt-in because it intentionally
fails until the application defect is fixed.

After both QA files were added, their default-mode Jest run skipped all 97
opt-in cases, confirming that ordinary test runs do not contact the server or
run the known-failing regression unless explicitly enabled.

## Execution accounting and outstanding work

Across all test-case executions, including the corrected fixture retry: 220
executions, 218 passed, 2 failed (one fixture failure and one confirmed
isolated contract failure). No-test selector attempt ran zero cases. Blocked
scenarios are described in the report rather than represented as executed or
assigned an invented status code. Live success journeys, DB verification,
email, Stripe and browser testing require a confirmed disposable environment.

## Phase 2 – Internal Integration Testing Results

### Environment and commands

* `GET http://localhost:3333/health`: expected/actual **200**, `success:true`.
* The workspace-configured MongoDB host was non-loopback or multi-host. The
  running server's effective connection and disposability were not verified.
  No writes were sent to that server or its database.
* A separate `mongodb-memory-server` started on loopback; the app listened on
  an ephemeral loopback port and used only that database. The test stopped
  both afterward. MongoDB storage was temporary; no existing data was deleted.
* Automatic index creation initially failed with a conflicting `email_1` index
  definition. To continue, the final fixture disabled auto-indexing and
  explicitly created unique indexes needed for its scenarios. This does not
  validate production index initialization.
* A first setup attempt failed because the app initializes Stripe when loading
  its webhook module without a key. The final fixture provides an inert module
  mock, not real provider credentials. Neither Stripe processing nor webhook
  routes were invoked.

Final integration command:

```powershell
$env:QA_INTERNAL='1'
npx jest qaInternalIntegration --runInBand --silent
Remove-Item Env:QA_INTERNAL
```

Final result: **14 cases: 12 passed, 2 failed**. The two failures independently
observed invoice `paid` despite partial settlement and `amount_paid` 0 instead
of 10.00. The fixture sent **91** actual HTTP requests to the isolated server,
covering 47 internal canonical operations. All HTTP status assertions matched
their configured expectations; registration setup intentionally allowed 200
or 201 to continue the journey, while its separate regression expects 201.
Passing status assertions do not imply that business assertions passed.
The suite prints only sanitized method, route, expected/actual status and
success/error code, not token or password values. The test file defines the
synthetic payloads and additional DB/response assertions.

Regression command:

```powershell
$env:QA_REGRESSION='1'
npx jest 'qaRegistrationContract|qaRateLimitContract' --runInBand --silent
Remove-Item Env:QA_REGRESSION
```

Both regression cases failed: registration expected 201/actual 200; legacy
rate-limit policy expected to match the canonical policy/actual absent. No
application code was changed. A default-mode run of all four QA files
skipped 112 opt-in cases and did not connect to either server.

### Representative request and database evidence

All authenticated requests used a synthetic bearer token, not recorded here.
All JSON responses were checked for JSON content type; selected payload fields
and persistence were checked as described. The full endpoint-by-endpoint
classification and codes are in the Phase 2 report table.

| Flow / synthetic request | Expected / actual | Response and DB evidence |
|---|---|---|
| Register two users with name, valid synthetic email, password, phone, address, USD | documented 201 / 200 | `success:true`; users persisted, owner role and unverified email checked, bcrypt comparison passed |
| Register `{}` / repeat email | 400 / 400; 409 / 409 | `success:false`; no duplicate user expected |
| Login valid / invalid | 200 / 200; 401 / 401 | access/refresh tokens present for valid login; user response did not contain submitted password |
| Refresh valid / reused | 200 / 200; 401 / 401 | rotated refresh token differs; reuse returns `REFRESH_TOKEN_REUSE` |
| GET profile valid / expired / revoked | 200 / 200; 401 / 401 | correct synthetic account email; invalid session rejected |
| Update profile with phone, address, USD / missing required fields | 200 / 200; 400 / 400 | updated address independently read from MongoDB |
| Create customer with synthetic name, email, phone and address / invalid email | 201 / 201; 400 / 400 | returned customer ID; owned record and later update retrieved |
| GET customer as other tenant / malformed ID | 404 / 404; 400 / 400 | other tenant did not obtain the record |
| Create item `{name,price:"10.00",quantity:3,category}` / negative price | 201 / 201; 400 / 400 | returned item ID; `taxRateBps:1000` update persisted |
| Create invoice `{customer,issued,due,items:[{item,quantity:2}],discount:"1.00"}` with `Idempotency-Key` | 201 / 201 | snapshot subtotal 20.00, discount 1.00, tax 1.90, total 20.90; persisted total 20.90 |
| Same invoice/key / changed payload with same key / other tenant's customer or item | 201 / 201; 409 / 409; 404 / 404 | replay returned same ID, one persisted invoice |
| Issue invoice / repeat transition | 200 / 200; 409 / 409 | issued status permits internal payment workflow |
| Create pending cash payment `{invoice,amount:10,currency:"USD"}` / duplicate / negative | 201 / 201; 409 / 409; 400 / 400 | persisted amount 10 |
| Complete partial payment | HTTP 200 / 200; accounting should remain outstanding | MongoDB invoice incorrectly `paid`; `amount_paid` **0**, not 10; two failed assertions |
| Outstanding and top-customer reports before completion | 200 / 200 | each calculated amount matched independent 20.90 expectation |
| Reset request for registered / unknown account | 200 / 200 for both | matching generic messages; final run used in-process fake mail only |
| Reset with captured test token / reuse / expired fixture | 200 / 200; 400 / 400; 400 / 400 | SHA-256 token hash and used flag persisted; old session and password rejected |
| Email verification request / confirm / reuse | 200 / 200; 200 / 200; 400 / 400 | final run used fake mail; `emailVerified` persisted true |
| Logout and logout-all | 200 / 200; old tokens 401 / 401 | revoked sessions rejected |

Other list, statistics, filter, delivery-status and report endpoints returned
200 as individually listed in the Phase 2 report; most of their complete
response contents and aggregate values were not independently reconciled.
Recovery tests reset the isolated IP rate-limit counter between verification
and reset flows. No 429 claim follows from those tests.

### Provider safety incident

In the first functional attempt, `jest.restoreMocks` restored a Nodemailer spy
installed in `beforeAll` before the recovery request. An SMTP connection
attempt may consequently have occurred using only synthetic credentials and a
synthetic recipient; whether any delivery occurred is unknown. That attempt
failed its test setup and is not counted as provider coverage. The spy was
replaced with a persistent module mock and the final run checked the mock
before both email-related flows. The test process did not use real email
credentials. This exception is not represented as a successful external test.

### Remaining gaps

The three external operations remain OUT OF SCOPE, not failed. The live server
at port 3333 was not used for database-backed journeys. Full negative/boundary,
report aggregation, permission/role, concurrent write and browser UI coverage
remains incomplete. The isolated payment failures and unresolved defects
prevent release approval.

## Phase 3 – Fix and regression results

The earlier Phase 1 and Phase 2 observations above are historical. The
following results supersede them where stated.

| Check | Before | After | Evidence |
|---|---|---|---|
| Valid registration | HTTP 200 | HTTP 201 | Mock-backed response contract and disposable-MongoDB persisted owner, bcrypt password comparison and token checks. |
| Invalid / duplicate registration | HTTP 400 / 409 | HTTP 400 / 409 | Isolated HTTP and database integration tests. |
| General limit on aliases | Legacy route omitted policy | Canonical and legacy return HTTP 429 on a shared exhausted counter | Alternating canonical and legacy requests with a two-request limit in `qaRateLimitContract.test.js`. |
| Fresh indexes | MongoDB index options conflict | Index initialization succeeds; duplicate email insert yields MongoDB 11000 | Disposable MongoDB; index tests also verified repeated index creation. |
| Existing webhook index | Non-TTL index conflicts with schema TTL | Converted via guarded `collMod` in disposable DB; unique event index retained | Migration also rejects records at or near expiry. The configured database was not changed. |
| Existing non-unique user email index | Not established | Duplicate-record simulation rejects unique index creation with MongoDB 86 | Records and non-unique index preserved; manual remediation is required. |
| Partial payment completion | HTTP 200; invoice incorrectly `paid`, amount_paid 0 | Still HTTP 200; invoice incorrectly `paid`, amount_paid 0 | Both accounting tests still fail. No QA-04 fix has been implemented. |

Commands executed:

```powershell
npm test -- --silent
npx jest 'qaRegistrationContract|qaRateLimitContract' --runInBand --silent
$env:QA_INTERNAL='1'
npx jest qaIndexes --runInBand --silent
npx jest qaInternalIntegration --runInBand --silent
npx jest qaPaymentAccounting --runInBand --silent
```

Default suite: **124 passed, 126 skipped**, with Jest's open-handle warning.
Registration/rate-limit: **2 passed**; index regression: **3 passed**;
isolated integration: **12 passed, 2 failed** (QA-04). The integration
initializes the actual model indexes on a disposable MongoDB and mocks
Nodemailer and Stripe persistently. It uses no production data. The separate
96-case live-server QA suite was not rerun against the shared server.

The additional accounting regression used a disposable single-node replica set
and returned **4 passed, 9 failed** after the refund safeguard. Pending, failed
and cancelled payments that had not been completed passed. Partial and direct-completed payments
incorrectly marked invoices paid; a second payment returned 409 rather than
201; repeat completion returned 409 rather than 200; overpayment completion
returned 200 rather than 409; a cancelled completed payment did not reopen its
invoice; and concurrent completion left `amount_paid` at zero. Revenue reported
10.00 after a 10.00 partial payment, but the outstanding report returned no
row instead of 10.90. A synthetic local refund event was acknowledged before
the safeguard, but afterward the handler rejected it without inserting a
processed-event marker; the local webhook returned HTTP 503 with signature
verification mocked. Tests stopping at an earlier assertion do not establish
their later report or database assertions.

Separate payment records, transaction-required settlement, overpayment
rejection and reversal on completed-status change were approved but remain
unimplemented. Deferred refund handling was implemented; it does not reconcile
previously processed refunds. Index conversion for a non-unique user
email index is also not implemented. See the Phase 3 report for deployment
limitations.

## Phase 4 – Payment implementation results

The Phase 3 results above are historical. **Overall BLOCKED: do not release.**

| Classification | Evidence |
|---|---|
| PASS | Original 13 payment cases and additional disposable replica-set cases covering idempotency, concurrent settlements, rollback, reporting, currency precision, legacy-index migration, provider-reference uniqueness and local webhook handling. |
| PASS | Disposable standalone MongoDB rejects settlement with 503 and preserves the payment and invoice. The 14-case internal API integration and three index cases pass. |
| PASS | Default Jest run: 124 passed, 137 skipped, 0 failed. Jest emitted its existing open-handle warning. Skipped opt-in/live cases are not counted as passed. |
| FAIL | Provider charging has not been safely implemented; the process endpoint deliberately returns 503 without calling Stripe. |
| BLOCKED | Legacy completed payment amounts and invoice statuses require externally verified reconciliation and a complete backfill before release. Migration of the invoice index alone does not backfill records. |
| NOT TESTED | Real Stripe/email, configured or production MongoDB, sharded deployments, failover and production-data reconciliation. |

The isolated command was:

```powershell
$env:QA_INTERNAL='1'
npx jest 'qaPaymentAccounting|qaPaymentStandalone|qaInternalIntegration|qaIndexes' --runInBand --silent
```

Result: **41 passed, 0 failed**. A final focused accounting rerun, including
the additional invoice-statistics assertion, passed **23/23**. Two simultaneous
different payments returned **200/409**
when both could not fit. Overpayment returned **409**, a repeated completion
returned **200**, a reused creation key returned the same record, and a
changed request with that key returned **409**. A synthetic transaction
failure returned **503** with no partial database update. A local refund
callback returned **503** and created no processed-event marker.

Migration test results apply only to disposable data. Existing records were
preserved during index replacement; a simulated duplicate provider reference
prevented removal of the old unique invoice index. Deployment requires
maintenance, backup, historical reconciliation and client updates for the
new required payment idempotency key and reporting contracts. See the Phase 4
report for the migration gate and limitations.

## Phase 5 - separate final execution results

Each Jest invocation used synthetic credentials and either an unreachable
loopback MongoDB URL or a disposable loopback MongoDB. Integration suites
mocked Stripe and email. No live server was targeted. The following are the
actual final terminal summary lines; the runs overlap and must not be added.

### Default: `npm test -- --silent`

```text
Test Suites: 5 skipped, 18 passed, 18 of 23 total
Tests:       137 skipped, 124 passed, 261 total
Snapshots:   0 total
Time:        36.145 s, estimated 118 s
```

Exit 0. Jest additionally warned that it did not exit one second after the
run due to possible asynchronous operations.

### Accounting: `npx jest qaPaymentAccounting --runInBand --silent`

```text
Test Suites: 1 passed, 1 total
Tests:       23 passed, 23 total
Snapshots:   0 total
Time:        18.652 s, estimated 44 s
```

Exit 0. The suite includes payment index migration tests.

### Internal: `npx jest qaInternalIntegration --runInBand --silent`

```text
Test Suites: 1 passed, 1 total
Tests:       14 passed, 14 total
Snapshots:   0 total
Time:        16.636 s
```

Exit 0; the full log includes sanitized request-by-request HTTP codes.

### Standalone: `npx jest qaPaymentStandalone --runInBand --silent`

```text
Test Suites: 1 passed, 1 total
Tests:       1 passed, 1 total
Snapshots:   0 total
Time:        14.233 s
```

Exit 0; settlement was correctly rejected with 503 without partial writes.

### Indexes: `npx jest qaIndexes --runInBand --silent`

```text
Test Suites: 1 passed, 1 total
Tests:       3 passed, 3 total
Snapshots:   0 total
Time:        11.77 s
```

Exit 0; the existing non-unique User email-index scenario remains a manual
migration blocker, not an automatically repaired index.

### Existing payment and billing tests

Command: `npx jest --runTestsByPath tests\payment.test.js tests\invoicePayment.test.js tests\servicesBilling.test.js --runInBand --silent`

```text
Test Suites: 3 passed, 3 total
Tests:       16 passed, 16 total
Snapshots:   0 total
Time:        12.915 s
```

Exit 0.

### Independent probes

The final disposable replica-set script exited 0 after emitting
`AUDIT_COMPLETE {"observations":15}`: **9 PASS, 5 FAIL, 1 RISK**, not Jest
tests. It recorded exact payment documents, invoice values, HTTP statuses,
report outputs and six synthetic migration anomaly categories. A `refund.created`
webhook used a stubbed signature constructor. Full results and interpretation:
[QA_PAYMENT_PHASE5_AUDIT.md](QA_PAYMENT_PHASE5_AUDIT.md).

Earlier audit-script attempts failed first because a synthetic registration
email had an invalid TLD, then twice because a numeric-equality assertion
required a particular decimal string scale (`0.001` versus
`0.00100000000000000`, and similarly `20.899`). Those were harness/format
errors, not application failures; the final script compares numeric text
without requiring identical trailing zeroes. The five final FAIL observations
remain genuine observed accounting/policy failures.

Full terminal output, JSON test results and the standalone probe script are
preserved under the current session's `files` directory:

`C:\Users\stami\.copilot\session-state\01ebe9ac-cfd7-4495-9c8f-1557be9efa68\files`

Logs are `phase5-default.log`, `phase5-accounting.log`, `phase5-internal.log`,
`phase5-standalone.log`, `phase5-indexes.log`, `phase5-billing.log`, and
`phase5-independent-final2.log`. PowerShell's `NativeCommandError` wrapper
around Jest stderr in those logs did not indicate a nonzero process exit.
No actual historical or production MongoDB was accessed; real provider,
email, and deployed mobile UI flows remain untested.

## Phase 6 - final isolated runs

The final runs used synthetic environment values, `QA_LIVE=0`, an unreachable
loopback `MONGODB_URL` until each disposable test server supplies its own URI,
and a session-only Jest config that mocks dotenv, Stripe and Nodemailer.
`QA_INTERNAL=0` for default, refund and billing; `QA_INTERNAL=1` for the
replica-set, standalone and index runs. No real provider or SMTP call was made.
The config is
`C:\Users\stami\.copilot\session-state\01ebe9ac-cfd7-4495-9c8f-1557be9efa68\files\phase6JestConfig.cjs`.

Each command was a separate invocation, captured to its own log:

```powershell
npx jest --config $config --runInBand --silent
npx jest --config $config --runInBand --silent --runTestsByPath tests\qaPaymentAccounting.test.js
npx jest --config $config --runInBand --silent --runTestsByPath tests\qaPaymentWebhookIntegrity.test.js
npx jest --config $config --runInBand --silent --runTestsByPath tests\paymentRefundIntegrity.test.js
npx jest --config $config --runInBand --silent --runTestsByPath tests\qaInternalIntegration.test.js
npx jest --config $config --runInBand --silent --runTestsByPath tests\qaPaymentStandalone.test.js
npx jest --config $config --runInBand --silent --runTestsByPath tests\qaIndexes.test.js
npx jest --config $config --runInBand --silent --runTestsByPath tests\payment.test.js tests\invoicePayment.test.js tests\servicesBilling.test.js
```

Final terminal summaries:

```text
default:    Test Suites: 6 skipped, 19 passed, 19 of 25 total
            Tests:       150 skipped, 131 passed, 281 total
accounting: Test Suites: 1 passed, 1 total
            Tests:       28 passed, 28 total
webhook:    Test Suites: 1 passed, 1 total
            Tests:       8 passed, 8 total
refund:     Test Suites: 1 passed, 1 total
            Tests:       7 passed, 7 total
internal:   Test Suites: 1 passed, 1 total
            Tests:       14 passed, 14 total
standalone: Test Suites: 1 passed, 1 total
            Tests:       1 passed, 1 total
indexes:    Test Suites: 1 passed, 1 total
            Tests:       3 passed, 3 total
billing:    Test Suites: 3 passed, 3 total
            Tests:       16 passed, 16 total
```

Every invocation exited 0; all failed counts are zero. Results overlap and
must not be summed. Full output is in the session `files` directory under
`phase6-final-default.log`, `phase6-final-accounting.log`,
`phase6-final-webhook.log`, `phase6-final-refund.log`,
`phase6-final-internal.log`, `phase6-final-standalone.log`,
`phase6-final-indexes.log`, and `phase6-final-billing.log`.
PowerShell can wrap native stderr as `NativeCommandError`; the process exit
codes above were captured separately.

Earlier, a full-suite run during ongoing edits failed: 18 suites passed,
1 failed, 6 skipped; 130 tests passed, 1 failed, 148 skipped. The repository
unit test timed out because the new reconciliation preflight was not mocked;
the mock was added and the final run above passed. Earlier pre-fix refund and
webhook regressions also failed as documented in the Phase 6 report. These
results are not hidden by the later pass.

`git diff --check` passed; explicitly checked newly added Phase 6 report and
test files also had no trailing whitespace. Production data, real signatures,
external services, actual mobile flows and production deployment are
**NOT TESTED/BLOCKED**.
