# API inventory

Inventory date: 2026-12-11. Source of truth: `src/routes/index.js` and the
controller and route registrations. There are **51 canonical endpoints**:
health (1), user (13), customer (6), item (7), invoice (10), payment (7),
reports (6), webhook (1). The 50 `/api/...` endpoints also have legacy aliases
with `/api` removed; `/health` has no such alias. Swagger UI at `/api-docs`
is documentation middleware, not counted as a business API.

`A` means access token required (Bearer, `x-auth`, or supported cookie).
`P` means public; `S` means Stripe signature rather than user authentication.
Responses normally use `{success,message,data,statusCode,meta}`; errors have
`success:false`, `message`, `code` and `statusCode`. `/health` and the Stripe
webhook use their own JSON shapes. Success codes below are contract/source
expectations, **not evidence of a live success**; see the report for results.
All authenticated endpoints may return 401, and validation may return 400.
Database/service failures and endpoint-specific 404, 409, 429 or 500 responses
are possible; their exact conditions require further testing.

## Health and user

| Method and canonical path | Auth | Purpose; request and validation | Expected success |
|---|---|---|---|
| GET /health | P | Health; no body | 200 health JSON |
| POST /api/user/register | P | name (trimmed, min 4), email, password (8–128 characters), phone, address, base_currency; optional company | 201; Phase 2 actual 200 (QA-01), Phase 3 actual 201 |
| POST /api/user/login | P | email and nonempty password | 200 user and token pair |
| POST /api/user/refresh | P | refreshToken in body, header or supported cookie | 200 rotated tokens |
| PATCH /api/user/change-password | A | email, currentPassword, newPassword (8 characters to 72 UTF-8 bytes), matching confirmPassword | 200; sessions revoked |
| POST /api/user/password-reset/request | P | valid email | 200 generic response |
| POST /api/user/password-reset/confirm | P | token (32–256 chars), password (8 chars to 72 bytes), optional matching confirmPassword | 200 |
| POST /api/user/email-verification/request | A | no body required | 200 |
| POST /api/user/email-verification/confirm | P | token (32–256 chars) | 200 |
| POST /api/user/edit | A | phone, address, base_currency required; company optional | 200 user |
| DELETE /api/user/logout | A | optional refresh token depending on token source | 200 |
| DELETE /api/user/logout-all | A | no body | 200 |
| GET /api/user/user | A | no body | 200 user |
| POST /api/user/verify | P | token | 200 user |

Recovery requests share a five-per-hour IP limit; login and registration have
separate rate limiters. Never send real recovery/verification mail in a test
without a controlled recipient and mail transport.

## Customers and items

`:id` is a 24-hex MongoDB ObjectId. Customer and item list parameters include
page, limit, skip, search and an allowlisted sort. Refer to
`src/validations/listValidations.js` for exact sort choices and bounds.

| Method and canonical path | Auth | Purpose; request and validation | Expected success |
|---|---|---|---|
| POST /api/customer/create | A | name 2–100, email, phone 8–20, address 10–500 or nonempty addresses array | 201 customer |
| GET /api/customer/all | A | paginated customer list | 200 customers and pagination |
| GET /api/customer/:id | A | fetch owned customer | 200 customer |
| PUT /api/customer/:id | A | partial update; at least one valid customer field | 200 customer |
| DELETE /api/customer/:id | A | delete owned customer subject to business rules | 200 |
| GET /api/customer/statistics/overview | A | customer statistics | 200 statistics |
| POST /api/item/create | A | name 2–100, nonnegative price; optional description, category, nonnegative integer quantity | 201 item |
| GET /api/item/all | A | paginated item list | 200 items and pagination |
| GET /api/item/search | A | required `q`, optional pagination and sort | 200 items |
| GET /api/item/:id | A | fetch owned item | 200 item |
| PUT /api/item/:id | A | at least one valid item field; optional taxRateBps 0–10000 | 200 item |
| DELETE /api/item/:id | A | delete owned item subject to business rules | 200 |
| GET /api/item/category/:category | A | category path parameter | 200 items |

