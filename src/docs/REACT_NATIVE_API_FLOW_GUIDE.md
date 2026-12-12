# React Native API and user-flow guide

This guide describes the backend contract on the current development branch so
the React Native team can compare the app's screens, requests, and error
handling with the API. It is an integration checklist, not evidence that the
mobile app has already been tested. For field-level validation and detailed
semantics, use [`API.md`](API.md) and the linked QA reports.

## Scope and environment

- API version: v1. Use the `/api/...` paths below. Legacy paths without `/api`
  exist for compatibility but should not be used for new app work.
- Base URL: configure per environment; local backend documentation currently
  uses `http://localhost:3333`. A physical device or emulator may need a host
  address reachable from that device instead of `localhost`.
- Authenticated requests use `Authorization: Bearer <accessToken>`.
- The app should parse HTTP status and the response `success` field; do not
  treat every 2xx response as proof that an external action completed.
- The development database used for payment flows must support MongoDB
  transactions (replica set or sharded cluster). A standalone MongoDB returns
  `503 TRANSACTIONS_REQUIRED` for payment writes.

## Shared response and error handling

Most API responses use this envelope:

```json
{
  "success": true,
  "message": "Request completed",
  "data": {},
  "statusCode": 200,
  "meta": {}
}
```

Errors normally include `success: false`, `message`, `code`, and `statusCode`;
validation details may be in `errors`, and correlation information may be in
`meta.correlationId`. Health and Stripe webhook responses have their own
shapes. The server returns `X-API-Version: 1`; use `X-Correlation-ID` when
provided for support/debugging.

Handle these responses explicitly:

| HTTP / code | App behavior |
|---|---|
| 400 validation error | Keep the user on the form and show field/request feedback. |
| 401 unauthorized/expired access token | Attempt one refresh when a refresh token is available; otherwise clear credentials and return to sign-in. |
| 403 permission denied | Explain that this account cannot access the requested operation. |
| 404 not found | Refresh the relevant screen state; do not assume a stale resource still exists. |
| 409 conflict | Refetch the affected record and require a user decision where described below; do not blindly repeat a changed write. |
| 429 `RATE_LIMITED` | Respect `Retry-After` and prevent rapid repeated submissions. |
| 503 | Show the operation is currently unavailable; preserve user-entered state and avoid suggesting it succeeded. |

Authenticated resource queries and writes are merchant-scoped by the backend.
The UI should still handle missing/deleted resources and permission failures.

## Recommended user flows

### 1. Registration and sign-in

1. Register with `POST /api/user/register` (public). Valid registration returns
   **201** on this branch. Duplicate email returns **409**; validation can
   return **400**.
2. Sign in with `POST /api/user/login` (public). Save the returned access and
   refresh tokens together only after a successful response.
3. Load the account profile with `GET /api/user/user` using the access token.
4. If an authenticated request returns 401, call `POST /api/user/refresh` with
   the refresh token and atomically replace both tokens from the response. A
   refresh token is rotated; reuse of an old token can revoke its token family.
   Do not run multiple refresh requests concurrently for the same session.
5. On sign-out, call `DELETE /api/user/logout` and clear local credentials.
   Use `DELETE /api/user/logout-all` when the user explicitly chooses to end all
   sessions.

Email verification is recorded but currently does not prevent sign-in. The
password reset and email-verification request endpoints have generic responses
and rate limits; do not reveal whether an account exists. Password reset links
are one-time tokens and should not be logged or retained in analytics.

### 2. Account profile

Use `GET /api/user/user` to load the signed-in profile and
`POST /api/user/edit` to update it. Profile edit currently requires phone,
address, and `base_currency`; company is optional. Password change is
`PATCH /api/user/change-password` and requires the account email, current
password, new password, and matching confirmation. A successful password
change revokes existing sessions, so the app should sign out and authenticate
again.

### 3. Customers and catalogue items

These are the usual invoice preparation steps:

1. List/search customers with `GET /api/customer/all` and create one with
   `POST /api/customer/create` when needed.
2. List/search catalogue items with `GET /api/item/all` or
   `GET /api/item/search?q=...`; create one with `POST /api/item/create` when
   needed.
3. Open an individual record with `GET /api/customer/:id` or
   `GET /api/item/:id`; update with `PUT /api/customer/:id` or
   `PUT /api/item/:id`.
4. Delete with `DELETE /api/customer/:id` or `DELETE /api/item/:id`. Deletion
   can be refused when business rules find the record in use; show the API
   message and retain the record in the UI.

List endpoints support bounded pagination and allowlisted sorting. Customer
and item responses contain their resource arrays plus pagination metadata.
Carry the returned page/limit information forward rather than assuming the
server returns the entire catalogue. Search input is a query parameter and
should be URL-encoded.

### 4. Invoice draft, issue, and archive

1. Select a customer and one or more catalogue items. Create with
   `POST /api/invoice/create`, an `Idempotency-Key` header, and customer,
   issue/due dates, item IDs/quantities, and optional discount. Use a new
   8–128 character key for each new logical create action. If the request
   times out, retry the identical request with the same key; do not reuse that
   key for edited contents.
