# Mobile Client Integration Guide

## Purpose and status

This guide records client work reported by the user and integration work that remains. The client repository is outside this workspace, so the reported implementation has not been independently verified here.

Backend source paths for steps 2-11 of the [Backend Change Plan](./BACKEND_CHANGE_PLAN.md) are present; proposed contract decisions in step 1 still need owner agreement. Item price, auth token, invoice number, and reliability migrations plus deployment remain pending. The client implementation summary below was supplied by the user and has not been independently verified against the client repository.

## Client work reported as implemented

These items are recorded from the client implementation summary supplied by the user. They describe reported client work, not changes verified in this backend checkout:

- SecureStore persistence and legacy-session migration are retained.
- Refresh parsing accepts snake_case and camelCase token fields. It avoids a duplicate refresh when another request has already updated the access token and preserves the session on network failures.
- Logout sends the refresh token and clears local credentials even if the logout request fails.
- API response parsing supports both `data` and `responseBody` envelopes.
- Invoice creation uses `POST /invoice/create`; edits use `PUT /invoice/:invoiceId`. Requests contain customer, dates, item IDs, quantities, and discount; prices and totals are left to the server.
- Line descriptions are read-only catalogue snapshots; create/update requests do not accept per-line descriptions. New lines capture the current item description, saved draft lines retain their captured description, and issued snapshots remain frozen.
- Create requests persist an idempotency key and reuse it when retrying an identical payload. The form displays the server-assigned invoice number after saving.
- Invoice lists request bounded pagination. The client also reports API support for invoice detail, delivery history, and void/archive status actions.
- Invoice types use decimal-string amounts and the backend lifecycle statuses. The form prevents editing issued invoices.
- SecureStore persistence and legacy-session migration are retained. Refresh parsing accepts snake_case and camelCase token fields, avoids a redundant refresh if another request updated the access token, and preserves the session on network failures.
- Logout sends the refresh token and clears local credentials even if the request fails. API envelope parsing accepts both `data` and `responseBody`.
- Password values are preserved exactly. Email and name remain trimmed; backend normalization rules have not been confirmed.

## Deferred until backend support is deployed

The client/backend integration is still incomplete or deployment-dependent:

- Refresh-token rotation/reuse handling and reset/verification routes until the auth-token migration and release are confirmed.
- The client has reported pagination and lifecycle API integration, but requests cannot rely on the new behavior until the invoice migrations and backend release are confirmed.
- Issued snapshot preview/export and delivery-state UI remain pending until the final deployed response details are confirmed.
- Stable error codes, `X-Correlation-ID`, `X-API-Version`, and deprecation headers until the release is confirmed.
- Client send idempotency and retry behavior have not been reported as implemented; the backend still requires an idempotency key for send.

The backend contracts described here are implemented in source only. The client must not assume they are deployed until the backend owner confirms the required migrations and release.

## Invoice contract cross-check for the reported client changes

The client changes reported above align with these backend source routes and rules. They can be enabled against production only after item-price, invoice-number, and reliability migrations are applied and the server release is confirmed (run auth-token cleanup after the new server code is live):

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

## Remaining client work when the backend release is ready

### 1. Authentication and sessions

- Keep credentials in platform secure storage.
- Serialize refresh requests so concurrent `401` responses cannot race to rotate the same token. Persist the new access/refresh pair before retrying queued requests.
- Clear local credentials and return to sign-in on confirmed invalid, expired, or reused refresh credentials. Continue preserving the session on transient network failures.
- Keep sending the current refresh token on logout; clear local credentials whether or not the network request succeeds.
- Add password reset and email verification UI using the deployed routes; verification is informative and does not gate login in this release.
- For forgot password, submit the email to `POST /api/user/password-reset/request` and always show a generic instructions message. Handle the configured HTTPS universal link `/password-reset?token=...`, capture and remove the token from the URL without logging it, and submit `{ token, password, confirmPassword }` to `POST /api/user/password-reset/confirm`. Validate 8 characters minimum and 72 UTF-8 bytes maximum; show invalid/expired-link and rate-limit errors. On success, clear stored credentials and return to sign-in. The backend validates the token during confirmation; there is no separate verification call. The client repository is not part of this checkout.
- After deployment, add a change-password screen that sends the signed-in account's email, current password, new password, and confirmation to `PATCH /api/user/change-password`. The new password must be 8 characters or longer and at most 72 UTF-8 bytes. On success, clear stored credentials and return to sign-in; all sessions are invalidated. For forgotten passwords, use the email reset flow instead.

### 2. Invoice create/edit and export

- The create/update routes, server-assigned number display, decimal-string types, create-key persistence, and issued-invoice form lock are reported as implemented. Verify them against the deployed release.
- Continue keeping local draft IDs distinct from server invoice `_id` values.
- Wire issued invoice preview/export to the immutable `issuedSnapshot`; this client work remains pending.

### 3. Invoice lists and delivery

- Bounded pagination, invoice detail, delivery history, and void/archive API support are reported as implemented. Confirm paging/filter DTOs against the deployed contract.
- Delivery-state UI remains pending. Keep delivery state separate from payment state and show `sent` only when the backend reports provider acceptance.
- Send requires an idempotency key. Add send-key persistence and retry behavior before enabling sends against the new contract; on timeout, retry the same key for the identical request or query delivery history. Do not resend with a new key while an attempt is active or outcome is unknown.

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
- [x] Invoice create/update use server routes; requests send inputs rather than authoritative prices/totals; create retry reuses a persisted key.
- [x] Server invoice number is displayed after create; invoice types use decimal-string amounts and lifecycle statuses; issued invoice form editing is blocked.
- [x] Invoice pagination and API support for detail, delivery history, and void/archive status changes are reported as implemented.
- [x] Password input is preserved exactly; email/name trimming remains.

These checks record the supplied implementation report and are not independently verified against the client source in this repository.

### Reported as pending or deployment-gated

- [ ] Confirm all new invoice calls against the deployed backend and completed migrations.
- [ ] Use server snapshots for issued invoice display/export after deployment confirmation.
- [ ] Add persisted idempotency keys and safe retry handling for invoice send.
- [ ] Integrate refresh-token rotation and reuse handling after deployment confirmation.
- [ ] Complete delivery-state UI separately from payment state after deployment confirmation.
- [ ] Adopt stable backend error codes, `X-Correlation-ID`, and `X-API-Version` after deployment confirmation.
- [ ] Add reset/verification UI and confirm per-currency reporting semantics after deployment confirmation.

## Contract decisions still required

Backend and client owners need to agree on:

- Client adoption of the implemented response shape, decimal representation, currency precision, fixed discount/tax rules, and rounding.
- Client send-key persistence/retry behavior and adoption of the 24-hour generic retention, duplicate-body conflict, and in-progress response.
- Refresh response DTO, token rotation/reuse response, and logout semantics.
- Pagination format, metadata, search/filter fields, and allowed sort keys.
- Client adoption of delivery states, retry behavior, and `GET /api/invoice/:invoiceId/delivery`; operator reconciliation for `outcome_unknown` is not yet exposed as an API.
- Request ID header, error envelope, API version, and deprecation window.

For invoice numbering, accounting, idempotency, delivery, lifecycle, list APIs, and refresh rotation, the implementation uses the authenticated user's `_id` as tenant. These source changes require the listed migrations and deployment before client rollout.

Use the final backend OpenAPI/Swagger contract as the source of truth; this guide intentionally does not invent those API details.