## Invoices

Create and update require `customer`, ISO `issued` and `due`, and 1–200
`items` each with an item ObjectId and positive integer quantity; optional
discount and compatibility fields are validated. Create and send require an
`Idempotency-Key` of 8–128 allowed characters. Invoice ID is a 24-hex
ObjectId. List supports bounded page/limit/skip, search, status, date range and
allowlisted sort. Totals and invoice number are server-generated.

| Method and canonical path | Auth | Purpose; request and validation | Expected success |
|---|---|---|---|
| POST /api/invoice/create | A | create invoice; required idempotency key and invoice body | 201 invoice |
| PUT /api/invoice/:invoiceId | A | update invoice; full invoice body | 200 invoice |
| POST /api/invoice/edit | A | deprecated create/update; optional invoiceId, create needs key | 200 update / 201 create |
| GET /api/invoice/all | A | list/search/filter invoices | 200 invoices and pagination |
| GET /api/invoice/:invoiceId/delivery | A | fetch delivery status | 200 deliveries |
| GET /api/invoice/statistics | A | invoice statistics | 200 statistics |
| GET /api/invoice/:invoiceId | A | fetch owned invoice | 200 invoice |
| PATCH /api/invoice/:invoiceId/status | A | status issued/void/archived; optional reason | 200 invoice |
| DELETE /api/invoice/:invoiceId | A | archive invoice, not hard delete | 200 invoice |
| POST /api/invoice/send | A | payment ObjectId and idempotency key; sends email | 200 delivery |

## Payments, reports and webhook

Payment `:id` is a 24-hex ObjectId. Report date filters accept ISO dates,
with a maximum 366-day interval. Report routes require the indicated permission.

| Method and canonical path | Auth | Purpose; request and validation | Expected success |
|---|---|---|---|
| POST /api/payment/create | A | invoice ObjectId, amount >= 0.01; optional 3-char currency, method, status | 201 payment |
| GET /api/payment/all | A | list payments | 200 payments |
| GET /api/payment/:id | A | fetch owned payment | 200 payment |
| PUT /api/payment/:id/status | A | status pending/completed/failed/cancelled | 200 payment |
| POST /api/payment/:id/process | A | paymentMethodId, optional card/bank_account type; contacts Stripe | 200 payment and provider result |
| GET /api/payment/statistics/overview | A | payment statistics | 200 statistics |
| GET /api/payment/status/:status | A | list by status | 200 payments |
| GET /api/reports/invoice-aging | A + invoice:read | date filters | 200 buckets |
| GET /api/reports/revenue | A + payment:read | date filters | 200 revenueByCurrency |
| GET /api/reports/payments | A + payment:read | date filters | 200 statuses |
| GET /api/reports/top-customers | A + customer:read | date filters, limit and skip | 200 customers |
| GET /api/reports/monthly-trends | A + payment:read | date filters | 200 trends |
| GET /api/reports/outstanding-balances | A + invoice:read | date filters | 200 outstandingByCurrency |
| POST /api/webhooks/stripe | S | raw JSON body, Stripe-Signature header and configured webhook secret | 200 webhook processed/duplicate |

Exact field-level and business constraints live in `src/validations/`,
`src/services/`, and models. This inventory does not imply those constraints
were all exercised.

## Phase 2 – Internal Integration Testing Results

The inventory remains 51 canonical operations. Phase 2 checked health on the
existing server and exercised all 47 remaining in-scope internal operations
against a separate disposable MongoDB and an ephemeral loopback HTTP server.
The inventory's `/api/invoice/send`, `/api/payment/:id/process`, and
`/api/webhooks/stripe` are **OUT OF SCOPE** because they invoke external
services. Verification and password-reset actions used a fake mail transport
in the final run. See the Phase 2 section of
[QA_API_TEST_REPORT.md](QA_API_TEST_REPORT.md) for individual endpoint
classifications, actual codes, defects, limitations and the recovery-test
transport safety incident.

