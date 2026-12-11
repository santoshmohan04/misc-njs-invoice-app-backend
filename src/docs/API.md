# Invoice Management API Documentation

## Overview
This API provides comprehensive invoice management functionality including user authentication, customer management, item catalog, invoice creation, and payment processing.

## Architecture
The API follows a modern layered architecture:
- **Controllers**: Handle HTTP requests/responses
- **Services**: Contain business logic
- **Repositories**: Handle database operations
- **Models**: Define data schemas
- **Middlewares**: Handle authentication, validation, rate limiting

## Base URL
```
http://localhost:3333
```

## Authentication
The API uses JWT (JSON Web Tokens) for authentication. Include the token in the Authorization header:
```
Authorization: Bearer <your_jwt_token>
```
Or in custom headers for backward compatibility:
```
x-auth: <your_jwt_token>
```

Canonical `/api/...` endpoints and their legacy aliases share the same general
per-IP rate-limit counter. Route-specific authentication and recovery limits
continue to apply independently.

Stripe `charge.refunded` webhooks return 503 until refund accounting is
implemented. They are not recorded as processed; operators must reconcile them
manually, and the sender may retry.

## Response Format
All responses follow a consistent format:
```json
{
  "success": true|false,
  "message": "Response message",
  "data": { ... } | null,
  "statusCode": 200
}
```

## Error Handling
Errors are returned with appropriate HTTP status codes and detailed messages:
```json
{
  "success": false,
  "message": "Error description",
  "errors": ["Detailed error messages"],
  "statusCode": 400
}
```
All error responses also include a stable top-level `code` (specific code when available, otherwise `HTTP_<status>`). The `meta.correlationId` value is echoed in the `X-Correlation-ID` response header. Responses identify the contract with `X-API-Version: 1`.

## Health Check
```
GET /health
```
Returns server health status and basic information.

## API Endpoints

### Authentication
- `POST /user/register` - Register new user
- `POST /user/login` - User login
- `POST /user/refresh` - Refresh access token
- `PATCH /user/change-password` - Change the signed-in user's password
- `POST /user/password-reset/request` - Request password reset instructions (generic response)
- `POST /user/password-reset/confirm` - Set a new password with a one-time token
- `POST /user/email-verification/request` - Send email verification link
- `POST /user/email-verification/confirm` - Verify email with a one-time token
- `POST /user/edit` - Update user profile
- `DELETE /user/logout` - Logout single session
- `DELETE /user/logout-all` - Logout all sessions
- `GET /user/user` - Get user profile
- `POST /user/verify` - Verify token

`PATCH /api/user/change-password` requires an access token and JSON body
`{"email":"user@example.com","currentPassword":"...","newPassword":"...","confirmPassword":"..."}`.
The email must match the authenticated account. The new password must be at least
8 characters and no more than 72 UTF-8 bytes, must match the confirmation, and
must not match the current password. A successful response invalidates all access
and refresh sessions; clients should clear stored credentials and request sign-in.
This works for existing accounts with bcrypt passwords. For a forgotten password,
use the email-based reset endpoints instead; email alone cannot authorize a change.
If a server error occurs, the password may already have changed; sign in with the
new password before retrying. Deploy the session-version checks to every backend
instance before enabling the endpoint.

### Forgot password

1. Send `POST /api/user/password-reset/request` with `{"email":"user@example.com"}`.
   The `200` response is generic for existing and non-existing accounts and even
   for delivery failures; it does not confirm that an email was sent.
2. The email links to `FRONTEND_URL/password-reset?token=...`. The link expires
   after 30 minutes; requesting another link invalidates links already issued. A
   password change invalidates any remaining reset links. Configure
   `FRONTEND_URL` to a trusted HTTPS frontend/universal-link origin and configure
   `EMAIL_SERVICE`, `EMAIL_USER`, `EMAIL_PASS`, and `EMAIL_FROM` for delivery.
3. Send `POST /api/user/password-reset/confirm` with
   `{"token":"...","password":"...","confirmPassword":"..."}`. No access token
   or current password is needed. The password must have at least 8 characters and
   at most 72 UTF-8 bytes. `confirmPassword` is optional for existing clients but
   must match when supplied. Token validation and consumption happen in this
   request; there is no separate token-verification endpoint.
