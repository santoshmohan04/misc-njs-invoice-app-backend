/**
 * Payment Service
 * Handles all business logic related to payments
 */

const paymentRepository = require('../repositories/paymentRepository');
const { createSuccessResponse, createErrorResponse } = require('../helpers/responseHelper');
const Logger = require('../utils/logger');
const AuditService = require('./auditService');
const { getCurrencyPrecision, toMinorUnits } = require('../utils/money');
const { PaymentSettlementService, SettlementError } = require('./paymentSettlementService');
const { idempotencyKeySchema } = require('../validations/invoiceValidations');

const settlementError = (error) => {
  if (error instanceof SettlementError) {
    return createErrorResponse(error.message, error.statusCode, { code: error.code });
  }
  if (error.code === 20 || /Transaction numbers are only allowed|replica set/i.test(error.message)) {
    return createErrorResponse('Payment settlement requires MongoDB transactions', 503, { code: 'TRANSACTIONS_REQUIRED' });
  }
  return createErrorResponse('Payment accounting failed', 503, { code: 'PAYMENT_ACCOUNTING_FAILED' });
};

class PaymentService {
  /**
   * Create a new payment
   * @param {Object} paymentData - Payment data
   * @param {string} merchantId - Merchant ID
   * @returns {Promise<Object>} Payment creation result
   */
  static async create(paymentData, merchantId, idempotencyKey) {
    try {
      Logger.info('Payment creation attempt', { merchantId, invoiceId: paymentData.invoice });
      const { error: keyError, value: key } = idempotencyKeySchema.validate(idempotencyKey);
      if (keyError) {
        return createErrorResponse('A valid Idempotency-Key header is required', 400, { code: 'INVALID_IDEMPOTENCY_KEY' });
      }
      const payment = await PaymentSettlementService.create(paymentData, merchantId, key);

      await AuditService.log({
        actorId: merchantId,
        action: 'payment.create',
        entityType: 'payment',
        entityId: payment._id.toString(),
        metadata: { invoiceId: paymentData.invoice, amount: paymentData.amount },
      });

      Logger.info('Payment created successfully', { paymentId: payment._id, merchantId });

      return createSuccessResponse({ payment }, 'Payment created successfully');

    } catch (error) {
      Logger.error('Payment creation failed', {
        error: error.message,
        merchantId,
        paymentData
      });
      return settlementError(error);
    }
  }

  /**
   * Get all payments for merchant
   * @param {string} merchantId - Merchant ID
   * @param {Object} options - Query options
   * @returns {Promise<Object>} Payments result
   */
  static async getAll(merchantId, options = {}) {
    try {
      Logger.info('Get all payments attempt', { merchantId });

      const payments = await paymentRepository.findByMerchant(merchantId, options);

      Logger.info('Payments retrieved successfully', { merchantId, count: payments.length });

      return createSuccessResponse({ payments }, 'Payments retrieved successfully');

    } catch (error) {
      Logger.error('Get all payments failed', { error: error.message, merchantId });
      return createErrorResponse('Failed to retrieve payments', 500);
    }
  }

  /**
   * Get payment by ID
   * @param {string} paymentId - Payment ID
   * @param {string} merchantId - Merchant ID
   * @returns {Promise<Object>} Payment result
   */
  static async getById(paymentId, merchantId) {
    try {
      Logger.info('Get payment by ID attempt', { paymentId, merchantId });

      const payment = await paymentRepository.findOne({
        _id: paymentId,
        merchant: merchantId
      }, { populate: ['invoice'] });

      if (!payment) {
        return createErrorResponse('Payment not found', 404);
      }

      Logger.info('Payment retrieved successfully', { paymentId, merchantId });

      return createSuccessResponse({ payment }, 'Payment retrieved successfully');

    } catch (error) {
      Logger.error('Get payment by ID failed', { error: error.message, paymentId, merchantId });
      return createErrorResponse('Failed to retrieve payment', 500);
    }
  }

