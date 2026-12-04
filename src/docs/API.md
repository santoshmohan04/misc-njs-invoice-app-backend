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
- `POST /user/edit` - Update user profile
- `DELETE /user/logout` - Logout single session
- `DELETE /user/logout-all` - Logout all sessions
- `GET /user/user` - Get user profile
- `POST /user/verify` - Verify token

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
- `POST /invoice/send` - Send invoice via email
- `GET /invoice/statistics` - Get invoice statistics

### Invoice contract (current migration release)

- The tenant/account is the authenticated user's `_id` (`merchant`). `organizationId` is not currently used to scope invoice data.
- Invoice numbers use the format `INV-000001` and increase monotonically per merchant. The sequence does not reset each year. The server response is canonical; client-supplied numbers are ignored.
- Number allocation uses an atomic per-merchant counter and a unique `{ merchant, number }` index. Allocation and invoice insertion are separate writes, so a failed insert may leave a gap; a number is never reused. A unique-index collision is retried with a new sequence value.
- Create is not yet idempotent. A timeout followed by a repeated create request may create a second invoice with a different number; retry-safe idempotency is deferred to a later backend step.
- Create and update both check that the referenced customer and every item belong to the authenticated merchant. Update is scoped by both invoice ID and merchant. The customer identity, invoice number, merchant, and payment relationship cannot be changed by the update endpoint.
- For compatibility, this release still requires line subtotal, subtotal, discount, and total fields. They are not yet recalculated server-side. Do not treat this as the final accounting contract.
- Before deploying, run `npm run migrate:invoice-number-indexes` in dry-run mode, review its output and resolve any duplicate `{ merchant, number }` records, then run it with `-- --apply`. Back up the database first. The migration creates the new compound index, seeds counters from existing `INV-<digits>` numbers, and removes the legacy number indexes.

Create request example:

```json
{
  "customer": "64a1b2c3d4e5f6a7b8c9d0e2",
  "issued": "2026-12-04T00:00:00.000Z",
  "due": "2027-01-03T00:00:00.000Z",
  "items": [
    { "item": "64a1b2c3d4e5f6a7b8c9d0e3", "quantity": 2, "subtotal": 300 }
  ],
  "subtotal": 300,
  "discount": 15,
  "total": 285
}
```

The successful response contains `data.invoice.number` assigned by the server, for example `INV-000001`.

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
