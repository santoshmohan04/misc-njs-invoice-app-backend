# Mobile Client Integration Guide

## Purpose and status

This guide records the client compatibility work reported by the user and the client changes that remain dependent on future backend contracts. The client repository is outside this workspace, so the reported implementation has not been independently verified here.

Steps 1-11 of the [Backend Change Plan](./BACKEND_CHANGE_PLAN.md) now have source implementations. Item price, auth token, invoice number, and reliability migrations plus deployment remain pending. The client implementation summary below was supplied by the user and has not been independently verified against the client repository.

## Client work reported as implemented

These items are recorded from the client implementation summary supplied by the user:

- SecureStore persistence and legacy-session migration are retained.
- Refresh parsing accepts snake_case and camelCase token fields. It avoids a duplicate refresh when another request has already updated the access token and preserves the session on network failures.
- Logout sends the refresh token and clears local credentials even if the logout request fails.
- API response parsing supports both `data` and `responseBody` envelopes.
- Invoice requests keep the legacy fields currently expected by the backend. The unsupported `Idempotency-Key` header was removed. Drafts retain a local ID, but retries are not guaranteed idempotent by the current backend.
- The local draft ID remains client-local. The new backend update contract needs the persisted invoice `_id` returned by create; a draft ID is not an invoice ID.
- Password values are preserved exactly. Email and name remain trimmed; backend normalization rules have not been confirmed.

## Deferred until backend support is deployed

The client should not assume these behaviors from the current API:

- Refresh-token rotation/reuse handling and reset/verification routes until the auth token migration and release are confirmed.
- Paginated/searchable/filterable invoice lists and lifecycle actions until the invoice release is confirmed.
- Stable error codes, `X-Correlation-ID`, `X-API-Version`, and deprecation headers until the release is confirmed.

The client may keep its existing local draft recovery and compatibility handling, but must not assume the newer source contracts are deployed until the backend owner confirms the migrations and release.

## Client changes required for the new invoice routes

After item-price, invoice-number, and reliability migrations are applied and the server release is confirmed (run auth-token cleanup after the new server code is live):

- Create invoices with `POST /api/invoice/create`; treat `data.invoice._id` and `data.invoice.number` as server-issued values.
- Update an invoice with `PUT /api/invoice/{invoiceId}` using the server-issued invoice `_id`, not the client-local draft ID or invoice number.
- Do not send a number-only update to `POST /api/invoice/edit`. That deprecated route now returns `409` when a number is supplied without `invoiceId`, to prevent accidentally creating duplicate invoices.
- Send only customer, dates, item IDs, quantities, and optional fixed-amount discount. Catalog item price and `taxRateBps` are authoritative; submitted totals are ignored. Monetary response values are decimal strings with `currency` and `currencyPrecision`.
- Item `price` should be sent as a decimal string where possible and is stored as Decimal128; `taxRateBps` is an integer in basis points (0–10000). The server allocates the fixed invoice discount proportionally to lines, then rounds each line's tax half-up to currency precision. Confirm this policy against product/accounting requirements before enabling the flow.
- Create and send must include a unique `Idempotency-Key` (8–128 allowed ASCII token characters). Reuse that key only for retries of an identical request; a changed payload needs a new key. A completed key replays the prior response. An active key returns 409. The generic key record expires after 24 hours; do not intentionally recycle keys.
- Send responses contain a delivery DTO. Query `GET /api/invoice/{invoiceId}/delivery` after timeout or uncertain response. `sent` means provider accepted the recipient. Definite failed sends may be intentionally retried with a new key. `outcome_unknown` requires backend operator reconciliation; do not create a second send attempt.
- The first send freezes the issued snapshot and generated PDF uses it. Issued invoices are not editable.
- `GET /api/invoice/all` accepts bounded pagination (`limit`, `skip`), `search`, `status`, issue-date range, `sortBy`, and `sortOrder`. The response includes compact relations and pagination metadata. `GET /api/invoice/{invoiceId}` returns invoice detail.
- `DELETE /api/invoice/{invoiceId}` archives. `PATCH /api/invoice/{invoiceId}/status` supports `void` or `archived` and an optional reason. Do not offer hard delete or edit issued/paid accounting fields.
- Refresh rotates both tokens. Persist `data.accessToken` and `data.refreshToken` together before retrying requests; reuse of a consumed refresh token revokes its family and requires sign-in. Password reset and email verification endpoints are available after deployment; email verification does not currently block login.
- Responses include `X-API-Version: 1`; errors include top-level `code`; `X-Correlation-ID` is echoed for diagnostics. Reports use UTC date semantics and return values grouped by currency.
- Customer and item references must belong to the authenticated merchant. The customer cannot be changed through the update route in this release.

## Changes to make when the backend contract is ready

### 1. Authentication and sessions