4. On success, clear local credentials and sign in with the new password. All
   existing access and refresh sessions are invalidated. An invalid, expired,
   already used, or superseded link returns `400`; request another link. Both
   recovery endpoints share an IP-based limit of five requests per hour and
   return `429` when exceeded.

Do not log, persist in analytics, or expose reset links or passwords. Remove the
token from the client URL after capturing it and avoid third-party content on the
reset screen. If a server error occurs after submitting a reset, the token may
already be consumed and the password may already have changed: try signing in
with the new password, or request another link.

### Customers
- `POST /customer/create` - Create customer
- `GET /customer/all` - Get all customers
- `GET /customer/:id` - Get customer by ID
- `PUT /customer/:id` - Update customer
- `DELETE /customer/:id` - Delete customer
- `GET /customer/statistics/overview` - Get customer statistics

### Items
- `POST /item/create` - Create item
- `GET /item/all` - Get all items
- `GET /item/:id` - Get item by ID
- `PUT /item/:id` - Update item
- `DELETE /item/:id` - Delete item
- `GET /item/search?q=searchTerm` - Search items
- `GET /item/category/:category` - Get items by category

### Invoices
- `POST /invoice/create` - Create invoice; server assigns the canonical tenant-scoped number (preferred)
- `PUT /invoice/:invoiceId` - Update an invoice by ID within the authenticated merchant account
- `POST /invoice/edit` - Deprecated migration route; include `invoiceId` to update. A submitted `number` without `invoiceId` is rejected with `409`; use `/invoice/create` for new invoices. Any submitted `number` is ignored.
- `GET /invoice/all` - Get all invoices
- `GET /invoice/:invoiceId` - Get a merchant-scoped invoice with snapshots and related records
- `PATCH /invoice/:invoiceId/status` - Void or archive an invoice with an optional reason
- `DELETE /invoice/:invoiceId` - Archive an invoice; invoice records are never hard-deleted through this API
- `POST /invoice/send` - Send invoice via email
- `GET /invoice/statistics` - Get invoice statistics

`GET /invoice/all` accepts `page` (1-based), `limit` (1–100, default 25), legacy `skip` (0–10000), `search` (invoice number or merchant-owned customer name/company/email), `status`, `startDate`, `endDate`, `sortBy` (`createdAt`, `issued`, `due`, `number`, `total`), and `sortOrder` (`asc` or `desc`). Page-based requests take precedence over `skip`; date filters use invoice `issued` date. The response includes compact customer, payment and latest delivery summaries plus `{ page, limit, skip, totalItems, totalPages, hasNextPage, hasPreviousPage }` metadata. Legacy `total` and `hasMore` fields remain during client migration.

Invoice offsets beyond 10,000 and page numbers beyond 10,000 are rejected, not clamped. `totalItems` and `totalPages` describe all matches, while `hasNextPage` and `hasMore` are false when the next offset (or, for page-based requests, page number) would exceed these limits, even if additional matches exist. Legacy skip-based requests can still reach offset 10,000 with a limit of 1. Offset pagination is suitable only for modest datasets: no dataset-size or latency evidence is available to establish a safe production threshold. Larger datasets require an additive cursor API and a client migration; legacy `skip` must remain supported during that migration.

`GET /customer/all` and `GET /item/all` accept `page` (1–10000), `limit` (1–100, default 50), legacy `skip` (0–1000000), `search`, `sortBy`, and `sortOrder`. Customer search matches name, email, phone, mobile, and company. Item search matches name and description. Both routes return their existing `customers` or `items` arrays with the shared pagination metadata; all filtering and counting are scoped to the authenticated merchant. Next-page flags respect the limit applicable to page- or skip-based requests, even when more records match. Legacy `sort` values remain accepted only from the resource-specific allowlist.

Customer and item lists use `{ merchant, name, _id }` indexes to support tenant filtering and stable name ordering. Case-insensitive substring searches intentionally do not add text indexes: ordinary MongoDB indexes do not accelerate those regex patterns, and the current searchable fields do not justify adding write/storage overhead.

All three searches escape regex metacharacters, but unanchored case-insensitive matches can scan a merchant's records. Invoice search additionally performs a customer lookup for candidate invoices and a faceted count/sort; large matches can be expensive. Invoice `{ merchant, createdAt, _id }` and `{ merchant, status, issued, _id }` indexes support their corresponding orders and filters; other invoice sorts and non-name customer/item sorts may require in-memory sorts. All list sorts use `_id` as a direction-matched tie-breaker, although concurrent writes can still shift offset pages. Non-search invoice and customer/item lists run separate count and page queries; these can observe concurrent writes at different times. Deep skips and exact counts grow more expensive as the dataset grows. Use representative MongoDB explain plans and production-like data before adding indexes or adopting a cursor/search solution.

