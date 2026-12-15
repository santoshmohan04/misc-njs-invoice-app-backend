/**
 * Swagger / OpenAPI Configuration
 * Generates the OpenAPI 3.0 specification from JSDoc annotations
 * and exposes it through swagger-ui-express.
 */

'use strict';

const swaggerJsdoc = require('swagger-jsdoc');
const path = require('path');

// ---------------------------------------------------------------------------
// API metadata
// ---------------------------------------------------------------------------

const apiInfo = {
  title: 'Invoice App API',
  description:
    'REST API for the Invoice App backend. Supports merchant registration, ' +
    'customer management, item catalogue, invoice generation, payment record ' +
    'management, and signed Stripe webhook settlement. All protected endpoints require a JWT Bearer token.',
  version: '1.0.0',
  contact: {
    name: 'Invoice App Support',
    email: 'invoiceappserver@gmail.com',
  },
  license: {
    name: 'ISC',
  },
};

// ---------------------------------------------------------------------------
// Reusable schema components
// ---------------------------------------------------------------------------

const components = {
  securitySchemes: {
    bearerAuth: {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
      description:
        'Enter the JWT access token obtained from POST /api/user/login. ' +
        'Example: `Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...`',
    },
  },
  schemas: {
    // -----------------------------------------------------------------------
    // Generic wrappers
    // -----------------------------------------------------------------------
    SuccessResponse: {
      type: 'object',
      required: ['success', 'message', 'data', 'statusCode', 'meta'],
      properties: {
        success: { type: 'boolean', example: true },
        message: { type: 'string', example: 'Operation successful' },
        data: { type: 'object', nullable: true },
        statusCode: { type: 'integer', description: 'HTTP response status code' },
        meta: { $ref: '#/components/schemas/ResponseMeta' },
      },
    },
    ErrorResponse: {
      type: 'object',
      required: ['success', 'code', 'message', 'statusCode', 'meta'],
      properties: {
        success: { type: 'boolean', example: false },
        code: { type: 'string', example: 'INVOICE_NOT_FOUND' },
        message: { type: 'string', example: 'An error occurred' },
        errors: { oneOf: [{ type: 'array', items: {} }, { type: 'object', additionalProperties: true }] },
        statusCode: { type: 'integer', example: 404 },
        meta: { $ref: '#/components/schemas/ResponseMeta' },
      },
    },
    ValidationErrorResponse: {
      type: 'object',
      required: ['success', 'code', 'message', 'errors', 'statusCode', 'meta'],
      properties: {
        success: { type: 'boolean', example: false },
        code: { type: 'string', example: 'HTTP_400' },
        message: { type: 'string', example: 'Validation failed' },
        errors: {
          type: 'array',
          items: { type: 'string' },
        },
        statusCode: { type: 'integer', example: 400 },
        meta: { $ref: '#/components/schemas/ResponseMeta' },
      },
    },
    ResponseMeta: {
      type: 'object',
      required: ['timestamp', 'correlationId'],
      properties: {
        timestamp: { type: 'string', format: 'date-time' },
        correlationId: { type: 'string', nullable: true },
      },
      additionalProperties: true,
    },
    // -----------------------------------------------------------------------
    // User / Auth
    // -----------------------------------------------------------------------
    UserRegisterRequest: {
      type: 'object',
      required: ['name', 'email', 'password', 'phone', 'address', 'base_currency'],
      properties: {
        name: { type: 'string', minLength: 4, example: 'John Doe' },
        email: { type: 'string', format: 'email', example: 'john@example.com' },
        password: { type: 'string', minLength: 8, example: 'SecurePass123' },
        company: { type: 'string', nullable: true, example: 'ABC Corp' },
        phone: { type: 'string', example: '+1234567890' },
        address: { type: 'string', example: '123 Main St, Springfield' },
        base_currency: { type: 'string', example: 'USD' },
      },
    },
    UserLoginRequest: {
      type: 'object',
      required: ['email', 'password'],
      properties: {
        email: { type: 'string', format: 'email', example: 'john@example.com' },
        password: { type: 'string', example: 'SecurePass123' },
      },
    },
    PasswordResetRequest: {
      type: 'object', required: ['email'], additionalProperties: false,
      properties: { email: { type: 'string', format: 'email' } },
    },
    PasswordResetConfirm: {
      type: 'object', required: ['token', 'password'], additionalProperties: false,
      properties: {
        token: { type: 'string', minLength: 32, maxLength: 256 },
        password: { type: 'string', format: 'password', minLength: 8, description: 'Maximum 72 UTF-8 bytes' },
        confirmPassword: { type: 'string', format: 'password', description: 'Optional; must match password when supplied' },
      },
    },
    OneTimeTokenRequest: {
      type: 'object', required: ['token'], additionalProperties: false,
      properties: { token: { type: 'string' } },
    },
    UserEditRequest: {
      type: 'object',
      required: ['phone', 'address', 'base_currency'],
      properties: {
        company: { type: 'string', nullable: true, example: 'Updated Corp' },
        phone: { type: 'string', example: '+1987654321' },
        address: { type: 'string', example: '456 New St, Springfield' },
        base_currency: { type: 'string', example: 'EUR' },
      },
    },
    TokenPair: {
      type: 'object',
      properties: {
        accessToken: { type: 'string', example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' },
        refreshToken: { type: 'string', example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' },
        tokenType: { type: 'string', example: 'Bearer' },
        expiresIn: { type: 'integer', description: 'Access token lifetime in seconds', example: 900 },
      },
    },
    User: {
      type: 'object',
      properties: {
        _id: { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e1' },
        name: { type: 'string', example: 'John Doe' },
        email: { type: 'string', example: 'john@example.com' },
        emailVerified: { type: 'boolean', example: false },
        company: { type: 'string', example: 'ABC Corp' },
        phone: { type: 'string', example: '+1234567890' },
        address: { type: 'string', example: '123 Main St' },
        base_currency: { type: 'string', example: 'USD' },
        createdAt: { type: 'string', format: 'date-time' },
        updatedAt: { type: 'string', format: 'date-time' },
      },
    },
    // -----------------------------------------------------------------------
    // Customer
    // -----------------------------------------------------------------------
    CustomerCreateRequest: {
      type: 'object',
      required: ['name', 'email', 'phone', 'address'],
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 100, example: 'Acme Inc' },
        email: { type: 'string', format: 'email', example: 'billing@acme.com' },
        phone: { type: 'string', minLength: 8, maxLength: 20, example: '+1-800-555-0100' },
        address: { type: 'string', minLength: 10, maxLength: 500, example: '100 Business Ave, New York, NY 10001' },
      },
    },
    CustomerUpdateRequest: {
      type: 'object',
      minProperties: 1,
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 100, example: 'Acme Inc' },
        email: { type: 'string', format: 'email', example: 'billing@acme.com' },
        phone: { type: 'string', minLength: 8, maxLength: 20, example: '+1-800-555-0100' },
        address: { type: 'string', minLength: 10, maxLength: 500, example: '100 Business Ave, New York, NY 10001' },
      },
    },
    Customer: {
      type: 'object',
      properties: {
        _id: { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e2' },
        name: { type: 'string', example: 'Acme Inc' },
        email: { type: 'string', example: 'billing@acme.com' },
        phone: { type: 'string', example: '+1-800-555-0100' },
        address: { type: 'string', example: '100 Business Ave' },
        merchant: { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e1' },
        createdAt: { type: 'string', format: 'date-time' },
        updatedAt: { type: 'string', format: 'date-time' },
      },
    },
    // -----------------------------------------------------------------------
    // Item
    // -----------------------------------------------------------------------
    ItemCreateRequest: {
      type: 'object',
      required: ['name', 'price'],
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 100, example: 'Web Design Service' },
        description: { type: 'string', maxLength: 500, example: 'Professional web design and development' },
        price: { oneOf: [{ type: 'string', pattern: '^\\d+(\\.\\d{1,6})?$' }, { type: 'number', minimum: 0 }], example: '150.00' },
        taxRateBps: { type: 'integer', minimum: 0, maximum: 10000, default: 0, example: 825 },
        category: { type: 'string', minLength: 2, maxLength: 50, example: 'Services' },
        quantity: { type: 'integer', minimum: 0, default: 0, example: 10 },
      },
    },
    ItemUpdateRequest: {
      type: 'object',
      minProperties: 1,
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 100, example: 'Web Design Service' },
        description: { type: 'string', maxLength: 500, example: 'Professional web design and development' },
        price: { oneOf: [{ type: 'string', pattern: '^\\d+(\\.\\d{1,6})?$' }, { type: 'number', minimum: 0 }], example: '150.00' },
        taxRateBps: { type: 'integer', minimum: 0, maximum: 10000, example: 825 },
        category: { type: 'string', minLength: 2, maxLength: 50, example: 'Services' },
        quantity: { type: 'integer', minimum: 0, example: 10 },
      },
    },
    Item: {
      type: 'object',
      properties: {
        _id: { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e3' },
        name: { type: 'string', example: 'Web Design Service' },
        description: { type: 'string', example: 'Professional web design' },
        price: { type: 'string', pattern: '^\\d+(\\.\\d{1,6})?$', example: '150.00' },
        taxRateBps: { type: 'integer', minimum: 0, maximum: 10000, default: 0 },
        category: { type: 'string', example: 'Services' },
        quantity: { type: 'integer', example: 10 },
        merchant: { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e1' },
        createdAt: { type: 'string', format: 'date-time' },
        updatedAt: { type: 'string', format: 'date-time' },
      },
    },
    // -----------------------------------------------------------------------
    // Invoice
    // -----------------------------------------------------------------------
    InvoiceItem: {
      type: 'object',
        required: ['item', 'quantity'],
      properties: {
        item: { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e3' },
        quantity: { type: 'integer', minimum: 1, example: 2 },
        lineId: { type: 'string', description: 'Existing invoice line subdocument ID; required on draft updates when duplicate items cannot be matched unambiguously, unless clientLineKey identifies the line.' },
        clientLineKey: { type: 'string', minLength: 8, maxLength: 128, description: 'Stable per-line key for create recovery and new draft lines.' },
        subtotal: { type: 'number', minimum: 0, deprecated: true, description: 'Ignored; retained only for legacy clients.' },
      },
    },
    InvoiceEditRequest: {
      type: 'object',
      required: ['customer', 'issued', 'due', 'items'],
      properties: {
        invoiceId: { type: 'string', format: 'objectId', description: 'Supply to update an existing invoice; omit with number omitted to create a new invoice.' },
        number: { type: 'string', deprecated: true, description: 'Never used as an identity or update key. Supplying it without invoiceId returns 409 on the legacy route.' },
        customer: { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e2' },
        issued: { type: 'string', format: 'date-time', example: '2024-01-15T00:00:00.000Z' },
        due: { type: 'string', format: 'date-time', example: '2024-02-15T00:00:00.000Z' },
        items: {
          type: 'array',
          items: { $ref: '#/components/schemas/InvoiceItem' },
        },
        subtotal: { type: 'number', deprecated: true, description: 'Ignored; the server calculates this value.' },
        discount: { oneOf: [{ type: 'number', minimum: 0 }, { type: 'string', pattern: '^\\d+(\\.\\d+)?$' }], default: '0' },
        total: { type: 'number', deprecated: true, description: 'Ignored; the server calculates this value.' },
        payment: { type: 'string', nullable: true, example: '64a1b2c3d4e5f6a7b8c9d0e4' },
      },
    },
    InvoiceCreateRequest: {
      type: 'object',
      required: ['customer', 'issued', 'due', 'items'],
      description: 'The server assigns number and calculates totals using catalog prices and tax rates. Monetary values are returned as decimal strings.',
      properties: {
        customer: { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e2' },
        issued: { type: 'string', format: 'date-time' },
        due: { type: 'string', format: 'date-time' },
        items: { type: 'array', minItems: 1, maxItems: 200, items: { $ref: '#/components/schemas/InvoiceItem' } },
        discount: { oneOf: [{ type: 'number', minimum: 0 }, { type: 'string', pattern: '^\\d+(\\.\\d+)?$' }], default: '0', description: 'Fixed invoice discount, allocated proportionally across lines.' },
        subtotal: { type: 'number', deprecated: true, description: 'Ignored; server calculates this value.' },
        total: { type: 'number', deprecated: true, description: 'Ignored; server calculates this value.' },
      },
    },
    InvoiceUpdateRequest: {
      allOf: [{ $ref: '#/components/schemas/InvoiceCreateRequest' }],
      description: 'Fields that can be edited. Invoice number, merchant, payment relationship, and customer are immutable through this endpoint.',
    },
    InvoiceSnapshot: {
      type: 'object',
      properties: {
        version: { type: 'integer', example: 1 },
        invoiceNumber: { type: 'string', example: 'INV-000001' },
        currency: { type: 'string', example: 'USD' },
        currencyPrecision: { type: 'integer', example: 2 },
        customer: { type: 'object', description: 'Immutable customer fields captured from the owned customer record.' },
        items: { type: 'array', items: { type: 'object' } },
        totals: { type: 'object', description: 'Decimal string subtotal, discount, taxableSubtotal, tax, and total.' },
      },
    },
    InvoiceDelivery: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        invoiceId: { type: 'string' },
        status: { type: 'string', enum: ['queued', 'sending', 'sent', 'failed', 'outcome_unknown'] },
        attemptCount: { type: 'integer' },
        providerMessageId: { type: 'string', nullable: true },
        acceptedAt: { type: 'string', format: 'date-time', nullable: true },
        errorCode: { type: 'string', nullable: true },
      },
    },
    InvoiceSendRequest: {
      type: 'object',
      required: ['payment'],
      properties: {
        payment: { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e4' },
      },
    },
    InvoiceStatusRequest: {
      type: 'object', required: ['status'], additionalProperties: false,
      properties: {
        status: { type: 'string', enum: ['void', 'archived'] },
        reason: { type: 'string', maxLength: 500 },
      },
    },
    Invoice: {
      type: 'object',
      properties: {
        _id: { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e5' },
        number: { type: 'string', example: 'INV-000001', description: 'Canonical number assigned by the server within the merchant account.' },
        customer: { $ref: '#/components/schemas/Customer' },
        issued: { type: 'string', format: 'date-time' },
        due: { type: 'string', format: 'date-time' },
        items: {
          type: 'array',
          items: { $ref: '#/components/schemas/InvoiceItem' },
        },
        subtotal: { type: 'string', example: '300.00' },
        discount: { type: 'string', example: '15.00' },
        tax: { type: 'string', example: '22.80' },
        total: { type: 'string', example: '307.80' },
        unitPrice: { type: 'string', example: '150.00' },
        currency: { type: 'string', example: 'USD' },
        currencyPrecision: { type: 'integer', example: 2 },
        status: { type: 'string', enum: ['draft', 'issued', 'paid', 'void', 'archived'] },
        snapshot: { $ref: '#/components/schemas/InvoiceSnapshot' },
        issuedSnapshot: { $ref: '#/components/schemas/InvoiceSnapshot' },
        amount_paid: { type: 'string', example: '50.00' },
        amount_due: { type: 'string', example: '257.80' },
        payment: {
          allOf: [{ $ref: '#/components/schemas/Payment' }],
          nullable: true,
          description: 'Legacy singular payment virtual; use payments or the paginated invoice payment history endpoint for full history.',
        },
        payments: {
          type: 'array',
          items: { $ref: '#/components/schemas/Payment' },
          description: 'Unpaginated payment collection populated by invoice detail.',
        },
        statusHistory: { type: 'array', items: { type: 'object' } },
        archivedAt: { type: 'string', format: 'date-time', nullable: true },
        voidedAt: { type: 'string', format: 'date-time', nullable: true },
        createdAt: { type: 'string', format: 'date-time' },
        updatedAt: { type: 'string', format: 'date-time' },
      },
    },
    // -----------------------------------------------------------------------
    // Payment
    // -----------------------------------------------------------------------
    PaymentCreateRequest: {
      type: 'object',
      required: ['invoice', 'amount'],
      description: 'Card payments must be created pending. Manual methods may be recorded with their current status by the authenticated merchant.',
      properties: {
        invoice: { type: 'string', minLength: 24, maxLength: 24, example: '64a1b2c3d4e5f6a7b8c9d0e5' },
        amount: { type: 'string', pattern: '^\\d+(\\.\\d+)?$', maxLength: 32, example: '285.00' },
        currency: {
          type: 'string',
          minLength: 3,
          maxLength: 3,
          example: 'USD',
          description: 'Optional. If omitted, the invoice currency is used; if supplied, it must match the invoice.',
        },
        method: {
          type: 'string',
          enum: ['card', 'bank_transfer', 'cash', 'check'],
          default: 'card',
          example: 'card',
        },
        status: {
          type: 'string',
          enum: ['pending', 'completed', 'failed', 'cancelled'],
          default: 'pending',
          example: 'pending',
          description: 'Card payments must use pending. Use a manual method for merchant-recorded completion.',
        },
      },
    },
    PaymentProcessRequest: {
      type: 'object',
      required: ['paymentMethodId'],
      properties: {
        paymentMethodId: { type: 'string', example: 'pm_1OqFCd2eZvKYlo2C4XXXXX' },
        type: {
          type: 'string',
          enum: ['card', 'bank_account'],
          default: 'card',
          example: 'card',
        },
      },
    },
    PaymentStatusUpdateRequest: {
      type: 'object',
      required: ['status', 'expectedVersion'],
      properties: {
        status: {
          type: 'string',
          enum: ['pending', 'completed', 'failed', 'cancelled'],
          example: 'completed',
        },
        expectedVersion: { type: 'integer', minimum: 0, example: 0 },
        reason: { type: 'string', maxLength: 500, description: 'Required when reversing a completed manual payment.' },
      },
    },
    PaymentInvoice: {
      type: 'object',
      description: 'Invoice document populated on payment detail and list reads. Related customer and item references may remain IDs.',
      properties: {
        _id: { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e5' },
        number: { type: 'string', example: 'INV-000001' },
        customer: {
          oneOf: [
            { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e2' },
            { $ref: '#/components/schemas/Customer' },
          ],
        },
        issued: { type: 'string', format: 'date-time' },
        due: { type: 'string', format: 'date-time' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              item: {
                oneOf: [
                  { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e3' },
                  { type: 'object', additionalProperties: true },
                ],
              },
              quantity: { type: 'integer', example: 2 },
              unitPrice: { type: 'string', example: '150.00' },
              subtotal: { type: 'string', example: '300.00' },
              discount: { type: 'string', example: '0.00' },
              taxableAmount: { type: 'string', example: '300.00' },
              taxRateBps: { type: 'integer', example: 0 },
              taxAmount: { type: 'string', example: '0.00' },
              descriptionSnapshot: { type: 'string' },
            },
            additionalProperties: true,
          },
        },
        subtotal: { type: 'string', example: '300.00' },
        discount: { type: 'string', example: '15.00' },
        tax: { type: 'string', example: '22.80' },
        total: { type: 'string', example: '307.80' },
        currency: { type: 'string', example: 'USD' },
        currencyPrecision: { type: 'integer', example: 2 },
        status: { type: 'string', enum: ['draft', 'issued', 'paid', 'void', 'archived'] },
        amount_paid: { type: 'string', example: '50.00' },
        amount_due: { type: 'string', example: '257.80' },
        snapshot: { $ref: '#/components/schemas/InvoiceSnapshot' },
        issuedSnapshot: { $ref: '#/components/schemas/InvoiceSnapshot' },
      },
      additionalProperties: true,
    },
    Payment: {
      type: 'object',
      properties: {
        _id: { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e4' },
        invoice: {
          oneOf: [
            { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e5' },
            { $ref: '#/components/schemas/PaymentInvoice' },
          ],
          description: 'An invoice ID on create and status-update responses; a populated invoice object on detail and paginated read responses.',
        },
        amount: { type: 'string', example: '285.00' },
        amount_paid: { type: 'string', example: '0' },
        amount_due: { type: 'string', example: '285.00' },
        currency: { type: 'string', example: 'USD' },
        method: { type: 'string', example: 'card' },
        status: { type: 'string', example: 'pending' },
        statusVersion: { type: 'integer', minimum: 0, example: 0 },
        merchant: { type: 'string', example: '64a1b2c3d4e5f6a7b8c9d0e1' },
        createdAt: { type: 'string', format: 'date-time' },
        updatedAt: { type: 'string', format: 'date-time' },
      },
    },
    PaymentPage: {
      type: 'object',
      required: ['payments', 'page', 'limit', 'totalItems', 'totalPages', 'hasNextPage', 'hasPreviousPage'],
      example: {
        payments: [],
        page: 1,
        limit: 50,
        totalItems: 0,
        totalPages: 0,
        hasNextPage: false,
        hasPreviousPage: false,
      },
      properties: {
        payments: { type: 'array', items: { $ref: '#/components/schemas/Payment' } },
        page: { type: 'integer', minimum: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        totalItems: { type: 'integer', minimum: 0 },
        totalPages: { type: 'integer', minimum: 0 },
        hasNextPage: { type: 'boolean' },
        hasPreviousPage: { type: 'boolean' },
      },
    },
  },
  // Common query-parameter schemas
  parameters: {
    limitParam: {
      in: 'query',
      name: 'limit',
      schema: { type: 'integer', default: 50, minimum: 1, maximum: 200 },
      description: 'Maximum number of records to return',
    },
    skipParam: {
      in: 'query',
      name: 'skip',
      schema: { type: 'integer', default: 0, minimum: 0, maximum: 10000 },
      description: 'Number of records to skip for pagination (maximum 10000)',
    },
    sortParam: {
      in: 'query',
      name: 'sort',
      schema: {
        type: 'string',
        default: '-createdAt',
        enum: ['createdAt', '-createdAt', 'updatedAt', '-updatedAt', 'amount', '-amount', 'paid_on', '-paid_on', 'status', '-status'],
      },
      description: 'Legacy sort syntax. Do not combine with sortBy or sortOrder.',
    },
    paymentPageParam: {
      in: 'query',
      name: 'page',
      schema: { type: 'integer', minimum: 1 },
      description: '1-based page number. Takes precedence over skip.',
    },
    paymentStatusParam: {
      in: 'query',
      name: 'status',
      schema: { type: 'string', enum: ['pending', 'completed', 'failed', 'cancelled'] },
      description: 'Optional payment status filter.',
    },
    paymentSortByParam: {
      in: 'query',
      name: 'sortBy',
      schema: { type: 'string', enum: ['createdAt', 'updatedAt', 'amount', 'paid_on', 'status'] },
      description: 'Sort field. Do not combine with the legacy sort parameter.',
    },
    paymentSortOrderParam: {
      in: 'query',
      name: 'sortOrder',
      schema: { type: 'string', enum: ['asc', 'desc'], default: 'desc' },
      description: 'Sort direction. Do not combine with the legacy sort parameter.',
    },
    mongoIdParam: {
      in: 'path',
      name: 'id',
      required: true,
      schema: { type: 'string', pattern: '^[0-9a-fA-F]{24}$' },
      description: 'MongoDB ObjectId',
    },
  },
  // Common response definitions
  responses: {
    UnauthorizedError: {
      description: 'Authentication token is missing or invalid',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorResponse' },
          example: {
            success: false,
            code: 'AUTHENTICATION_REQUIRED',
            message: 'Access denied. No token provided.',
            errors: { code: 'AUTHENTICATION_REQUIRED' },
            statusCode: 401,
            meta: { timestamp: '2026-12-14T00:00:00.000Z', correlationId: null },
          },
        },
      },
    },
    NotFoundError: {
      description: 'Requested resource was not found',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorResponse' },
          example: {
            success: false,
            code: 'HTTP_404',
            message: 'Resource not found',
            statusCode: 404,
            meta: { timestamp: '2026-12-14T00:00:00.000Z', correlationId: null },
          },
        },
      },
    },
    ValidationError: {
      description: 'Request body or parameters failed validation',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ValidationErrorResponse' },
          example: {
            success: false,
            code: 'HTTP_400',
            message: 'Validation failed',
            errors: ['"amount" must be a decimal string'],
            statusCode: 400,
            meta: { timestamp: '2026-12-14T00:00:00.000Z', correlationId: null },
          },
        },
      },
    },
    ServerError: {
      description: 'Internal server error',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorResponse' },
          example: {
            success: false,
            code: 'HTTP_500',
            message: 'Internal server error',
            statusCode: 500,
            meta: { timestamp: '2026-12-14T00:00:00.000Z', correlationId: null },
          },
        },
      },
    },
  },
};

