# API and user-flow QA report

> The following sections preserve the Phase 1 snapshot. Phase 2 results and the
> later Phase 3 results appear at the end of this report and supersede it.

## 1. Executive summary

**Assessment: INCONCLUSIVE.** Invoice-management backend at
`http://localhost:3333`, tested 2026-12-11. The server returned a healthy
response. All 51 canonical endpoints were reached by at least one live
negative/smoke check, but **50 of 51 have no live success-path verification**.
The only live positive endpoint check was health. A reachable server does not
establish that its configured database, mail transport or Stripe environment
is isolated or safe to mutate.

| Measure | Result |
|---|---:|
| Canonical API operations discovered / reached live | 51 / 51 |
| Additional legacy aliases discovered / reached live | 50 / 43 |
| Existing automated tests, predominantly mocked | 122 passed, 0 failed |
| New live automated checks | 96 passed, 0 failed |
| Isolated registration-contract regression | 0 passed, 1 failed |
| Automated case executions, including setup retry | 220: 218 passed, 2 failed |
| Opt-in QA cases skipped in default-mode check | 97 (separately executed above) |
| Full live success paths for non-health operations | 0; blocked/not run |
| Live database-backed workflows completed | 0 |

One of the two failed executions was a test-fixture error (an invalid test
email), corrected before the final regression run; the other is QA-01. These
are test-case counts, **not** a count of all individual assertions or requested
scenarios. Unexecuted matrix cases were not individually enumerated or counted.
The tests do not establish end-to-end release readiness. The original suite
was run before the two opt-in QA files were added. Two additional live header
comparisons were observations, not automated test cases.

## 2. Inventory and contract

See [QA_API_INVENTORY.md](QA_API_INVENTORY.md) for all operations, methods,
auth, inputs, validation and intended success codes. The 50 `/api` operations
also have legacy paths without `/api`. Authentication accepts an access token;
the Stripe endpoint instead checks a signature. The standard error envelope is
expected to contain `success:false`, an error message, `code` and `statusCode`.
Health and webhook responses have different shapes.

## 3. API-by-API results

The table gives **actual live HTTP codes**, not mocked codes. `N` is a request
with no token and no body, expecting `401` and JSON `success:false`. `V` is the
invalid JSON body in the table, expecting `400` and JSON `success:false`.
`S` is a request without a Stripe signature, expecting `400` and
`success:false`. `H` expects `200`, JSON and `success:true`. Each row passed
those assertions. For every `N` row, the same request to the legacy alias also
returned `401`; webhook aliases both returned `400`. These checks did **not**
validate success responses, persistence, valid-token authorization, payload
semantics or downstream business logic. Success scenarios and database
verification in every row except health are **BLOCKED/not executed**. No DB
write is expected from the exercised validation/authentication failures, but
database state was not independently inspected.

