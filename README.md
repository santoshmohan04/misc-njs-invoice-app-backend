# Invoice App Backend

Node.js and Express API for small-business customer, catalog, invoice, and payment workflows. It uses MongoDB/Mongoose, JWT authentication, Nodemailer for invoice email, PDFKit for PDFs, and Stripe-signed webhook verification.

## Current source capabilities

- Merchant registration/login, access/refresh sessions, password reset, and email verification.
- Customer, item, invoice, payment, and reporting routes.
- Invoice numbers allocated by merchant; server-calculated totals; draft and issued snapshots; create/send idempotency; delivery history; lifecycle status history; paginated invoice search.
- Signed Stripe webhook handling for payment settlement; provider-side payment initiation and payment-link creation are unavailable.
- Swagger UI at `/api-docs`; health check at `/health`.

These are source capabilities, not a deployment claim. Required data migrations and release checks are listed in [`docs/BACKEND_CHANGE_PLAN.md`](docs/BACKEND_CHANGE_PLAN.md). Known gaps are tracked in [`app_improvements.md`](app_improvements.md). For architecture and configuration details see [`app_context.md`](app_context.md).

## Run locally

1. Install the supported dependencies with `npm install`.
2. Set required environment values from `src/config/config.js` (including MongoDB URL, JWT secrets, and email/Stripe settings for those features).
3. Start with `npm run dev` or `npm start`.

The default development port is `3333`. Set `PORT` to override it. Swagger is served at `http://localhost:3333/api-docs`.

## API basics

The primary API prefix is `/api`; legacy routes without that prefix remain registered for compatibility. Protected routes accept `Authorization: Bearer <access-token>` or `x-auth` (cookies are configurable). Responses include a JSON envelope and `X-Correlation-ID`; API responses currently emit `X-API-Version: 1`.

Common endpoint families:

- Auth: `/api/user/*`
- Customers: `/api/customer/*`
- Items: `/api/item/*`
- Invoices: `/api/invoice/*`
- Payments: `/api/payment/*`
- Reports: `/api/reports/*`
- Stripe webhook: `/api/webhooks/stripe`

Use the Swagger UI or [`src/docs/API.md`](src/docs/API.md) for request shapes and filters. Invoice listing uses bounded `limit`/`skip` offset pagination, not cursor pagination.

## Operational notes

- New invoice create/send calls require an `Idempotency-Key`.
- Invoice amounts use the merchant currency; reports are separated by currency and do not perform FX conversion.
- Refresh-token, invoice-number, item-price, and reliability-index migrations are not run automatically. Review and back up data before applying them.
- Email delivery is synchronous. An `outcome_unknown` delivery requires operator review; this repository currently has no reconciliation endpoint.
- The `/api/v2` versioning and 90-day deprecation notice are documented policies, not automatic enforcement. `/api/invoice/edit` emits deprecation headers and has no sunset date announced.

## Project status and coordination

- [`app_improvements.md`](app_improvements.md): implementation status, limitations, and suggested improvements.
- [`docs/BACKEND_CHANGE_PLAN.md`](docs/BACKEND_CHANGE_PLAN.md): backend work and staged migration/release plan.
- [`docs/CLIENT_INTEGRATION_GUIDE.md`](docs/CLIENT_INTEGRATION_GUIDE.md): client compatibility notes and integration steps. Client implementation details there were supplied by the user and are not verified from this repository.