2. Treat server-returned invoice number, totals, currency, precision, snapshots,
   and line identities as canonical. Monetary values are decimal strings.
   Keep a local draft's unsaved edits separate from server-saved values.
3. List invoices using `GET /api/invoice/all`; open detail using
   `GET /api/invoice/:invoiceId`. List results are paginated and may include a
   compact singular payment summary. That `payment` field is **not** the sum of
   all payments; use invoice-level `amount_paid` and `amount_due` for balances.
4. Update a draft using `PUT /api/invoice/:invoiceId`. Retain saved line IDs
   (`lineId`) when editing existing lines. The server recalculates totals and
   does not accept client totals as authoritative. Issued accounting fields are
   not editable.
5. Issue/send through `POST /api/invoice/send` with its own
   `Idempotency-Key` and a JSON body containing the required `payment` ObjectId.
   The backend resolves the invoice from that payment and uses the saved
   customer/invoice data for delivery. Check delivery status with
   `GET /api/invoice/:invoiceId/delivery`. Delivery can be `queued`, `sending`,
   `sent`, `failed`, or `outcome_unknown`; `sent` means the mail provider
   accepted the recipient, not that the recipient read it. A definite failure
   may be retried with a new key. An unknown outcome requires reconciliation;
   do not automatically send again.
6. Change lifecycle with `PATCH /api/invoice/:invoiceId/status` or archive via
   `DELETE /api/invoice/:invoiceId`. Delete archives; it does not hard-delete.
   Void/archive transitions and reasons are subject to backend business rules.

Invoice create and send can call external email delivery. For UI development,
use an approved fake/inert mail transport or test account and verify the
backend's returned delivery state; this guide does not imply real email was
tested.

### 5. Manual payment recording and balance display

1. Create a payment record using `POST /api/payment/create` with an
   `Idempotency-Key` and **decimal-string** `amount` (for example `"10.50"`),
   invoice ID, and supported optional fields. A JSON number is invalid under
   the current contract.
2. Read the payment with `GET /api/payment/:id` or list with
   `GET /api/payment/all`.
3. To record a status transition, read the current `statusVersion` and send
   `PUT /api/payment/:id/status` with `{ "status": "completed",
   "expectedVersion": <statusVersion> }`. Completion updates invoice
   accounting. Partial collection leaves the invoice issued until its full
   balance is collected.
4. An immediate identical retry may return 200 without double collection. A
   stale version returns **409 `STALE_PAYMENT_STATUS_VERSION`**. Refetch the
   payment and require a fresh user action before submitting a new transition.
   Overpayment returns **409 `PAYMENT_EXCEEDS_BALANCE`**. Ambiguous legacy
   records or inconsistent balances can return **409
   `ACCOUNTING_RECONCILIATION_REQUIRED`**.
5. Changing a completed payment to pending, failed, or cancelled reverses its
   accounting. If a reversal returns 409 or 503, refresh payment and invoice
   state; never display the client-side intended balance as persisted state.

Amounts are decimal strings in responses too. Do not convert them through
JavaScript floating-point numbers for display or arithmetic. Use a decimal or
minor-unit representation appropriate to the currency precision returned by
the API. No currency conversion occurs.

### 6. Reports and statistics

The app can load:

- `GET /api/customer/statistics/overview`
- `GET /api/invoice/statistics`
- `GET /api/payment/statistics/overview`
- `GET /api/reports/invoice-aging`
- `GET /api/reports/revenue`
- `GET /api/reports/payments`
- `GET /api/reports/top-customers`
- `GET /api/reports/monthly-trends`
- `GET /api/reports/outstanding-balances`

Reports require the corresponding read permission (`invoice:read`,
`payment:read`, or `customer:read`). Date filters are UTC ISO values and are
limited to a maximum 366-day interval. Results are separated by currency; do
not add values from different currencies. Payment statistics can have a null
`totalAmount` when multiple currencies are present. Reconciliation-required
history can make report endpoints return 409.

## Endpoint index

All paths below are canonical `/api` paths. Except registration, login,
refresh, password-reset request/confirm, email-verification confirm, token
verify, health, and the signed Stripe webhook, business endpoints require an
access token. Report permissions are listed above.

