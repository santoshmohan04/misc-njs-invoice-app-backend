/**
 * Payment Controller
 * Thin controllers that delegate business logic to services
 */

const express = require('express');
const router = express.Router();

// Services
const PaymentService = require('../services/paymentService');

// Middlewares
const { authenticate } = require('../middlewares/authenticate');
const validate = require('../middlewares/validate');
const asyncHandler = require('../helpers/asyncHandler');

// Validation schemas
const {
  createSchema,
  processSchema,
  updateStatusSchema,
  paymentStatusParamSchema,
  paymentListQuerySchema,
  paymentStatusListQuerySchema,
} = require('../validations/paymentValidations');
const { idParamSchema } = require('../validations/commonValidations');

// Response helpers
const { sendSuccess, sendError } = require('../helpers/responseHelper');

/**
 * @swagger
 * /api/payment/create:
 *   post:
 *     tags:
 *       - Payments
 *     summary: Create a payment record
 *     description: Creates a pending card payment or records a merchant-entered manual payment. Amount must be a decimal string; provider charging is unavailable.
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
 *           pattern: '^[A-Za-z0-9._:-]+$'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PaymentCreateRequest'
 *           example:
 *             invoice: "64a1b2c3d4e5f6a7b8c9d0e5"
 *             amount: "285.00"
 *             currency: USD
 *             method: card
 *             status: pending
 *     responses:
 *       201:
 *         description: Payment created successfully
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
 *                         payment:
 *                           $ref: '#/components/schemas/Payment'
 *       400:
 *         description: Request validation failed or Idempotency-Key is missing or invalid
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - $ref: '#/components/schemas/ValidationErrorResponse'
 *                 - $ref: '#/components/schemas/ErrorResponse'
 *       401:
 *         $ref: '#/components/responses/UnauthorizedError'
 *       409:
 *         description: Idempotency conflict, overpayment or accounting reconciliation required
 *       503:
 *         description: Transaction-capable MongoDB required or accounting unavailable
 *       500:
 *         $ref: '#/components/responses/ServerError'
 */
router.post('/create', authenticate, validate(createSchema), asyncHandler(async (req, res) => {
  const paymentData = {
    invoice: req.body.invoice,
    amount: req.body.amount,
    currency: req.body.currency,
    method: req.body.method,
    status: req.body.status || 'pending',
  };

  const result = await PaymentService.create(paymentData, req.user._id, req.get('Idempotency-Key'));

  if (!result.success) {
    return sendError(res, result.message, result.statusCode, result.errors);
  }

  sendSuccess(res, result.data, result.message, 201);
}));

/**
 * @swagger
 * /api/payment/all:
 *   get:
 *     tags:
 *       - Payments
 *     summary: Get all payments
 *     description: Returns a paginated list of payment records for the authenticated merchant. Supports an optional status filter.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/limitParam'
 *       - $ref: '#/components/parameters/skipParam'
 *       - $ref: '#/components/parameters/sortParam'
 *       - $ref: '#/components/parameters/paymentPageParam'
 *       - $ref: '#/components/parameters/paymentStatusParam'
 *       - $ref: '#/components/parameters/paymentSortByParam'
 *       - $ref: '#/components/parameters/paymentSortOrderParam'
 *     responses:
 *       200:
 *         description: Paginated payments retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       allOf:
 *                         - $ref: '#/components/schemas/PaymentPage'
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       401:
 *         $ref: '#/components/responses/UnauthorizedError'
 *       500:
 *         $ref: '#/components/responses/ServerError'
 */
router.get('/all', authenticate, validate(paymentListQuerySchema, 'query'), asyncHandler(async (req, res) => {
  const result = await PaymentService.getAll(req.user._id, req.query);

  if (!result.success) {
    return sendError(res, result.message, result.statusCode, result.errors);
  }

  sendSuccess(res, result.data, result.message);
}));

/**
 * @swagger
 * /api/payment/{id}:
 *   get:
 *     tags:
 *       - Payments
 *     summary: Get a payment by ID
 *     description: Returns a single payment record owned by the authenticated merchant.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/mongoIdParam'
 *     responses:
 *       200:
 *         description: Payment retrieved successfully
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
 *                         payment:
 *                           $ref: '#/components/schemas/Payment'
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       401:
 *         $ref: '#/components/responses/UnauthorizedError'
 *       404:
 *         $ref: '#/components/responses/NotFoundError'
 *       500:
 *         $ref: '#/components/responses/ServerError'
 */
router.get('/:id', authenticate, validate(idParamSchema, 'params'), asyncHandler(async (req, res) => {
  const result = await PaymentService.getById(req.params.id, req.user._id);

  if (!result.success) {
    return sendError(res, result.message, result.statusCode, result.errors);
  }

  sendSuccess(res, result.data, result.message);
}));

