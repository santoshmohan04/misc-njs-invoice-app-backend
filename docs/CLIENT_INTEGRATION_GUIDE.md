# Mobile Client Integration Guide

## Purpose and status

This guide records the client compatibility work reported by the user and the client changes that remain dependent on future backend contracts. The client repository is outside this workspace, so the reported implementation has not been independently verified here.

Steps 1-3 of the [Backend Change Plan](./BACKEND_CHANGE_PLAN.md) are now implemented in this repository's source: invoice ownership checks, server-assigned tenant-scoped numbers, and ID-based updates. The database index migration and deployment are still pending, so do not assume the deployed backend exposes this behavior until the backend owner confirms rollout. Server-authoritative totals/snapshots, idempotency, refresh-token rotation, invoice pagination, and delivery states remain unimplemented.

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

- Idempotent invoice creation or send retries.
- Server-calculated line totals, discounts, tax, rounding, currency precision, or immutable issued snapshots.
- Refresh-token rotation, reuse detection, or a rotated refresh token in the refresh response.
- Paginated/searchable/filterable invoice list APIs.
- Invoice delivery states, provider acceptance status, or retry-safe send errors.
- Stable machine-readable error codes, a standardized request ID contract, or versioned API deprecation behavior.

The client may keep its existing local draft recovery and compatibility handling, but it must not present these deferred server guarantees as available until the backend contract and deployment confirm them.

## Client changes required for the new invoice routes

After the backend index migration is applied and the server release is confirmed:

- Create invoices with `POST /api/invoice/create`; treat `data.invoice._id` and `data.invoice.number` as server-issued values.
- Update an invoice with `PUT /api/invoice/{invoiceId}` using the server-issued invoice `_id`, not the client-local draft ID or invoice number.
- Do not send a number-only update to `POST /api/invoice/edit`. That deprecated route now returns `409` when a number is supplied without `invoiceId`, to prevent accidentally creating duplicate invoices.
- Existing line subtotal, subtotal, discount, and total request fields are still accepted for compatibility and are not yet recalculated by the server.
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
- Once server-side accounting is released, submit only the agreed editable inputs and display server-calculated totals, taxes, discounts, currency precision, and rounding results.
- Continue using the local draft ID for draft recovery. When backend idempotency is deployed, persist an idempotency key per logical operation and reuse it only for retries of the identical request.
- Use the immutable server snapshot for issued invoice preview/export once that response is available.

### 3. Invoice lists and delivery

- Keep current list behavior compatible with the deployed API. Move to bounded page/cursor requests only after the backend publishes pagination metadata and filter/sort parameters.
- Keep delivery state separate from payment state when delivery status becomes available. Show `sent` only when the backend reports provider acceptance.
- On send timeout, query or retry with the same idempotency key once the backend supports idempotent send operations.

### 4. Money, dates, errors, and reporting

- Adopt the backend's published decimal representation, currency precision, date basis, and timezone when those semantics are defined.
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

- [ ] Adopt server-assigned invoice numbers and server-calculated accounting values.
- [ ] Use server snapshots for issued invoice display/export.
- [ ] Add idempotency keys for create/send when backend support is deployed.
- [ ] Integrate refresh-token rotation and reuse handling when deployed.
- [ ] Switch invoice lists to backend pagination/search/filter/sort.
- [ ] Display backend delivery states separately from payment state.
- [ ] Adopt stable backend error codes and request ID behavior.

## Contract decisions still required

Backend and client owners need to agree on:

- Server-calculated response shape, decimal representation, currency precision, discount/tax rules, and rounding.
- Idempotency header, retention period, duplicate-body behavior, and in-progress response.
- Refresh response DTO, token rotation/reuse response, and logout semantics.
- Pagination format, metadata, search/filter fields, and allowed sort keys.
- Delivery states, retryable error codes, and status lookup behavior.
- Request ID header, error envelope, API version, and deprecation window.

For invoice numbering and ownership, this implementation uses the authenticated user's `_id` as tenant, `POST /api/invoice/create` for create, and `PUT /api/invoice/:invoiceId` for updates. These source changes still require the index migration and backend deployment before client rollout.

Use the final backend OpenAPI/Swagger contract as the source of truth; this guide intentionally does not invent those API details.