  /**
   * Update payment status
   * @param {string} paymentId - Payment ID
   * @param {string} status - New status
   * @param {string} merchantId - Merchant ID
   * @returns {Promise<Object>} Update result
   */
  static async updateStatus(paymentId, status, merchantId, expectedVersion) {
    try {
      Logger.info('Payment status update attempt', { paymentId, merchantId, status });

      // Validate status
      const validStatuses = ['pending', 'completed', 'failed', 'cancelled'];
      if (!validStatuses.includes(status)) {
        return createErrorResponse('Invalid payment status', 400);
      }
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
        return createErrorResponse('A valid expectedVersion is required', 400, { code: 'INVALID_STATUS_VERSION' });
      }

      const updatedPayment = await PaymentSettlementService.updateStatus(paymentId, status, merchantId, expectedVersion);

      await AuditService.log({
        actorId: merchantId,
        action: 'payment.update_status',
        entityType: 'payment',
        entityId: paymentId,
        metadata: { status },
      });

      Logger.info('Payment status updated successfully', { paymentId, merchantId, status });

      return createSuccessResponse({ payment: updatedPayment }, 'Payment status updated successfully');

    } catch (error) {
      Logger.error('Payment status update failed', {
        error: error.message,
        paymentId,
        merchantId,
        status
      });
      return settlementError(error);
    }
  }

  /**
   * Process payment (integrate with Stripe)
   * @param {string} paymentId - Payment ID
   * @param {Object} paymentMethod - Payment method details
   * @param {string} merchantId - Merchant ID
   * @returns {Promise<Object>} Payment processing result
   */
  static async processPayment(paymentId, paymentMethod, merchantId) {
    try {
      Logger.info('Payment processing attempt', { paymentId, merchantId });

      // Get payment details
      const payment = await paymentRepository.findOne({
        _id: paymentId,
        merchant: merchantId
      }, { populate: ['invoice'] });

      if (!payment) {
        return createErrorResponse('Payment not found', 404);
      }

      if (payment.invoice?.status && payment.invoice.status !== 'issued') {
        return createErrorResponse('Only issued invoices can be paid', 409, { code: 'INVOICE_NOT_ISSUED' });
      }

      if (payment.status === 'completed') {
        return createErrorResponse('Payment already completed', 400);
      }

      const precision = getCurrencyPrecision(String(payment.currency || 'USD').toUpperCase());
      const amountMinor = toMinorUnits(payment.amount, precision, 'payment amount');
      if (amountMinor > BigInt(Number.MAX_SAFE_INTEGER)) {
        return createErrorResponse('Payment amount exceeds the supported provider range', 400);
      }
      return createErrorResponse('Provider processing is unavailable until payment reservation is supported', 503, { code: 'PROVIDER_PROCESSING_UNAVAILABLE' });

    } catch (error) {
      Logger.error('Payment processing failed', {
        error: error.message,
        paymentId,
        merchantId
      });

      return createErrorResponse('Payment processing failed', 500);
    }
  }

  /**
   * Get payment statistics for merchant
   * @param {string} merchantId - Merchant ID
   * @returns {Promise<Object>} Statistics result
   */
  static async getStatistics(merchantId) {
    try {
      Logger.info('Get payment statistics attempt', { merchantId });

      const stats = await paymentRepository.getStatistics(merchantId);

      Logger.info('Payment statistics retrieved', { merchantId, stats });

      return createSuccessResponse(stats, 'Payment statistics retrieved successfully');

    } catch (error) {
      Logger.error('Get payment statistics failed', { error: error.message, merchantId });
      if (error.code === 'ACCOUNTING_RECONCILIATION_REQUIRED') {
        return createErrorResponse(error.message, 409, { code: error.code });
      }
      return createErrorResponse('Failed to retrieve statistics', 500);
    }
  }

  /**
   * Get payments by status
   * @param {string} status - Payment status
   * @param {string} merchantId - Merchant ID
   * @param {Object} options - Query options
   * @returns {Promise<Object>} Payments result
   */
  static async getByStatus(status, merchantId, options = {}) {
    try {
      Logger.info('Get payments by status attempt', { merchantId, status });

      const payments = await paymentRepository.findByStatus(status, merchantId, options);

      Logger.info('Payments by status retrieved', { merchantId, status, count: payments.length });

      return createSuccessResponse({ payments }, 'Payments retrieved successfully');

    } catch (error) {
      Logger.error('Get payments by status failed', { error: error.message, merchantId, status });
      return createErrorResponse('Failed to retrieve payments', 500);
    }
  }
}

module.exports = PaymentService;