### Invoice contract (current migration release)

- The tenant/account is the authenticated user's `_id` (`merchant`). `organizationId` is not currently used to scope invoice data.
- Invoice numbers use the format `INV-000001` and increase monotonically per merchant. The sequence does not reset each year. The server response is canonical; client-supplied numbers are ignored.
- Number allocation uses an atomic per-merchant counter and a unique `{ merchant, number }` index. Allocation and invoice insertion are separate writes, so a failed insert may leave a gap; a number is never reused. A unique-index collision is retried with a new sequence value.
- Create (`/invoice/create` and create-through-`/invoice/edit`) and send require an `Idempotency-Key` header containing 8–128 letters, digits, `.`, `_`, `:`, or `-`. Keys are scoped by tenant and operation. Matching completed requests replay the saved response; reuse with a different request conflicts; in-progress requests return 409. Generic idempotency records expire after 24 hours; do not intentionally recycle keys.
- Create and update both check that the referenced customer and every item belong to the authenticated merchant. Update is scoped by both invoice ID and merchant. The customer identity, invoice number, merchant, and payment relationship cannot be changed by the update endpoint.
- Create/update totals are calculated server-side. Submit customer, issue/due dates, item IDs, quantities, and optional fixed amount `discount`. New lines use catalogue price and tax rate. On draft updates, include the saved line's `lineId` (the item subdocument `_id`) to retain its saved price, description and tax rate; a stable `clientLineKey` identifies a new line across create recovery. Older requests without either identifier match existing lines by item and occurrence. Updates retain the draft currency; adding a new catalogue line is rejected if the current business currency differs. Changes to quantities or the invoice discount recalculate proportional line discounts and per-line tax. Submitted subtotal/total values are ignored. Monetary values are returned as decimal strings alongside `currency` and `currencyPrecision`.
- When a local draft is restored, its unsaved quantities, discount and new lines take precedence, while saved line identities and financial values come from the server. Missing or ambiguous saved lines block recovery rather than silently changing prices.
- Invoice lifecycle is `draft` → `issued` → `paid`, with permitted `void`/`archived` transitions described in `docs/BACKEND_CHANGE_PLAN.md`. Partial payments are not currently supported. Issued accounting fields cannot be edited; void/archive retain history. Payment completion marks an issued invoice paid; refunds do not erase paid history.
- Draft snapshots capture business, customer and item details. First send freezes `issuedSnapshot`; PDF exports use that snapshot and issued invoices cannot be edited. For older snapshots without business details, or invoices without snapshots, exports identify unavailable historical details rather than substituting current profile, customer or catalogue data. Legacy exports use saved amounts where available.
- Invoice detail and PDF retrieval allow deleted customer or item references only when the invoice has a complete historical customer, line and totals snapshot. Existing references must still belong to the invoice merchant; incomplete legacy snapshots cannot replace missing references.
- `POST /invoice/send` requires its own idempotency key. It returns a delivery DTO; `GET /invoice/:invoiceId/delivery` retrieves account-scoped delivery history. States are `queued`, `sending`, `sent`, `failed`, and `outcome_unknown`. `sent` means the provider accepted the target recipient. Definite failures can be intentionally retried with a new key; an unknown outcome remains locked pending operator reconciliation.
- Before deploying, run `npm run migrate:invoice-number-indexes` in dry-run mode, review its output and resolve duplicate `{ merchant, number }` records, then back up and run `-- --apply` to add the new index and seed counters. Keep old indexes until the new code is live, then use `-- --finalize-legacy-indexes` to remove them.
- Also run `npm run migrate:invoice-reliability-indexes` in dry-run mode and inspect duplicate key groups before applying with `-- --apply`. This creates the invoice-create, idempotency, and delivery uniqueness/TTL indexes. Back up the database before either apply operation.
- Run `npm run migrate:item-prices-decimal128` in dry-run mode, inspect invalid values and type counts, back up, then apply with `-- --apply`. Numeric conversion preserves representable decimal text but cannot restore precision lost in previously stored BSON doubles.
- Run `npm run audit:invoice-migration-readiness` for a read-only report of duplicate numbers, missing ownership fields, monetary BSON types, customer ownership mismatches, and invoices without snapshots.
- The number-index migration is staged: use `-- --apply` for additive indexes/counters while the old application remains live, deploy the new code, then explicitly run `npm run migrate:invoice-number-indexes -- --finalize-legacy-indexes` to remove old number indexes.
- After deploying code that reads both token formats, run `npm run migrate:auth-token-storage` in dry-run mode, resolve normalized-email conflicts, back up, then use `-- --apply` to hash existing refresh tokens and remove legacy raw refresh-token entries from user documents.