Observed changes to the earlier understanding: registration returned 200 on
the database-backed test, not the documented 201; a partial payment marked
completed caused a 20.90 invoice to be marked paid while `amount_paid` stayed
zero. An index conflict was observed during initial fresh-database setup; the
functional fixture had to disable automatic indexing and create required unique
indexes explicitly. None of these findings was fixed in application code.

## Phase 3 – Regression update

Registration now returns **201** for valid requests; invalid and duplicate
registrations returned **400** and **409** in isolated MongoDB testing.
Canonical and legacy route aliases share the general rate-limit counter and
both returned **429** when exhausted. Fresh index creation and uniqueness now
pass; pre-existing indexes may require migration as described in the Phase 3
report. Payment completion still returns **200** while incorrectly marking a
partially paid invoice paid and leaving `amount_paid` at zero. Other Phase 2
endpoint observations have not all been revalidated after the changes.
The later replica-set regression also found that overpayment completion
returns **200** rather than the approved **409**, and repeat completion
returns **409** instead of the expected idempotent **200**.

## Phase 4 – Payment contract update

The Phase 3 payment observations above are historical. Isolated tests now
observe payment creation **201**, missing idempotency key **400**, key reuse
with changed payload **409**, partial/full completion **200**, overpayment
**409**, and reversal **200**. Creation requires an `Idempotency-Key`; the
same key must be reused for retries. A transaction-capable MongoDB deployment
is required. `POST /api/payment/:id/process` is currently fail-closed at
**503**; refund callbacks return **503** for manual reconciliation. These
are intentional compatibility changes, not release approval. Reporting and
legacy-migration limitations are detailed in the Phase 4 test report.

## Phase 5 - corrections and compatibility

The payment API still returns 201 for creation/replay, 400 for a missing key,
409 for key payload conflict or overpayment, 200 for status changes, and 503
for an otherwise valid provider-process request. Creation requires an
`Idempotency-Key`; status changes have no separate transition key/version.
Multiple payment rows exist per invoice, and the invoice list's singular
payment is not an aggregate. Reports use per-currency arrays; mixed-currency
payment statistics have null `totalAmount`.

The earlier refund statement is too broad: `charge.refunded` returns 503 in
the test, but synthetic `refund.created` returned **200** and was marked
processed without accounting. The audit also reproduced a stale failure-event
race, unsafe legacy amount inference, hidden archived-invoice debt after
reversal, and large-amount report rounding. See
[QA_PAYMENT_PHASE5_AUDIT.md](QA_PAYMENT_PHASE5_AUDIT.md). Mobile client source
and deployed contract compatibility remain unverified.

## Phase 6 - payment contract supersedes Phase 5

`POST /api/payment/create` requires the existing 8-128 character
`Idempotency-Key` and a decimal-string `amount`: numeric amounts return 400.
An identical create retry returns 201, a conflicting key or overpayment returns
409, and new payment amounts are returned as decimal strings.
`PUT /api/payment/:id/status` now requires `{status, expectedVersion}`.
An immediate identical retry returns 200; an obsolete version returns 409
`STALE_PAYMENT_STATUS_VERSION`. A completion after a reversal requires an
explicit operation using the current version. Transactions require a replica
set or sharded cluster.

`POST /api/webhooks/stripe` keeps success/failure event decisions and marker
writes transactional. Unsupported `charge.refunded`, `charge.refund.*` and
`refund.*` events return 503 without a processed marker, including retries.
Payment processing remains disabled at 503. Reports and payment writes can
return 409 `ACCOUNTING_RECONCILIATION_REQUIRED` for ambiguous historical
data; outstanding and aging include flagged archived reversals. These
isolated test results do not establish mobile compatibility or release
readiness. See [QA_PAYMENT_PHASE6_REPORT.md](QA_PAYMENT_PHASE6_REPORT.md).