| ID | Method and canonical endpoint | Live scenario / request | Expected / actual | Result |
|---|---|---|---|---|
| API-001 | GET /health | H | 200 / 200 | PASS |
| API-002 | POST /api/user/register | V `{}` | 400 / 400 | PASS |
| API-003 | POST /api/user/login | V invalid email, nonempty password | 400 / 400 | PASS |
| API-004 | POST /api/user/refresh | V `{}` | 400 / 400 | PASS |
| API-005 | PATCH /api/user/change-password | N | 401 / 401 | PASS |
| API-006 | POST /api/user/password-reset/request | V invalid email | 400 / 400 | PASS |
| API-007 | POST /api/user/password-reset/confirm | V short token and password | 400 / 400 | PASS |
| API-008 | POST /api/user/email-verification/request | N | 401 / 401 | PASS |
| API-009 | POST /api/user/email-verification/confirm | V short token | 400 / 400 | PASS |
| API-010 | POST /api/user/edit | N | 401 / 401 | PASS |
| API-011 | DELETE /api/user/logout | N | 401 / 401 | PASS |
| API-012 | DELETE /api/user/logout-all | N | 401 / 401 | PASS |
| API-013 | GET /api/user/user | N | 401 / 401 | PASS |
| API-014 | POST /api/user/verify | V `{}` | 400 / 400 | PASS |
| API-015 | POST /api/customer/create | N | 401 / 401 | PASS |
| API-016 | GET /api/customer/all | N | 401 / 401 | PASS |
| API-017 | GET /api/customer/:id | N; synthetic ObjectId | 401 / 401 | PASS |
| API-018 | PUT /api/customer/:id | N; synthetic ObjectId | 401 / 401 | PASS |
| API-019 | DELETE /api/customer/:id | N; synthetic ObjectId | 401 / 401 | PASS |
| API-020 | GET /api/customer/statistics/overview | N | 401 / 401 | PASS |
| API-021 | POST /api/item/create | N | 401 / 401 | PASS |
| API-022 | GET /api/item/all | N | 401 / 401 | PASS |
| API-023 | GET /api/item/search | N | 401 / 401 | PASS |
| API-024 | GET /api/item/:id | N; synthetic ObjectId | 401 / 401 | PASS |
| API-025 | PUT /api/item/:id | N; synthetic ObjectId | 401 / 401 | PASS |
| API-026 | DELETE /api/item/:id | N; synthetic ObjectId | 401 / 401 | PASS |
| API-027 | GET /api/item/category/:category | N; category `qa` | 401 / 401 | PASS |
| API-028 | POST /api/invoice/create | N | 401 / 401 | PASS |
| API-029 | PUT /api/invoice/:invoiceId | N; synthetic ObjectId | 401 / 401 | PASS |
| API-030 | POST /api/invoice/edit | N | 401 / 401 | PASS |
| API-031 | GET /api/invoice/all | N | 401 / 401 | PASS |
| API-032 | GET /api/invoice/:invoiceId/delivery | N; synthetic ObjectId | 401 / 401 | PASS |
| API-033 | GET /api/invoice/statistics | N | 401 / 401 | PASS |
| API-034 | GET /api/invoice/:invoiceId | N; synthetic ObjectId | 401 / 401 | PASS |
| API-035 | PATCH /api/invoice/:invoiceId/status | N; synthetic ObjectId | 401 / 401 | PASS |
| API-036 | DELETE /api/invoice/:invoiceId | N; synthetic ObjectId | 401 / 401 | PASS |
| API-037 | POST /api/invoice/send | N | 401 / 401 | PASS |
| API-038 | POST /api/payment/create | N | 401 / 401 | PASS |
| API-039 | GET /api/payment/all | N | 401 / 401 | PASS |
| API-040 | GET /api/payment/:id | N; synthetic ObjectId | 401 / 401 | PASS |
| API-041 | PUT /api/payment/:id/status | N; synthetic ObjectId | 401 / 401 | PASS |
| API-042 | POST /api/payment/:id/process | N; synthetic ObjectId | 401 / 401 | PASS |
| API-043 | GET /api/payment/statistics/overview | N | 401 / 401 | PASS |
| API-044 | GET /api/payment/status/:status | N; status pending | 401 / 401 | PASS |
| API-045 | GET /api/reports/invoice-aging | N | 401 / 401 | PASS |
| API-046 | GET /api/reports/revenue | N | 401 / 401 | PASS |
| API-047 | GET /api/reports/payments | N | 401 / 401 | PASS |
| API-048 | GET /api/reports/top-customers | N | 401 / 401 | PASS |
| API-049 | GET /api/reports/monthly-trends | N | 401 / 401 | PASS |
| API-050 | GET /api/reports/outstanding-balances | N | 401 / 401 | PASS |
| API-051 | POST /api/webhooks/stripe | S `{}` | 400 / 400 | PASS |

Additional live checks: malformed access token on `GET /api/user/user` returned
`401`; malformed JSON on `POST /api/user/login` returned `400`. Both asserted
`success:false`. Live success bodies and error details beyond those assertions
were not systematically captured. The selected authentication response
observed separately was `{"success":false,"code":"AUTHENTICATION_REQUIRED",
"message":"Access denied. No token provided."}` (other envelope fields omitted).
No credentials or response tokens are included.

**Registration contract failure:** isolated HTTP test through the real
controller and `AuthService`, with mocked repositories and audit, sent valid
synthetic registration data. Documented expected `201`; actual `200` and the
assertion failed. This was **not a live database-backed registration**. See
QA-01 below.

## 4. User journeys