- Keep credentials in platform secure storage.
- Serialize refresh requests so concurrent `401` responses cannot race to rotate the same token. Persist the new access/refresh pair before retrying queued requests.
- Clear local credentials and return to sign-in on confirmed invalid, expired, or reused refresh credentials. Continue preserving the session on transient network failures.
- Keep sending the current refresh token on logout; clear local credentials whether or not the network request succeeds.
- Add password reset and email verification UI using the deployed routes; verification is informative and does not gate login in this release.

### 2. Invoice create/edit

- Use the new create and ID-based update routes once the backend release is confirmed. During migration, keep any local draft ID separate from server invoice `_id`.
- Stop treating a local number as canonical and display the number returned by the backend.
- Use returned decimal strings and currency precision for display; avoid converting money to binary floating-point before formatting.
- Continue using the local draft ID for local recovery; separately store server invoice `_id` and an idempotency key for each logical create/send operation.
- Use the immutable `issuedSnapshot` for issued invoice preview/export. Avoid local catalog/customer values for issued records.

### 3. Invoice lists and delivery

- Switch to bounded page requests using the published pagination metadata and filter/sort parameters; render compact relation summaries.
- Keep delivery state separate from payment state. Show `sent` only when the backend reports provider acceptance.
- On send timeout, retry with the same key for the identical request or query delivery history. Do not resend with a new key while an attempt is active or outcome is unknown.

### 4. Money, dates, errors, and reporting

- Adopt the backend's decimal-string representation and `currencyPrecision`. Reports use UTC ranges capped at 366 days (default latest 366 days) and return per-currency groups; do not combine currencies client-side.
- Do not sum different currencies unless the API provides a documented conversion basis.
- Branch on stable error codes and follow `Retry-After` only when those fields are part of the published response contract.
- Include request IDs in diagnostics when the backend publishes a stable header. Do not include tokens, customer data, or invoice payloads in telemetry.

## Rollout sequence after backend release

1. Review the backend OpenAPI/Swagger contract and confirm request/response DTOs, token behavior, idempotency semantics, pagination, errors, date handling, and currency rules.
2. Add or update typed client DTOs and compatibility mapping for the agreed migration window.
3. Release session changes only after the backend refresh-rotation behavior is deployed.
4. Release invoice numbering, accounting, snapshots, and idempotency changes only after the corresponding backend endpoints are deployed.
5. Adopt paginated lists and delivery states when supported by the deployed API.
6. Verify against staging and roll out progressively; remove legacy mappings after the backend deprecation window ends.

## Acceptance checklist

### Reported client implementation

- [x] SecureStore persistence and legacy-session migration retained.
- [x] Refresh supports snake_case/camelCase token fields, avoids redundant refreshes, and preserves sessions on network failures.
- [x] Logout sends the refresh token and clears local credentials even if the request fails.
- [x] API envelope handling accepts `data` and `responseBody`.
- [x] Invoice requests retain legacy backend fields; unsupported idempotency header removed; drafts keep a local ID.
- [x] Password input is preserved exactly; email/name trimming remains.

These checks record the supplied implementation report and are not independently verified against the client source in this repository.

### Deferred integration work

- [ ] Adopt server-assigned invoice numbers and server-calculated accounting values after migration/deployment confirmation.
- [ ] Use server snapshots for issued invoice display/export after deployment confirmation.
- [ ] Add idempotency keys for create/send after deployment confirmation.
- [ ] Integrate refresh-token rotation and reuse handling after deployment confirmation.
- [ ] Switch invoice lists to backend pagination/search/filter/sort after deployment confirmation.
- [ ] Display backend delivery states separately from payment state after deployment confirmation.
- [ ] Adopt stable backend error codes, `X-Correlation-ID`, and `X-API-Version` after deployment confirmation.
- [ ] Adopt invoice detail, archive/void lifecycle, reset/verification UI, and per-currency reporting semantics after deployment confirmation.

## Contract decisions still required

Backend and client owners need to agree on:

- Client adoption of the implemented response shape, decimal representation, currency precision, fixed discount/tax rules, and rounding.
- Client adoption of the implemented idempotency header, 24-hour generic retention, duplicate-body conflict, and in-progress response.
- Refresh response DTO, token rotation/reuse response, and logout semantics.
- Pagination format, metadata, search/filter fields, and allowed sort keys.
- Client adoption of delivery states, retry behavior, and `GET /api/invoice/:invoiceId/delivery`; operator reconciliation for `outcome_unknown` is not yet exposed as an API.
- Request ID header, error envelope, API version, and deprecation window.

For invoice numbering, accounting, idempotency, delivery, lifecycle, list APIs, and refresh rotation, the implementation uses the authenticated user's `_id` as tenant. These source changes require the listed migrations and deployment before client rollout.

Use the final backend OpenAPI/Swagger contract as the source of truth; this guide intentionally does not invent those API details.
