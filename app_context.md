# Invoice Backend: Application Context

This is a source-oriented reference for the checked-out backend. It is not evidence that the code or database migrations have been deployed. See [`app_improvements.md`](app_improvements.md) for implementation status and open risks, [`docs/BACKEND_CHANGE_PLAN.md`](docs/BACKEND_CHANGE_PLAN.md) for rollout sequencing, and [`docs/CLIENT_INTEGRATION_GUIDE.md`](docs/CLIENT_INTEGRATION_GUIDE.md) for client coordination.

## Runtime layout

- `server.js` starts the service; `src/app.js` configures middleware, routes, Swagger, and error handling.
- `src/controllers/` handles HTTP routes; `src/services/` holds business logic; `src/repositories/` performs database queries; `models/` defines current Mongoose models.
- `src/routes/index.js` mounts `/api/*` routes and legacy equivalents without `/api`.
- `src/middlewares/` contains authentication, validation, rate limits, request context, and error handling.
- `src/jobs/cleanupJobs.js` schedules expired refresh-token and temporary PDF cleanup.
- `views/` serves the payment portal; `attachments/` is used for temporary invoice PDFs.
- Root `controllers/` and `middlewares/` include legacy files. Active routes import `src/controllers/`.

Request flow: Express middleware -> request context -> route authentication/authorization/validation -> controller -> service -> repository/model or external provider -> JSON response helper. Stripe webhook routes use raw request bodies for signature validation.

## Implemented feature paths

### Authentication

- Registration and login issue access and refresh tokens. Defaults are 15 minutes and 7 days; environment configuration can override them.
- Passwords are bcrypt-hashed (default 12 salt rounds); password strings are not trimmed by the auth validator.
- Refresh tokens rotate. New refresh tokens are stored as SHA-256 hashes, consumed-token reuse revokes the token family, and access tokens remain in `User.tokens` for compatibility.
- Logout, logout-all, and password reset revoke refresh-token records. Password reset uses hashed, single-use, expiring tokens and a generic request response.
- Email verification uses hashed, expiring, single-use tokens. Verification is recorded but does not currently gate login.
- Auth can extract access tokens from configured cookies, `x-auth`, or `Authorization: Bearer`; refresh accepts a cookie, body token, or `x-refresh-token` depending on configured strategy.
- Authentication checks inactivity timeout (30 minutes by default) and updates `lastActivityAt` on authenticated requests.

### Invoices

- Invoice tenant scope is the authenticated user's `_id` stored as `merchant`; `organizationId` is not the invoice tenant key in this implementation.
- `POST /api/invoice/create` assigns a per-merchant invoice number using an atomic counter. Number allocation and invoice insertion are separate writes; failed creates may leave gaps.
- Create/update verifies customer and item ownership and calculates money server-side from catalog prices, item tax basis points, merchant currency, and fixed invoice discount. Decimal values are represented as strings in API output and Decimal128 in invoice/item documents.
- Draft snapshots capture referenced customer/item values. First send freezes `issuedSnapshot`; PDF generation uses that snapshot. Legacy records without snapshots require best-effort current references.
- Create and send require `Idempotency-Key`. Delivery attempts are recorded as queued, sending, sent, failed, or outcome_unknown. `sent` means the mail provider accepted the recipient; unknown outcomes require operator investigation.
- Lifecycle statuses are draft, issued, paid, void, and archived. API delete archives. Status history is retained; partial payments and hard-delete routes are not supported.
- Invoice listing supports bounded offset pagination, search, status/date filters, allow-listed sorting, compact relations, and pagination metadata. Detail and delivery-history routes are also present.

### Other resources and reporting

- Customer and item CRUD/list/search/statistics routes are under `/api/customer` and `/api/item`.
- Payment routes support payment records and Stripe PaymentIntents. Stripe webhooks are signature-checked and deduplicated by event ID.
- Reports provide revenue, payment analytics, invoice aging, outstanding balances, top customers, and monthly trends. Date ranges are UTC and capped at 366 days. Results are grouped by currency with no currency conversion.

## Routes

The `/api` route family is mounted with a general rate limiter. Equivalent legacy paths without `/api` remain registered. In the table, suffixes after the first listed endpoint are relative to the route-family prefix.

| Route family | Main paths |
|---|---|
| Auth | `/api/user/register`, `/login`, `/refresh`, `/password-reset/request`, `/password-reset/confirm`, `/email-verification/request`, `/email-verification/confirm`, `/logout`, `/logout-all` |
| Customers | `/api/customer/create`, `/all`, `/:id`, `/statistics/overview` |
| Items | `/api/item/create`, `/all`, `/search`, `/category/:category`, `/:id` |
| Invoices | `/api/invoice/create`, `PUT /:invoiceId`, `/edit` (deprecated), `/all`, `/:invoiceId`, `/:invoiceId/delivery`, `/:invoiceId/status`, `/send`, `/statistics` |
| Payments | `/api/payment/create`, `/all`, `/:id`, `/:id/status`, `/:id/process`, `/statistics/overview`, `/status/:status` |
| Reports | `/api/reports/invoice-aging`, `/revenue`, `/payments`, `/top-customers`, `/monthly-trends`, `/outstanding-balances` |
| Webhooks | `POST /api/webhooks/stripe` |
| Health/docs | `/health`, `/api-docs` |

## API and operations contract

- Success responses use `success`, `message`, `data`, `statusCode`, and `meta`. Errors include a top-level machine-readable `code` (specific where supplied, otherwise `HTTP_<status>`).
- `X-Correlation-ID` is validated or generated and echoed; `X-API-Version: 1` is emitted. `/api/v2` and a 90-day deprecation notice are documented future policies, not implemented enforcement.
- `/api/invoice/edit` responds with `Deprecation: true` and a successor `Link`; no sunset date is set.
- Default rate limits: general API 100/IP/15 minutes; login and registration 5/IP/15 minutes; refresh 30/IP/15 minutes; recovery 5/IP/hour; invoice send 10/IP/hour. Some route rate limits are IP-based.
- CORS permits configured `FRONTEND_URL`/`CORS_ORIGINS`, selected local origins in development, and no-origin native/server requests. It exposes correlation/version/deprecation and token headers.
- Logging uses Winston. Request-completion logs omit IP, user-agent, query, and body; logger metadata redaction is not a replacement for reviewing every application log and production log sink.

## Environment configuration

The exact required variables and defaults are defined in `src/config/config.js` and validated at startup. Common settings include `MONGODB_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_EXPIRATION`, `JWT_REFRESH_EXPIRATION`, `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_SERVICE`, `EMAIL_FROM`, `FRONTEND_URL`, `STRIPE_SECRET_KEY`, and `STRIPE_WEBHOOK_SECRET`. Do not copy production secrets into documentation. See `.env.example` if present; otherwise use `src/config/config.js` as the source of truth.

## Data and rollout caveats

- Migration scripts are dry-run by default. The invoice inventory script is read-only. Item Decimal128, auth-token cleanup, invoice-number indexes/counters, and idempotency/delivery indexes require explicit review, backup, and apply steps.
- No migration or integration run is implied by this document. Deployment state must be confirmed separately.
- Important remaining concerns include multi-document partial writes, customer aggregate reconciliation, synchronous email delivery, missing operator resolution for unknown delivery outcomes, and the separate active-delivery check/status update race. See [`app_improvements.md`](app_improvements.md).