| Flow and step | Expected | Actual evidence / DB verification | Result |
|---|---|---|---|
| Registration: validate / create / default role / hash / duplicate | 400 invalid; 201 create; persisted unique user and hash | Empty body live 400; valid registration isolated 200 with mocked persistence; no DB check | PARTIAL; QA-01 |
| Login: invalid / valid / protected request | 400 invalid format; 200 valid; valid token accepted | Invalid email live 400; valid login and DB not tested | PARTIAL |
| Profile: get / update / persistence / cross-user | 200 for owner, rejection for other account | Missing token live 401; no valid token, cross-user or DB check | BLOCKED |
| Forgot password: request / email / enumeration | generic 200 for registered and unknown, safe mail delivery | Invalid email live 400; existing `passwordReset.test.js` tests generic behavior with mocked model and mail; real email and DB not tested | PARTIAL |
| Reset password: issue / confirm / reuse / expiry / login | one-time expiring token; password changed and sessions revoked | Invalid short input live 400; existing mocked tests exercise issue, expiry, reuse and old/new credentials; no real mail or DB check | PARTIAL |
| Change password: current / new / session revocation | 200 on valid; invalid input rejected; new password works | Missing token live 401; existing tests use mocked user/repositories; no live persisted change | PARTIAL |
| Logout / logout-all | sessions revoked, old tokens rejected | Missing token live 401; mocked controller tests only; no live session | PARTIAL |
| Customer and item CRUD / search | scoped records, validation, persisted changes | Missing-token checks only; existing tests mock services/repositories | BLOCKED |
| Invoice: create / list / update / transition / archive / send | persisted correct totals and tenant scope; idempotency; safe mail | Missing-token checks only; existing tests use mocks; no live billing data or mail | BLOCKED |
| Payment: create / status / provider / reports | correct balances and status, safe Stripe test mode | Missing-token checks only; no Stripe calls, payment or DB verification | BLOCKED |
| Email verification / webhook | one-time verification and signed provider events | Missing token or signature rejected live; valid action/provider integration not run | PARTIAL |

Existing mocked tests provide useful regression evidence, not proof of actual
MongoDB transactions, user isolation, email delivery, Stripe behavior, token
expiry in a deployed session or UI navigation.

## 5. Security findings

### QA-02 — legacy aliases bypass the general API rate limiter

**Severity: Medium.** `src/routes/index.js` mounts the general limiter only
under `/api/`, then mounts the same controllers under legacy prefixes. A single
non-destructive comparison of `GET /api/customer/all` and
`GET /customer/all`, both without credentials, returned 401 for both. The
first included `RateLimit-Policy: 100;w=900`; the second had no such header.
Source confirms the legacy mount bypasses this general limiter. Other
route-specific limiters, including login and recovery, still apply where
defined; this finding does not claim their bypass. No high-volume test was run.
Apply the same shared general limiter to both prefixes, or retire the aliases.

The missing-token checks and one malformed-token check passed. Expired tokens,
IDOR, cross-account isolation, role boundaries with real users, CORS policy,
injection, logging, secret leakage and security of real persisted passwords
were not comprehensively tested. Existing password tests use mocked state.

## 6. Defects

### QA-01 — registration returns 200 instead of documented 201

**Severity: Medium; module:** user registration; **endpoint:**
`POST /api/user/register`. Reproduce with
`$env:QA_REGRESSION='1'; npx jest qaRegistrationContract --runInBand`.
Expected 201 per controller's Swagger contract; actual 200 in the isolated
controller/service test. `AuthService.register` returns a success object
without `statusCode`; the controller passes that undefined value to
`sendSuccess`, which defaults to 200. The existing controller test mocks a
service response containing 201 and therefore does not expose this mismatch.
Return 201 explicitly on successful registration and retain a regression test.
No application code was changed.

### QA-02 — legacy routes miss general rate limiting

See security finding above. **Expected:** equivalent general protection on both
registered paths. **Actual:** legacy paths bypass it. **Root cause:**
prefix-specific middleware placement. Recommend sharing the limiter across both
mounts, with tests for both aliases.

## 7. UI testing

No registration, login, reset or profile frontend was found in this backend
repository. `views/index.html` contains a Stripe payment form, not the requested
account UI. No browser flows were run and no UI behavior is claimed. Backend
negative requests and mocked tests are not UI tests. Payment UI also remains
untested because a controlled Stripe test environment was not established.

## 8. Coverage and limitations