### Reporting semantics

- Reporting date filters are UTC instants and are capped at 366 days; omitted ranges default to the most recent 366 days.
- Revenue uses payment `paid_on`, then `processedAt`, then `createdAt` for legacy records; completed payments only. Monthly trends group in UTC.
- Payment analytics use the same date basis and include all payment statuses.
- Invoice aging uses invoice `issued` date for the requested range, includes issued invoices only, and buckets outstanding balances by UTC elapsed days past `due`.
- Outstanding balance includes issued invoices only. Top customers groups invoice totals by currency, excludes void/archived invoices, and can include legacy records without a status until those records are reviewed.
- Aggregates are returned separately by currency. The API does not convert or sum currencies.

### Versioning and deprecation

The `/api` route family is API version 1 and returns `X-API-Version: 1`. Breaking contract changes will use `/api/v2`; additive fields remain compatible during the v1 support period. A deprecated endpoint will carry a `Deprecation` header, have a documented replacement, and receive at least 90 days' notice before its announced sunset. `POST /api/invoice/edit` is deprecated in favor of `/api/invoice/create` and `PUT /api/invoice/:invoiceId`; no sunset date has been announced.

### Rate limits

- General API: 100 requests per IP per 15 minutes by default.
- Login and registration: 5 requests per IP per 15 minutes; refresh: 30 per IP per 15 minutes.
- Password reset and email verification: 5 per IP per hour.
- Invoice send: 10 requests per IP per hour.
- Rate-limited responses include `Retry-After` and `code: RATE_LIMITED`.

Create request example:

```json
{
  "customer": "64a1b2c3d4e5f6a7b8c9d0e2",
  "issued": "2026-12-04T00:00:00.000Z",
  "due": "2027-01-03T00:00:00.000Z",
  "items": [
    { "item": "64a1b2c3d4e5f6a7b8c9d0e3", "quantity": 2 }
  ],
  "discount": "15.00"
}
```

Send `Idempotency-Key: <opaque-operation-key>` with the request. The successful response contains canonical `data.invoice.number`, calculated decimal-string totals, currency/precision, and snapshot. Item create/update may set `taxRateBps` as an integer.

### Payments
- `POST /payment/create` - Create payment
- `GET /payment/all` - Get all payments
- `GET /payment/:id` - Get payment by ID
- `PUT /payment/:id/status` - Update payment status
- `POST /payment/:id/process` - Process payment with Stripe
- `GET /payment/statistics/overview` - Get payment statistics
- `GET /payment/status/:status` - Get payments by status

## Rate Limiting
- API routes are rate limited to 100 requests per 15 minutes per IP
- Login attempts are limited to 5 per 15 minutes per IP

Refresh returns `{ accessToken, refreshToken, tokenType, expiresIn }`; clients should persist both tokens atomically. Refresh-token reuse revokes the token family. Email verification is recorded but does not currently restrict login.

## Data Validation
All endpoints use Joi validation schemas to ensure data integrity and provide meaningful error messages.

## File Upload
- Maximum file size: 5MB
- Supported formats: JPEG, PNG, GIF, PDF

## Environment Variables
Required environment variables:
- `MONGODB_URL` - MongoDB connection string
- `JWT_SECRET` - JWT signing secret
- `JWT_REFRESH_SECRET` - JWT refresh token secret
- `EMAIL_USER` - Email service username
- `EMAIL_PASS` - Email service password
- `STRIPE_SECRET_KEY` - Stripe secret key (for payments)

## Backward Compatibility
The API maintains backward compatibility with existing frontend integrations by supporting both new `/api/*` routes and legacy routes without the `/api` prefix.

## Production Ready Features
- Centralized error handling
- Request logging
- Graceful shutdown
- Environment-based configuration
- Input validation and sanitization
- Security headers
- CORS support (if needed)
