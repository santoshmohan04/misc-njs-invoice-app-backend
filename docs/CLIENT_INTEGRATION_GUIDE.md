# Mobile Client Integration Guide

## Purpose and status

This guide records the client compatibility work reported by the user and the client changes that remain dependent on future backend contracts. The client repository is outside this workspace, so the reported implementation has not been independently verified here.

Steps 1-6 of the [Backend Change Plan](./BACKEND_CHANGE_PLAN.md) are implemented in source, including server accounting, idempotency, and delivery tracking. The number and reliability index migrations and deployment remain pending. The client implementation summary below was supplied by the user and has not been independently verified against the client repository.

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

- Refresh-token rotation, reuse detection, password reset, email verification, or stable typed refresh DTOs.
- Paginated/searchable/filterable invoice list APIs.
- Stable machine-readable error codes, a standardized request ID contract, or versioned API deprecation behavior.

The client may keep its existing local draft recovery and compatibility handling, but it must not present these deferred server guarantees as available until the backend contract and deployment confirm them.

## Client changes required for the new invoice routes

After the item price conversion and both invoice index migrations are applied and the server release is confirmed:

- Create invoices with `POST /api/invoice/create`; treat `data.invoice._id` and `data.invoice.number` as server-issued values.
- Update an invoice with `PUT /api/invoice/{invoiceId}` using the server-issued invoice `_id`, not the client-local draft ID or invoice number.
- Do not send a number-only update to `POST /api/invoice/edit`. That deprecated route now returns `409` when a number is supplied without `invoiceId`, to prevent accidentally creating duplicate invoices.
- Send only customer, dates, item IDs, quantities, and optional fixed-amount discount. Catalog item price and `taxRateBps` are authoritative; submitted totals are ignored. Monetary response values are decimal strings with `currency` and `currencyPrecision`.
- Item `price` should be sent as a decimal string where possible and is stored as Decimal128; `taxRateBps` is an integer in basis points (0–10000). The server allocates the fixed invoice discount proportionally to lines, then rounds each line's tax half-up to currency precision. Confirm this policy against product/accounting requirements before enabling the flow.
- Create and send must include a unique `Idempotency-Key` (8–128 allowed ASCII token characters). Reuse that key only for retries of an identical request; a changed payload needs a new key. A completed key replays the prior response. An active key returns 409. The generic key record expires after 24 hours; do not intentionally recycle keys.
- Send responses contain a delivery DTO. Query `GET /api/invoice/{invoiceId}/delivery` after timeout or uncertain response. `sent` means provider accepted the recipient. Definite failed sends may be intentionally retried with a new key. `outcome_unknown` requires backend operator reconciliation; do not create a second send attempt.
- The first send freezes the issued snapshot and generated PDF uses it. Issued invoices are not editable.
- Customer and item references must belong to the authenticated merchant. The customer cannot be changed through the update route in this release.

## Changes to make when the backend contract is ready

### 1. Authentication and sessions

- Keep credentials in platform secure storage.
- When refresh rotation is deployed, serialize refresh requests so concurrent `401` responses cannot race to rotate the same token. Persist the new refresh token before retrying queued requests.
- Clear local credentials and return to sign-in on confirmed invalid, expired, or reused refresh credentials. Continue preserving the session on transient network failures.
- Keep sending the current refresh token on logout; clear local credentials whether or not the network request succeeds.
- Add password reset and email verification UI only after the backend publishes the routes and DTOs.

### 2. Invoice create/edit

- Use the new create and ID-based update routes once the backend release is confirmed. During migration, keep any local draft ID separate from server invoice `_id`.
- Stop treating a local number as canonical and display the number returned by the backend.
- Use returned decimal strings and currency precision for display; avoid converting money to binary floating-point before formatting.
- Continue using the local draft ID for local recovery; separately store server invoice `_id` and an idempotency key for each logical create/send operation.
- Use the immutable `issuedSnapshot` for issued invoice preview/export. Avoid local catalog/customer values for issued records.

### 3. Invoice lists and delivery

- Keep current list behavior compatible with the deployed API. Move to bounded page/cursor requests only after the backend publishes pagination metadata and filter/sort parameters.
- Keep delivery state separate from payment state. Show `sent` only when the backend reports provider acceptance.
- On send timeout, retry with the same key for the identical request or query delivery history. Do not resend with a new key while an attempt is active or outcome is unknown.

### 4. Money, dates, errors, and reporting

- Adopt the backend's decimal-string representation and `currencyPrecision`. Date basis/timezone for analytics remain undefined.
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
- [ ] Integrate refresh-token rotation and reuse handling when deployed.
- [ ] Switch invoice lists to backend pagination/search/filter/sort.
- [ ] Display backend delivery states separately from payment state after deployment confirmation.
- [ ] Adopt stable backend error codes and request ID behavior.

## Contract decisions still required

Backend and client owners need to agree on:

- Client adoption of the implemented response shape, decimal representation, currency precision, fixed discount/tax rules, and rounding.
- Client adoption of the implemented idempotency header, 24-hour generic retention, duplicate-body conflict, and in-progress response.
- Refresh response DTO, token rotation/reuse response, and logout semantics.
- Pagination format, metadata, search/filter fields, and allowed sort keys.
- Client adoption of delivery states, retry behavior, and `GET /api/invoice/:invoiceId/delivery`; operator reconciliation for `outcome_unknown` is not yet exposed as an API.
- Request ID header, error envelope, API version, and deprecation window.

For invoice numbering, accounting, idempotency, and delivery, the implementation uses the authenticated user's `_id` as tenant. These source changes still require both index migrations and backend deployment before client rollout.

Use the final backend OpenAPI/Swagger contract as the source of truth; this guide intentionally does not invent those API details.