| Module | Canonical operations | Live reached | Live positive | Live negative |
|---|---:|---:|---:|---:|
| Health | 1 | 1 | 1 | 0 |
| User | 13 | 13 | 0 | 13 |
| Customer | 6 | 6 | 0 | 6 |
| Item | 7 | 7 | 0 | 7 |
| Invoice | 10 | 10 | 0 | 10 |
| Payment | 7 | 7 | 0 | 7 |
| Reports | 6 | 6 | 0 | 6 |
| Webhook | 1 | 1 | 0 | 1 |

These counts describe at least one request per operation, not comprehensive
scenario coverage. The seven public user legacy aliases were not exercised.
42 protected routes were checked without authentication on both canonical and
legacy paths; one malformed token was checked. Real 403 authorization, 404
ownership, 409 duplicate/idempotency, 429, 500, failure rollback, concurrent
requests, full input boundaries and all success paths remain unverified.

## 9. Recommendations

1. Fix QA-01 and QA-02, then rerun their regression checks.
2. Provide a disposable MongoDB/database namespace and a server explicitly
   configured to use it; verify ownership and cleanup for every test-created
   document before running write scenarios.
3. Use a local mail sink and Stripe test credentials/webhook signing secret;
   never send real email or charge a real payment method. Exercise complete
   registration, reset, change-password, invoice and payment journeys.
4. Add real two-account IDOR/role checks, persistence and rollback assertions,
   valid/expired token checks, boundary and malformed-input cases, and
   idempotency/concurrency tests. Confirm actual response schemas and codes.
5. Test the separate frontend against the isolated backend, including form
   errors, notifications, session expiry and navigation.

## 10. Final assessment

**Phase 1: INCONCLUSIVE.** The live checks show limited negative-path behavior, the
existing mocked suite passes, and one isolated contract regression fails.
Significant functional, persistence, authorization, security and UI coverage
remains unexecuted. Findings and passing mocks must not be interpreted as a
release sign-off.

## Phase 2 – Internal Integration Testing Results

### Environment and scope

On 2026-12-11, `GET http://localhost:3333/health` returned 200. The configured
MongoDB URI in this workspace is non-loopback or multi-host, and the running
server's effective configuration and database disposability could not be
established. **No write tests targeted port 3333 or that configured database.**
Instead, tests used a fresh `mongodb-memory-server` instance bound to loopback
and an ephemeral loopback HTTP listener running the actual Express app.
Both were stopped after the run. Synthetic test users, tokens, credentials and
records belonged only to that database. No application business code changed.

The final integration run executed 14 Jest cases: 12 passed and 2 failed on
payment accounting. It made 91 HTTP requests across the 47 in-scope internal
operations; all status assertions matched their configured expectations, but
registration setup temporarily accepted 200 or 201 so the journey could
continue. The separate contract regression correctly expects 201 and fails.
Two additional regression cases for QA-01 and QA-02 both failed as expected.

An initial fresh-database index initialization failed because conflicting
`User.email` indexes have the same name (QA-03). For subsequent functional
tests only, automatic index creation was disabled and the required unique
indexes were explicitly installed in the disposable database. This is a test
fixture workaround, not a production fix; the full automatic-index behavior
remains failed and other indexes were not exhaustively validated.

The final isolated suite used a persistent Nodemailer module mock and an
inert Stripe module mock. **Safety incident:** in an earlier run a Nodemailer
spy installed in `beforeAll` was restored by Jest before the recovery test.
The recovery endpoint was called with a synthetic recipient and synthetic
credentials. An outbound SMTP connection attempt **may have occurred**; delivery
is not confirmed. The spy was replaced with a module mock and later recovery
and verification tests explicitly checked the mock before use. No Stripe
processing or webhook endpoint was invoked in Phase 2.

### Results by endpoint

`PASS` here means only the listed sampled checks passed, **not** comprehensive
validation of all possible inputs. `FAIL` identifies an observed contract or
business defect. All status codes below were observed on the isolated server,
except health on port 3333. Bodies and authorization headers were synthetic;
specific request examples and results are in the execution log and test
script. DB assertions were made for selected writes, ownership and totals,
not for every request. Three external operations are **OUT OF SCOPE**.