/**
 * @swagger
 * /api/payment/{id}/status:
 *   put:
 *     tags:
 *       - Payments
 *     summary: Update payment status
 *     description: Requires the current statusVersion as expectedVersion. Manual methods may be completed or reversed by the merchant; card payment status is controlled only by verified provider events. Reversing a completed manual payment requires a reason.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/mongoIdParam'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PaymentStatusUpdateRequest'
 *           example:
 *             status: completed
 *             expectedVersion: 0
 *     responses:
 *       200:
 *         description: Payment status updated successfully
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
 *                         payment:
 *                           $ref: '#/components/schemas/Payment'
 *       400:
 *         description: Invalid request or a required reversal reason is missing
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       401:
 *         $ref: '#/components/responses/UnauthorizedError'
 *       404:
 *         $ref: '#/components/responses/NotFoundError'
 *       409:
 *         description: Stale status version, overpayment or accounting reconciliation required
 *       503:
 *         description: Transaction-capable MongoDB required or accounting unavailable
 *       500:
 *         $ref: '#/components/responses/ServerError'
 */
router.put('/:id/status', authenticate, validate(idParamSchema, 'params'), validate(updateStatusSchema), asyncHandler(async (req, res) => {
  const { status, expectedVersion, reason } = req.body;
  const result = await PaymentService.updateStatus(req.params.id, status, req.user._id, expectedVersion, reason);

  if (!result.success) {
    return sendError(res, result.message, result.statusCode, result.errors);
  }

  sendSuccess(res, result.data, result.message);
}));

/**
 * @swagger
 * /api/payment/{id}/process:
 *   post:
 *     tags:
 *       - Payments
 *     summary: Provider processing is unavailable
 *     description: An otherwise valid pending payment returns 503; no provider charge is made.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/mongoIdParam'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PaymentProcessRequest'
 *           example:
 *             paymentMethodId: pm_1OqFCd2eZvKYlo2C4XXXXX
 *             type: card
 *     responses:
 *       503:
 *         description: Provider processing is unavailable
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       401:
 *         $ref: '#/components/responses/UnauthorizedError'
 *       404:
 *         $ref: '#/components/responses/NotFoundError'
 *       500:
 *         $ref: '#/components/responses/ServerError'
 */
router.post('/:id/process', authenticate, validate(idParamSchema, 'params'), validate(processSchema), asyncHandler(async (req, res) => {
  const paymentMethod = {
    id: req.body.paymentMethodId,
    type: req.body.type || 'card'
  };

  const result = await PaymentService.processPayment(req.params.id, paymentMethod, req.user._id);

  if (!result.success) {
    return sendError(res, result.message, result.statusCode, result.errors);
  }

  sendSuccess(res, result.data, result.message);
}));

/**
 * @swagger
 * /api/payment/statistics/overview:
 *   get:
 *     tags:
 *       - Payments
 *     summary: Get payment statistics
 *     description: Returns aggregated payment statistics (total collected, pending, failed, etc.) for the authenticated merchant.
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
 *                           example: 30
 *                         totalAmount:
 *                           type: number
 *                           example: 8550.00
 *       401:
 *         $ref: '#/components/responses/UnauthorizedError'
 *       500:
 *         $ref: '#/components/responses/ServerError'
 */
router.get('/statistics/overview', authenticate, asyncHandler(async (req, res) => {
  const result = await PaymentService.getStatistics(req.user._id);

  if (!result.success) {
    return sendError(res, result.message, result.statusCode, result.errors);
  }

  sendSuccess(res, result.data, result.message);
}));

/**
 * @swagger
 * /api/payment/status/{status}:
 *   get:
 *     tags:
 *       - Payments
 *     summary: Get payments by status
 *     description: Returns paginated payment records filtered by the given status for the authenticated merchant.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: status
 *         required: true
 *         schema:
 *           type: string
 *           enum: [pending, completed, failed, cancelled]
 *         description: Payment status to filter by
 *         example: pending
 *       - $ref: '#/components/parameters/limitParam'
 *       - $ref: '#/components/parameters/skipParam'
 *       - $ref: '#/components/parameters/sortParam'
 *       - $ref: '#/components/parameters/paymentPageParam'
 *       - $ref: '#/components/parameters/paymentSortByParam'
 *       - $ref: '#/components/parameters/paymentSortOrderParam'
 *     responses:
 *       200:
 *         description: Paginated payments retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       allOf:
 *                         - $ref: '#/components/schemas/PaymentPage'
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       401:
 *         $ref: '#/components/responses/UnauthorizedError'
 *       500:
 *         $ref: '#/components/responses/ServerError'
 */
router.get(
  '/status/:status',
  authenticate,
  validate(paymentStatusParamSchema, 'params'),
  validate(paymentStatusListQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
  const result = await PaymentService.getByStatus(req.params.status, req.user._id, req.query);

  if (!result.success) {
    return sendError(res, result.message, result.statusCode, result.errors);
  }

  sendSuccess(res, result.data, result.message);
  })
);

module.exports = router;