| Area | Method and path | Purpose |
|---|---|---|
| Health | `GET /health` | Server health; no auth. |
| Auth | `POST /api/user/register` | Create account. |
| Auth | `POST /api/user/login` | Authenticate and receive token pair. |
| Auth | `POST /api/user/refresh` | Rotate token pair. |
| Auth | `PATCH /api/user/change-password` | Change password; revokes sessions. |
| Auth | `POST /api/user/password-reset/request` | Request reset email. |
| Auth | `POST /api/user/password-reset/confirm` | Consume reset token and set password. |
| Auth | `POST /api/user/email-verification/request` | Request verification email. |
| Auth | `POST /api/user/email-verification/confirm` | Consume verification token. |
| Auth | `POST /api/user/edit` | Update account profile. |
| Auth | `DELETE /api/user/logout` | Revoke current session. |
| Auth | `DELETE /api/user/logout-all` | Revoke all sessions. |
| Auth | `GET /api/user/user` | Read current profile. |
| Auth | `POST /api/user/verify` | Verify token. |
| Customers | `POST /api/customer/create` | Create customer. |
| Customers | `GET /api/customer/all` | List/search customers. |
| Customers | `GET /api/customer/:id` | Read customer. |
| Customers | `PUT /api/customer/:id` | Update customer. |
| Customers | `DELETE /api/customer/:id` | Delete customer subject to usage rules. |
| Customers | `GET /api/customer/statistics/overview` | Customer statistics. |
| Items | `POST /api/item/create` | Create catalogue item. |
| Items | `GET /api/item/all` | List/search items. |
| Items | `GET /api/item/search?q=...` | Search items. |
| Items | `GET /api/item/:id` | Read item. |
| Items | `PUT /api/item/:id` | Update item. |
| Items | `DELETE /api/item/:id` | Delete item subject to usage rules. |
| Items | `GET /api/item/category/:category` | List items by category. |
| Invoices | `POST /api/invoice/create` | Create invoice; idempotency key required. |
| Invoices | `PUT /api/invoice/:invoiceId` | Update draft invoice. |
| Invoices | `POST /api/invoice/edit` | Deprecated compatibility route. |
| Invoices | `GET /api/invoice/all` | List/search/filter invoices. |
| Invoices | `GET /api/invoice/:invoiceId` | Read invoice detail. |
| Invoices | `GET /api/invoice/:invoiceId/delivery` | Read delivery history. |
| Invoices | `GET /api/invoice/statistics` | Invoice statistics. |
| Invoices | `PATCH /api/invoice/:invoiceId/status` | Change invoice lifecycle status. |
| Invoices | `DELETE /api/invoice/:invoiceId` | Archive invoice. |
| Invoices | `POST /api/invoice/send` | Send invoice; idempotency key; external email side effect. |
| Payments | `POST /api/payment/create` | Create payment record; decimal-string amount and idempotency key. |
| Payments | `GET /api/payment/all` | List payments. |
| Payments | `GET /api/payment/:id` | Read payment and status version. |
| Payments | `PUT /api/payment/:id/status` | Versioned status transition and settlement/reversal. |
| Payments | `POST /api/payment/:id/process` | Provider processing; currently returns 503 for valid request. |
| Payments | `GET /api/payment/statistics/overview` | Payment statistics. |
| Payments | `GET /api/payment/status/:status` | List payments by status. |
| Reports | `GET /api/reports/invoice-aging` | Invoice aging report. |
| Reports | `GET /api/reports/revenue` | Revenue by currency. |
| Reports | `GET /api/reports/payments` | Payment analytics by status/currency. |
| Reports | `GET /api/reports/top-customers` | Top customer report. |
| Reports | `GET /api/reports/monthly-trends` | Monthly payment trends. |
| Reports | `GET /api/reports/outstanding-balances` | Outstanding invoice balances. |
| Webhook | `POST /api/webhooks/stripe` | Provider-to-backend signed webhook; not called by the mobile app. |

## Mobile integration gap checklist

Use this list to compare the actual app to the backend behavior. Mark each
item **verified**, **gap**, or **not in app scope**, and capture the request,
response, and screen behavior for gaps.

- [ ] App uses the correct environment base URL and `/api` routes.
- [ ] Access and refresh tokens are persisted atomically; concurrent 401s do
  not trigger multiple refresh rotations.
- [ ] Expired/invalid refresh token clears the session and returns to sign-in.
- [ ] Form validation and duplicate registration (409) are shown correctly.
- [ ] Customer/item lists paginate and search; empty, deleted, and forbidden
  records have usable UI states.
- [ ] Invoice create uses a stable key per logical attempt, retries identical
  requests safely, and does not reuse that key after edits.
- [ ] Invoice totals, number, line identities, currency and precision come
  from the server; draft restoration does not overwrite saved financial data.
- [ ] Invoice detail/list balance uses aggregate invoice amounts, not the
  singular payment summary.
- [ ] Send/delivery states and unknown outcomes do not cause duplicate sends.
- [ ] Payment create sends decimal strings and one key per new payment.
- [ ] Payment status sends current `statusVersion`; stale conflict triggers a
  refetch and explicit user choice.
- [ ] Partial payment, exact final payment, overpayment, reversal, and
  reconciliation-required errors update the UI from refreshed server state.
- [ ] Provider process/refund actions are unavailable or clearly explain the
  backend's 503 response during this phase.
- [ ] Mixed-currency reports are displayed by currency and nullable totals are
  handled.
- [ ] Rate limits, offline/timeouts, and retry behavior do not duplicate
  non-idempotent user actions.

## Known verification limits

The backend QA reports describe isolated tests and do not prove compatibility
with the React Native source or actual screens. Payment/provider processing
and refund accounting are currently unavailable. Historical production data,
real external integrations, and production deployment are outside this guide's
development UI-testing scope. See `QA_API_TEST_REPORT.md`,
`QA_PAYMENT_PHASE6_REPORT.md`, and `QA_TEST_EXECUTION_LOG.md` for evidence and
remaining backend findings.