| API ID | Method and endpoint | Phase 2 status | Observed codes / scope |
|---|---|---|---|
| API-001 | GET /health | PASS | 200 on existing server; DB health not established |
| API-002 | POST /api/user/register | FAIL | 200 vs documented 201; missing 400, duplicate 409; hashed user/defaults persisted |
| API-003 | POST /api/user/login | PASS | 200 valid, 401 wrong/old password |
| API-004 | POST /api/user/refresh | PASS | 200 rotation, 401 reused refresh token |
| API-005 | PATCH /api/user/change-password | PASS | 200 valid, 400 wrong current password; old session rejected |
| API-006 | POST /api/user/password-reset/request | PASS | 200 registered and unknown; fake transport; hashed action persisted |
| API-007 | POST /api/user/password-reset/confirm | PASS | 200 valid; 400 reused and expired; session revoked |
| API-008 | POST /api/user/email-verification/request | PASS | 200; fake transport |
| API-009 | POST /api/user/email-verification/confirm | PASS | 200 valid, 400 reused; verified flag persisted |
| API-010 | POST /api/user/edit | PASS | 200 full required fields, 400 incomplete; address persisted |
| API-011 | DELETE /api/user/logout | PASS | 200; old access token 401 |
| API-012 | DELETE /api/user/logout-all | PASS | 200; old access token 401 |
| API-013 | GET /api/user/user | PASS | 200 valid, 401 expired/revoked |
| API-014 | POST /api/user/verify | PASS | 200 valid; negative not rerun in Phase 2 |
| API-015 | POST /api/customer/create | PASS | 201 valid, 400 invalid email |
| API-016 | GET /api/customer/all | PASS | 200 search/pagination sample |
| API-017 | GET /api/customer/:id | PASS | 200 owned, 404 cross-tenant, 400 malformed ID |
| API-018 | PUT /api/customer/:id | PASS | 200 partial; persisted name |
| API-019 | DELETE /api/customer/:id | PASS | 200 test-owned temporary customer |
| API-020 | GET /api/customer/statistics/overview | PASS | 200; values not independently reconciled |
| API-021 | POST /api/item/create | PASS | 201 valid, 400 negative price |
| API-022 | GET /api/item/all | PASS | 200 paginated sample |
| API-023 | GET /api/item/search | PASS | 200 and one matching item |
| API-024 | GET /api/item/:id | PASS | 200 owned, 404 cross-tenant |
| API-025 | PUT /api/item/:id | PASS | 200; 10% tax rate persisted |
| API-026 | DELETE /api/item/:id | PASS | 200 test-owned temporary item |
| API-027 | GET /api/item/category/:category | PASS | 200; contents not independently reconciled |
| API-028 | POST /api/invoice/create | PASS | 201; 400 missing key, 409 key conflict, 404 foreign references; replay and totals verified |
| API-029 | PUT /api/invoice/:invoiceId | PASS | 200 full update; negative cases limited |
| API-030 | POST /api/invoice/edit | PASS | 200 full update; legacy-create path not retested |
| API-031 | GET /api/invoice/all | PASS | 200 draft filter and pagination sample |
| API-032 | GET /api/invoice/:invoiceId/delivery | PASS | 200; no external delivery initiated |
| API-033 | GET /api/invoice/statistics | PASS | 200; values not independently reconciled |
| API-034 | GET /api/invoice/:invoiceId | PASS | 200 owned and archived, 404 cross-tenant |
| API-035 | PATCH /api/invoice/:invoiceId/status | PASS | 200 draft to issued, 409 repeated transition |
| API-036 | DELETE /api/invoice/:invoiceId | PASS | 200; archived status persisted |
| API-037 | POST /api/invoice/send | OUT OF SCOPE | sends email; not invoked |
| API-038 | POST /api/payment/create | PASS | 201 pending, 409 duplicate, 400 negative amount; amount persisted |
| API-039 | GET /api/payment/all | PASS | 200; list contents not exhaustively reconciled |
| API-040 | GET /api/payment/:id | PASS | 200 owned, 404 cross-tenant |
| API-041 | PUT /api/payment/:id/status | FAIL | 200 completed partial payment incorrectly marks invoice paid; 400 invalid, 404 cross-tenant |
| API-042 | POST /api/payment/:id/process | OUT OF SCOPE | invokes Stripe; not invoked |
| API-043 | GET /api/payment/statistics/overview | PASS | 200; totals not independently reconciled |
| API-044 | GET /api/payment/status/:status | PASS | 200 pending; result contents not exhaustively reconciled |
| API-045 | GET /api/reports/invoice-aging | PASS | 200; bucket values not independently reconciled |
| API-046 | GET /api/reports/revenue | PASS | 200 empty completed set, 400 invalid date |
| API-047 | GET /api/reports/payments | PASS | 200; aggregate values not independently reconciled |
| API-048 | GET /api/reports/top-customers | PASS | 200; total 20.90 independently checked |
| API-049 | GET /api/reports/monthly-trends | PASS | 200; aggregate values not independently reconciled |
| API-050 | GET /api/reports/outstanding-balances | PASS | 200; pending invoice outstanding 20.90 checked before payment completion |
| API-051 | POST /api/webhooks/stripe | OUT OF SCOPE | Stripe webhook not invoked |

