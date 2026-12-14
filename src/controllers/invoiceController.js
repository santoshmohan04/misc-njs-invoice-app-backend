/**
 * Invoice Controller
 * Thin controllers that delegate business logic to services
 */

const express = require('express');
const router = express.Router();

// Services
const InvoiceService = require('../services/invoiceService');
const PaymentService = require('../services/paymentService');
const IdempotencyService = require('../services/idempotencyService');

// Middlewares
const { authenticate } = require('../middlewares/authenticate');
const { invoiceSendRateLimiter } = require('../middlewares/rateLimiter');
const validate = require('../middlewares/validate');
const asyncHandler = require('../helpers/asyncHandler');

// Validation schemas
const {
  createSchema,
  updateSchema,
  editSchema,
  invoiceIdSchema,
  sendSchema,
  idempotencyKeySchema,
  listQuerySchema,
  statusTransitionSchema,
} = require('../validations/invoiceValidations');
const { paymentListQuerySchema } = require('../validations/paymentValidations');

// Response helpers
const { sendSuccess, sendError } = require('../helpers/responseHelper');

const getInvoiceData = (body) => ({
  customer: body.customer,
  issued: body.issued,
  due: body.due,
  items: body.items,
  discount: body.discount,
});

const readIdempotencyKey = (req, res) => {
  const { error, value } = idempotencyKeySchema.validate(req.get('Idempotency-Key'));
  if (error || !value) {
    sendError(res, 'A valid Idempotency-Key header is required', 400, { code: 'INVALID_IDEMPOTENCY_KEY' });
    return null;
  }
  return value;
};

const sendServiceResponse = (res, result) => {
  if (!result.success) return sendError(res, result.message, result.statusCode, result.errors);
  return sendSuccess(res, result.data, result.message, result.statusCode);
};

/**
 * @swagger
 * /api/invoice/create:
 *   post:
 *     tags: [Invoices]
 *     summary: Create an invoice with a server-assigned number
 *     description: The tenant is the authenticated user's account. The number is allocated from that account's atomic sequence. Totals are calculated server-side using catalog prices, tax rates, and a fixed invoice discount.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         required: true
 *         schema:
 *           type: string
 *           minLength: 8
 *           maxLength: 128
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/InvoiceCreateRequest'
 *     responses:
 *       201:
 *         description: Invoice created with its canonical number
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       401:
 *         $ref: '#/components/responses/UnauthorizedError'
 *       404:
 *         description: Customer or item not found within the account
 */
router.post('/create', authenticate, validate(createSchema), asyncHandler(async (req, res) => {
  const key = readIdempotencyKey(req, res);
  if (!key) return;
  const invoiceData = getInvoiceData(req.body);
  const result = await IdempotencyService.execute({
    tenantId: req.user._id,
    operation: 'invoice.create',
    key,
    payload: invoiceData,
    handler: () => InvoiceService.createOrUpdate(invoiceData, req.user._id, null, key),
  });
  return sendServiceResponse(res, result);
}));

/**
 * @swagger
 * /api/invoice/{invoiceId}:
 *   put:
 *     tags: [Invoices]
 *     summary: Update an invoice by ID
 *     description: Updates an invoice only when it belongs to the authenticated account. Invoice number and customer cannot be changed.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: invoiceId
 *         required: true
 *         schema:
 *           type: string
 *           pattern: '^[0-9a-fA-F]{24}$'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/InvoiceUpdateRequest'
 *     responses:
 *       200:
 *         description: Invoice updated
 *       404:
 *         description: Invoice, customer, or item not found within the account
 */
router.put('/:invoiceId', authenticate, validate(invoiceIdSchema, 'params'), validate(updateSchema), asyncHandler(async (req, res) => {
  const result = await InvoiceService.createOrUpdate(
    getInvoiceData(req.body),
    req.user._id,
    req.params.invoiceId
  );
  if (!result.success) {
    return sendError(res, result.message, result.statusCode, result.errors);
  }
  return sendSuccess(res, result.data, result.message);
}));

/**
 * @swagger
 * /api/invoice/edit:
 *   post:
 *     tags:
 *       - Invoices
 *     summary: Create or update an invoice
 *     description: Deprecated compatibility route. Create by omitting both invoiceId and number; update by supplying invoiceId. A client-supplied number without invoiceId returns 409, and a number is never used as an update key.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/InvoiceEditRequest'
 *           example:
 *             number: INV-2024-001
 *             invoiceId: "64a1b2c3d4e5f6a7b8c9d0e5"
 *             customer: "64a1b2c3d4e5f6a7b8c9d0e2"
 *             issued: "2024-01-15T00:00:00.000Z"
 *             due: "2024-02-15T00:00:00.000Z"
 *             items:
 *               - item: "64a1b2c3d4e5f6a7b8c9d0e3"
 *                 quantity: 2
 *                 subtotal: 300.00
 *             subtotal: 300.00
 *             discount: 15.00
 *             total: 285.00
 *             payment: null
 *     responses:
 *       200:
 *         description: Invoice saved successfully
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       $ref: '#/components/schemas/Invoice'
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       401:
 *         $ref: '#/components/responses/UnauthorizedError'
 *       409:
 *         description: A client-supplied number was used without invoiceId
 *       500:
 *         $ref: '#/components/responses/ServerError'
 */