// ---------------------------------------------------------------------------
// swagger-jsdoc options
// ---------------------------------------------------------------------------

const swaggerOptions = {
  definition: {
    openapi: '3.0.3',
    info: apiInfo,
    servers: [
      {
        url: `http://localhost:${process.env.PORT || 3333}`,
        description: 'Local development server',
      },
      {
        url: 'https://api.invoiceapp.example.com',
        description: 'Production server',
      },
    ],
    tags: [
      { name: 'Health', description: 'Server health check' },
      { name: 'Authentication', description: 'User registration and login endpoints' },
      { name: 'Customers', description: 'Customer management' },
      { name: 'Items', description: 'Item / product catalogue' },
      { name: 'Invoices', description: 'Invoice creation and management' },
      { name: 'Payments', description: 'Payment processing and tracking' },
    ],
    components,
    // Apply bearer authentication globally to all secured endpoints
    security: [{ bearerAuth: [] }],
  },
  // Glob patterns pointing at the files that contain @swagger JSDoc blocks
  apis: [
    path.join(__dirname, '../controllers/*.js'),
    path.join(__dirname, '../routes/index.js'),
    path.join(__dirname, '../routes/stripeWebhook.routes.js'),
  ],
};

// Build spec once at startup
const swaggerSpec = swaggerJsdoc(swaggerOptions);

// ---------------------------------------------------------------------------
// Swagger UI options
// ---------------------------------------------------------------------------

const swaggerUiOptions = {
  // Persist auth token across page reloads
  swaggerOptions: {
    persistAuthorization: true,
    displayRequestDuration: true,
    filter: true,
    tryItOutEnabled: true,
  },
  customSiteTitle: 'Invoice App – API Docs',
};

module.exports = { swaggerSpec, swaggerUiOptions };