### Business and security evidence

* Two tenant accounts were created. Cross-tenant reads of customer, item,
  invoice and payment returned 404; a cross-tenant payment update returned 404.
  Cross-tenant writes for every other operation and permission-restricted roles
  remain untested.
* Invoice calculation was independently checked: `2 × 10.00 − 1.00 = 19.00`,
  plus 10% tax `1.90`, total `20.90`. Snapshot and persisted total matched.
  Replaying an idempotency key returned the same invoice; a changed payload
  returned 409.
* Reset and verification tokens were supplied through an in-process fake mail
  transport, never printed in the report. The reset token hash, expiry and
  consumption were checked in MongoDB; expired/reused tokens returned 400.
  For test independence, the isolated recovery limiter's IP counter was reset
  between verification and recovery flows; 429 behavior was not tested.
* QA-01 and QA-02 remain reproducible via the two opt-in regression tests;
  neither was fixed as application changes were excluded.

### New defects

**QA-03 — conflicting user email indexes, Medium.** Fresh isolated MongoDB
initialization raised `IndexOptionsConflict` while building `email_1`: the
schema declares `email` unique and separately declares a non-unique
`UserSchema.index({email:1})` with the same generated name. The unique index
was created first in this run; the later incompatible declaration failed.
Do not assume all schema indexes initialized. Remove the redundant declaration
and verify a fresh database and existing deployments. Test fixture explicitly
disabled auto-indexing only after recording the failure.

**QA-04 — partial completed payment marks a whole invoice paid, High.**
Create and issue a USD 20.90 invoice, create a pending cash payment of 10.00,
then set its status to `completed`. The update returns 200, but MongoDB shows
the invoice as `paid` despite the payment being less than the invoice total,
and `amount_paid` remains 0 rather than the collected 10.00.
This can misstate balances and invoice lifecycle. Require full settlement before
marking paid, and consistently track the collected and outstanding amounts.
The failure is reproducible entirely in the isolated database, without Stripe.

### Remaining limitations and current assessment

Only representative boundaries, filters, date ranges and report aggregates
were exercised. Full payment and cancellation matrices, every validation
boundary, invalid foreign keys, role/permission combinations, race conditions,
rollback behavior, and full report reconciliation remain unverified. No
frontend account-management application was available for browser testing.
External email delivery, Stripe processing and webhooks are OUT OF SCOPE.

**Current overall assessment: FAIL.** QA-04 is a high-impact accounting defect;
QA-01 through QA-03 also remain open. No release approval is implied.

## Phase 3 – Fix and regression results

**Overall: FAIL; incomplete.** QA-01 and QA-02 are fixed and verified.
QA-03 is fixed for fresh databases, but existing databases require index
inspection and may need migration or manual remediation. QA-04 is **not fixed**.
The requested multiple-payment and concurrent-settlement behavior has not been
implemented and must not be considered safe.

| Defect | Root cause and changes | Before / after evidence |
|---|---|---|
| QA-01 | Registration controller passed an absent service status to `sendSuccess`; it now explicitly sends 201 in `src/controllers/userController.js`. | Isolated controller regression 200 → 201; database-backed registration 201, invalid 400, duplicate 409; persisted owner and bcrypt hash checked. |
| QA-02 | The general limiter was mounted only under `/api`; `src/routes/index.js` now mounts the same limiter instance once across canonical and legacy prefixes. | Legacy policy header absent → present; alternating canonical/legacy requests share a two-request test quota and the next request returns 429. |
| QA-03 | `models/user.js` declared incompatible unique/non-unique `email_1` indexes; `models/processedWebhookEvent.js` also declared conflicting plain/TTL `processedAt_1` indexes. Removed the redundant declarations while preserving unique email and the intended TTL. | Fresh isolated database initializes all models, duplicate emails return MongoDB 11000, and a pre-existing webhook index can be converted without dropping unique indexes. A simulated non-unique user email index with duplicate records still fails index creation with MongoDB 86 and requires manual remediation. |
| QA-04 | Completion currently marks an invoice paid unconditionally and does not record the collected amount. Multiple payment records also conflict with the current unique invoice index and single-payment reporting/provider assumptions. | **Unchanged**: isolated payment completion HTTP 200; invoice total 20.90, payment 10.00, invoice becomes `paid`, `amount_paid` remains 0. Both accounting assertions still fail. |