router.post('/edit', authenticate, validate(editSchema), asyncHandler(async (req, res) => {
  res.setHeader('Deprecation', 'true');
  res.setHeader('Link', '</api/invoice/create>; rel="successor-version"');
  if (req.body.number && !req.body.invoiceId) {
    return sendError(
      res,
      'Invoice number can no longer identify an invoice. Use POST /api/invoice/create or provide invoiceId to update.',
      409
    );
  }

  const invoiceData = getInvoiceData(req.body);
  const invoiceId = req.body.invoiceId || null;
  if (!invoiceId) {
    const key = readIdempotencyKey(req, res);
    if (!key) return;
    const result = await IdempotencyService.execute({
      tenantId: req.user._id,
      operation: 'invoice.create',
      key,
      payload: invoiceData,
      handler: () => InvoiceService.createOrUpdate(invoiceData, req.user._id, null, key),
    });
    return sendServiceResponse(res, result);
  }

  const result = await InvoiceService.createOrUpdate(
    invoiceData,
    req.user._id,
    invoiceId
  );
  return sendServiceResponse(res, result);
}));

/**
 * @swagger
 * /api/invoice/all:
 *   get:
 *     tags:
 *       - Invoices
 *     summary: List invoices
 *     description: Bounded, merchant-scoped invoice list with compact related data and pagination metadata.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 25 }
 *       - in: query
 *         name: skip
 *         schema: { type: integer, minimum: 0, maximum: 10000, default: 0 }
 *       - in: query
 *         name: search
 *         schema: { type: string, maxLength: 100 }
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [draft, issued, paid, void, archived] }
 *       - in: query
 *         name: startDate
 *         schema: { type: string, format: date-time }
 *       - in: query
 *         name: endDate
 *         schema: { type: string, format: date-time }
 *       - in: query
 *         name: sortBy
 *         schema: { type: string, enum: [createdAt, issued, due, number, total] }
 *       - in: query
 *         name: sortOrder
 *         schema: { type: string, enum: [asc, desc] }
 *     responses:
 *       200:
 *         description: Invoices retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         invoices:
 *                           type: array
 *                           items: { $ref: '#/components/schemas/Invoice' }
 *                         pagination:
 *                           type: object
 *       401:
 *         $ref: '#/components/responses/UnauthorizedError'
 *       500:
 *         $ref: '#/components/responses/ServerError'
 */
router.get('/all', authenticate, validate(listQuerySchema, 'query'), asyncHandler(async (req, res) => {
  const result = await InvoiceService.getAll(req.user._id, req.query);
  return sendServiceResponse(res, result);
}));

/**
 * @swagger
 * /api/invoice/{invoiceId}/delivery:
 *   get:
 *     tags: [Invoices]
 *     summary: Get invoice delivery attempts
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: invoiceId
 *         required: true
 *         schema:
 *           type: string
 *           pattern: '^[0-9a-fA-F]{24}$'
 *     responses:
 *       200:
 *         description: Delivery attempts for this account-owned invoice
 *       404:
 *         description: Invoice not found
 */
router.get('/:invoiceId/delivery', authenticate, validate(invoiceIdSchema, 'params'), asyncHandler(async (req, res) => {
  const result = await InvoiceService.getDeliveryStatus(req.params.invoiceId, req.user._id);
  return sendServiceResponse(res, result);
}));

router.get('/statistics', authenticate, asyncHandler(async (req, res) => {
  const result = await InvoiceService.getStatistics(req.user._id);
  return sendServiceResponse(res, result);
}));

/**
 * @swagger
 * /api/invoice/{invoiceId}/payments:
 *   get:
 *     tags: [Payments]
 *     summary: Get payment history for an invoice
 *     description: Returns paginated payments for an invoice owned by the authenticated merchant.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: invoiceId
 *         required: true
 *         schema: { type: string, pattern: '^[0-9a-fA-F]{24}$' }
 *       - $ref: '#/components/parameters/paymentPageParam'
 *       - $ref: '#/components/parameters/limitParam'
 *       - $ref: '#/components/parameters/skipParam'
 *       - $ref: '#/components/parameters/paymentStatusParam'
 *       - $ref: '#/components/parameters/paymentSortByParam'
 *       - $ref: '#/components/parameters/paymentSortOrderParam'
 *     responses:
 *       200:
 *         description: Paginated invoice payments retrieved
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       $ref: '#/components/schemas/PaymentPage'
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/UnauthorizedError' }
 *       404: { description: Invoice not found }
 */
