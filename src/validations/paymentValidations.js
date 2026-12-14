const Joi = require('joi');

/**
 * Payment validation schemas
 */

const PAYMENT_STATUSES = ['pending', 'completed', 'failed', 'cancelled'];
const PAYMENT_METHODS = ['card', 'bank_transfer', 'cash', 'check'];
const PAYMENT_SORT_FIELDS = ['createdAt', 'updatedAt', 'amount', 'paid_on', 'status'];
const MAX_PAYMENT_SKIP = 10000;

// Create payment schema
const createSchema = Joi.object({
  invoice: Joi.string().trim().length(24).hex().required()
    .messages({
      'string.empty': 'Invoice ID is required',
      'string.length': 'Invoice ID must be a valid ObjectId',
      'string.hex': 'Invoice ID must be a valid ObjectId'
    }),

  amount: Joi.string().max(32).pattern(/^\d+(?:\.\d+)?$/).required()
    .messages({
      'string.base': 'Amount must be a decimal string',
      'string.pattern.base': 'Amount must be a non-negative decimal string'
    }),

  currency: Joi.string().trim().length(3).uppercase().optional()
    .messages({
      'string.length': 'Currency must be exactly 3 characters',
      'string.uppercase': 'Currency must be uppercase'
    }),

  method: Joi.string().trim().valid(...PAYMENT_METHODS).default('card')
    .messages({
      'any.only': 'Payment method must be one of: card, bank_transfer, cash, check'
    }),

  status: Joi.string().trim().valid(...PAYMENT_STATUSES).default('pending')
    .messages({
      'any.only': 'Status must be one of: pending, completed, failed, cancelled',
    })
}).custom((value, helpers) => {
  if (value.method === 'card' && value.status !== 'pending') {
    return helpers.error('payment.providerStatus');
  }
  return value;
}).messages({
  'payment.providerStatus': 'Card payments must be created as pending and can only be settled by a verified provider event',
});

// Process payment schema (for Stripe integration)
const processSchema = Joi.object({
  paymentMethodId: Joi.string().trim().required()
    .messages({
      'string.empty': 'Payment method ID is required'
    }),

  type: Joi.string().trim().valid('card', 'bank_account').default('card')
    .messages({
      'any.only': 'Payment type must be card or bank_account'
    })
});

// Update payment status schema
const updateStatusSchema = Joi.object({
  status: Joi.string().trim().valid(...PAYMENT_STATUSES).required()
    .messages({
      'any.only': 'Status must be one of: pending, completed, failed, cancelled',
      'string.empty': 'Status is required'
    }),
  expectedVersion: Joi.number().integer().min(0).max(Number.MAX_SAFE_INTEGER).required(),
  reason: Joi.string().trim().max(500).optional(),
});

const paymentStatusParamSchema = Joi.object({
  status: Joi.string().trim().valid(...PAYMENT_STATUSES).required(),
}).unknown(false);

const paymentListQuerySchema = Joi.object({
  page: Joi.number().integer().min(1).optional(),
  limit: Joi.number().integer().min(1).max(200).default(50),
  skip: Joi.number().integer().min(0).max(MAX_PAYMENT_SKIP).default(0),
  status: Joi.string().trim().valid(...PAYMENT_STATUSES).optional(),
  sort: Joi.string().trim().valid(
    ...PAYMENT_SORT_FIELDS,
    ...PAYMENT_SORT_FIELDS.map((field) => `-${field}`)
  ).optional(),
  sortBy: Joi.string().valid(...PAYMENT_SORT_FIELDS).optional(),
  sortOrder: Joi.string().valid('asc', 'desc').optional(),
}).custom((query, helpers) => {
  if (query.sort !== undefined && (query.sortBy !== undefined || query.sortOrder !== undefined)) {
    return helpers.error('payment.conflictingSort');
  }

  if (query.sort !== undefined) {
    query.sortOrder = query.sort.startsWith('-') ? 'desc' : 'asc';
    query.sortBy = query.sort.replace(/^-/, '');
  } else {
    query.sortBy = query.sortBy || 'createdAt';
    query.sortOrder = query.sortOrder || 'desc';
  }

  if (query.page !== undefined) {
    query.skip = (query.page - 1) * query.limit;
    if (query.skip > MAX_PAYMENT_SKIP) return helpers.error('payment.offsetTooLarge');
  } else {
    query.page = Math.floor(query.skip / query.limit) + 1;
  }

  return query;
}).unknown(false).messages({
  'payment.conflictingSort': 'Use either sort or sortBy/sortOrder, not both',
  'payment.offsetTooLarge': `Requested page exceeds the maximum offset of ${MAX_PAYMENT_SKIP}`,
});
const paymentStatusListQuerySchema = paymentListQuerySchema.fork(
  ['status'],
  (schema) => schema.forbidden()
);

// Legacy schemas for backward compatibility
const newPaymentSchema = createSchema;
const processPaymentSchema = processSchema;

module.exports = {
  createSchema,
  processSchema,
  updateStatusSchema,
  paymentStatusParamSchema,
  paymentListQuerySchema,
  paymentStatusListQuerySchema,
  PAYMENT_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_SORT_FIELDS,
  MAX_PAYMENT_SKIP,
  newPaymentSchema, // Keep for backward compatibility
  processPaymentSchema // Keep for backward compatibility
};