Regression results: original suite **122 passed**; QA-01/QA-02
regressions **2 passed**; isolated index regressions **3 passed**; the
database-backed integration suite **12 passed, 2 failed**, both QA-04. The
separate replica-set accounting suite returned **4 passed, 9 failed**.
The passing cases covered deferred refund handling and pending, failed and
cancelled payments that had not been completed. The
96-case live-server QA suite was not rerun: the shared server's database
and rate-limit impact were not confirmed safe, and the suite includes webhook
requests. No external email or Stripe calls were made by the isolated
integration tests; their modules were mocked.

Changed application files: `models/user.js`, `models/processedWebhookEvent.js`,
`src/controllers/userController.js`, `src/routes/index.js` and `src/docs/API.md`.
The deferred-refund safeguard also changes `src/services/stripeWebhookService.js`
and `src/routes/stripeWebhook.routes.js`; `tests/controllers.test.js` checks
its HTTP error.
Regression files: `tests/qaRegistrationContract.test.js`,
`tests/qaRateLimitContract.test.js`, `tests/qaIndexes.test.js` and
`tests/qaInternalIntegration.test.js`, and `tests/qaPaymentAccounting.test.js`.
The first two run by default; the database-backed suites require `QA_INTERNAL=1`.

The user selected separate payment records and approved requiring MongoDB
transactions for settlement. That design remains **unimplemented**: it needs a
controlled payment-index migration, atomic/idempotent settlement, consistent
provider-event handling and updated reporting/compatibility tests. No payment
index or production data was modified.

The approved policy is to reject overpayment, reverse a completed payment's
accounting if its status changes, and leave refund events unacknowledged for
manual reconciliation. Only the refund safeguard has been implemented: refund
events return HTTP 503 without creating a processed-event marker, and require
manual reconciliation. The replica-set suite observed overpayment completion HTTP 200 instead of 409;
repeated full-payment completion HTTP 409 instead of 200; an incorrect
outstanding report (HTTP 200, no row) after a partial payment. Before the
safeguard, the local handler acknowledged a synthetic refund; after it, the
handler rejects it. The refund tests used only local code and an inert provider
mock; prior processed refunds still require operator review.

An existing non-unique `email_1` index is not automatically converted to
unique. In particular, if duplicates already exist, an operator must identify
and resolve them under an approved data-handling procedure and arrange a safe
unique-index migration before deploying. No such records or indexes were
modified in the configured database. Existing unique email indexes are
preserved.

### Existing processed webhook index migration

For deployments with an existing non-TTL `processedAt_1` index, review and
back up the target database before running
`node scripts/migrateWebhookProcessedAtIndex.js --apply` with `MONGODB_URL`
explicitly set. The migration uses MongoDB `collMod` (MongoDB 5.1 or later),
does not drop the index, and refuses to enable TTL when records are already
expired or close to expiry. It changes the index to the existing intended
30-day retention policy; records will expire in the future. It was tested only
against disposable MongoDB and **was not run on the configured database**.
Deployments with a conflicting or different TTL need manual review.

## Phase 4 – Payment accounting

**Overall: BLOCKED — not release-ready.** The sampled transactional accounting
regressions pass, but provider charging is deliberately disabled and existing
invoice balances have not been comprehensively backfilled or reconciled.
Earlier sections are historical and are superseded where this section differs.