router.get(
  '/:invoiceId/payments',
  authenticate,
  validate(invoiceIdSchema, 'params'),
  validate(paymentListQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const result = await PaymentService.getByInvoice(req.params.invoiceId, req.user._id, req.query);
    return sendServiceResponse(res, result);
  })
);

/**
 * @swagger
 * /api/invoice/{invoiceId}:
 *   get:
 *     tags: [Invoices]
 *     summary: Get invoice detail
 *     description: Returns a full tenant-scoped invoice, including persisted paid/due totals, a legacy singular payment virtual, and the unpaginated payments virtual. Use the invoice payment history endpoint for paginated history.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: invoiceId
 *         required: true
 *         schema: { type: string, pattern: '^[0-9a-fA-F]{24}$' }
 *     responses:
 *       200:
 *         description: Invoice detail retrieved
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         invoice:
 *                           $ref: '#/components/schemas/Invoice'
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/UnauthorizedError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *       500: { $ref: '#/components/responses/ServerError' }
 */
router.get('/:invoiceId', authenticate, validate(invoiceIdSchema, 'params'), asyncHandler(async (req, res) => {
  const result = await InvoiceService.getById(req.params.invoiceId, req.user._id);
  return sendServiceResponse(res, result);
}));

/**
 * @swagger
 * /api/invoice/{invoiceId}/status:
 *   patch:
 *     tags: [Invoices]
 *     summary: Void or archive an invoice
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: invoiceId
 *         required: true
 *         schema: { type: string, pattern: '^[0-9a-fA-F]{24}$' }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/InvoiceStatusRequest' }
 *     responses:
 *       200: { description: Status transition recorded }
 *       409: { description: Transition not allowed }
 */
router.patch('/:invoiceId/status', authenticate, validate(invoiceIdSchema, 'params'), validate(statusTransitionSchema), asyncHandler(async (req, res) => {
  const result = await InvoiceService.transitionStatus(
    req.params.invoiceId, req.user._id, req.user._id, req.body.status, req.body.reason
  );
  return sendServiceResponse(res, result);
}));

/**
 * @swagger
 * /api/invoice/{invoiceId}:
 *   delete:
 *     tags: [Invoices]
 *     summary: Archive an invoice
 *     description: Soft archives the invoice. Invoice data is retained for accounting history.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: invoiceId
 *         required: true
 *         schema: { type: string, pattern: '^[0-9a-fA-F]{24}$' }
 *     responses:
 *       200: { description: Invoice archived }
 *       409: { description: Transition not allowed }
 */
router.delete('/:invoiceId', authenticate, validate(invoiceIdSchema, 'params'), asyncHandler(async (req, res) => {
  const result = await InvoiceService.transitionStatus(
    req.params.invoiceId, req.user._id, req.user._id, 'archived', 'Archived by account owner'
  );
  return sendServiceResponse(res, result);
}));

/**
 * @swagger
 * /api/invoice/send:
 *   post:
 *     tags:
 *       - Invoices
 *     summary: Send an invoice by email
 *     description: Generates a PDF of the invoice and sends it to the customer's email address along with a payment link.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         required: true
 *         schema:
 *           type: string
 *           minLength: 8
 *           maxLength: 128
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/InvoiceSendRequest'
 *           example:
 *             payment: "64a1b2c3d4e5f6a7b8c9d0e4"
 *     responses:
 *       200:
 *         description: Invoice sent successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SuccessResponse'
 *       401:
 *         $ref: '#/components/responses/UnauthorizedError'
 *       404:
 *         description: Invoice or payment not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       500:
 *         $ref: '#/components/responses/ServerError'
 */
router.post('/send', authenticate, invoiceSendRateLimiter, validate(sendSchema), asyncHandler(async (req, res) => {
  const key = readIdempotencyKey(req, res);
  if (!key) return;
  const payload = { payment: req.body.payment };
  const result = await IdempotencyService.execute({
    tenantId: req.user._id,
    operation: 'invoice.send',
    key,
    payload,
    handler: () => InvoiceService.sendByEmail(req.body.payment, req.user, key),
  });
  return sendServiceResponse(res, result);
}));

/**
 * @swagger
 * /api/invoice/statistics:
 *   get:
 *     tags:
 *       - Invoices
 *     summary: Get invoice statistics
 *     description: Returns aggregated statistics about the authenticated merchant's invoices (totals, outstanding amounts, etc.).
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Statistics retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         total:
 *                           type: integer
 *                           example: 15
 *                         totalAmount:
 *                           type: number
 *                           example: 4275.00
 *       401:
 *         $ref: '#/components/responses/UnauthorizedError'
 *       500:
 *         $ref: '#/components/responses/ServerError'
 */
module.exports = router;