| Classification | Result |
|---|---|
| PASS | A disposable replica-set run passed the original 13 payment cases and additional idempotency, multi-payment concurrency, rollback, currency precision, reporting, provider-callback and index-migration cases. The separate API integration, index and standalone checks also passed. |
| FAIL | End-to-end provider processing is not implemented: `POST /api/payment/:id/process` returns **503** (`PROVIDER_PROCESSING_UNAVAILABLE`) rather than charging. This is an intentional fail-closed change, not a successful provider test. |
| BLOCKED | Release requires safe provider reservation/reconciliation and a reviewed, tested historical accounting backfill. Existing `paid` invoices with incorrect or missing balances can remain wrong until explicitly reconciled; reports filtered by invoice status can also be wrong for such records. |
| NOT TESTED | Real Stripe, real email delivery, production or configured databases, sharded clusters, multi-node failover, production historical data and production deployment. |

### Observed payment behavior

* Partial completion: **200**; a 10.00 payment against 20.90 leaves the
  invoice `issued`, `amount_paid` 10.00 and `amount_due` 10.90.
* Remaining payment and multiple partials: creation **201**, completion
  **200**; a fully settled invoice becomes `paid`. Repeated completion
  returns **200** without a second collection.
* Overpayment is rejected with **409** at creation or completion; missing
  creation idempotency key returns **400**. Reusing the same key and payload
  returns **201** and the same record; changing its payload returns **409**.
* A completed payment changed to cancelled reverses accounting and reopens
  an otherwise `paid` invoice. Pending, failed and cancelled payments do not
  add collected revenue. Concurrent distinct completions exceeding a balance
  produced one **200** and one **409**.
* A synthetic invoice-write failure returned **503** and rolled back the
  payment update. Standalone MongoDB returned **503**
  (`TRANSACTIONS_REQUIRED`) without a partial settlement.
* A synthetic, locally handled provider-success event settled once; reusing
  its provider reference for another payment failed without settling it.
  Unsupported refund webhooks returned **503** without a processed-event
  marker. No external provider was called.

Changes introduce a required `Idempotency-Key` for payment creation (8–128
characters, same character rules as invoice keys). Clients must retain and
reuse the same key on retries; distinct keys represent independent payments
and cannot be automatically distinguished from accidental duplicate business
transactions. Payment statistics now include `byCurrency`; monetary values
in several reports are decimal strings, and mixed-currency aggregate
`totalAmount` is null. Consumers must be updated before deployment.

### Deployment and migration gate

No configured database was modified. On an independently verified backup or
staging copy first, stop all application writers and webhook consumers,
confirm a transaction-capable MongoDB deployment, and inventory old payment
records, owners, currencies, provider references, statuses and invoice totals.
Reconcile uncertain completed payments against authoritative accounting
evidence; do not assume that a legacy `amount_paid: 0` proves collection.

The opt-in `scripts/migratePaymentInvoiceIndex.js` requires an explicitly set
`MONGODB_URL`, `--apply` and `--confirm-maintenance`. It creates unique
merchant/idempotency and provider-intent indexes before removing the old
unique `invoice_1` index and creating its non-unique replacement. Conflicting
provider references stop migration before removal of invoice uniqueness.
Index operations are not atomic as a group; maintain downtime, back up first,
and rerun after an interrupted migration. Existing payment documents are not
deleted or backfilled by this script. Verify MongoDB index compatibility
(the disposable test used a recent MongoDB version), reconcile historical
invoice totals/statuses and payment values, and validate reports before
restarting writers. A complete backfill implementation and production
reconciliation remain outstanding.

## Phase 5 - independent audit: FAIL

The fresh default, payment replica-set, internal API, standalone rejection,
index and existing billing Jest runs passed, but independent disposable-data
checks reproduced five release-blocking defects: stale failure webhook
reverses a completed payment, unknown historical collection is guessed,
`refund.created` is acknowledged without accounting, an archived reversal
hides an outstanding balance, and a large accepted payment loses cents in
revenue reporting. Provider charging remains unavailable (503). A delayed
completion after reversal also cannot be distinguished from an intended new
completion.

The synthetic migration report identifies all six requested anomaly
categories; configured/production data and actual mobile compatibility were
not tested. See [QA_PAYMENT_PHASE5_AUDIT.md](QA_PAYMENT_PHASE5_AUDIT.md) for
actual HTTP codes, expected and persisted balances, separate test counts,
findings, limitations and release gates, and
[QA_PAYMENT_MIGRATION_DRY_RUN.md](QA_PAYMENT_MIGRATION_DRY_RUN.md) for the
fixture-only dry run. The Phase 4 broad statement that refund callbacks return
503 applies to `charge.refunded`, not every refund event type.
