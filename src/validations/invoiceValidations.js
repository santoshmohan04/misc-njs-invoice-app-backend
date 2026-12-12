const Joi = require('joi');

const objectIdPattern = /^[0-9a-fA-F]{24}$/;
const MAX_INVOICE_SKIP = 10000;
const MAX_INVOICE_PAGE = 10000;

const invoiceFields = {
  customer: Joi.string().pattern(objectIdPattern).message('Invalid ObjectId for customer').required(),
  issued: Joi.date().iso().required(),
  due: Joi.date().iso().required(),
  items: Joi.array().items(
    Joi.object({
      item: Joi.string().pattern(objectIdPattern).message('Invalid ObjectId for item').required(),
      quantity: Joi.number().integer().min(1).max(1000000).required(),
      lineId: Joi.string().pattern(objectIdPattern).optional(),
      clientLineKey: Joi.string().min(8).max(128).pattern(/^[A-Za-z0-9._:-]+$/).optional(),
      subtotal: Joi.alternatives().try(
        Joi.number().min(0).max(1000000000000),
        Joi.string().max(32).pattern(/^\d+(\.\d+)?$/)
      ).optional(),
    }).unknown(false)
  ).min(1).max(200).required(),
  subtotal: Joi.alternatives().try(Joi.number().min(0).max(1000000000000), Joi.string().max(32).pattern(/^\d+(\.\d+)?$/)).optional(),
  discount: Joi.alternatives().try(Joi.number().min(0).max(1000000000000), Joi.string().max(32).pattern(/^\d+(\.\d+)?$/)).default('0'),
  total: Joi.alternatives().try(Joi.number().min(0).max(1000000000000), Joi.string().max(32).pattern(/^\d+(\.\d+)?$/)).optional(),
};

// Legacy number/payment fields remain accepted during client migration, but
// are deliberately ignored by the controller and can no longer set invoice
// identity or payment relationships.
const legacyFields = {
  number: Joi.string().trim().max(64).optional(),
  payment: Joi.string().pattern(objectIdPattern).message('Invalid ObjectId for payment').allow(null, '').optional(),
};

const createSchema = Joi.object({ ...invoiceFields, ...legacyFields }).unknown(false);
const exactDiscount = Joi.alternatives().try(
  Joi.string().max(32).pattern(/^\d+(\.\d+)?$/),
  Joi.number().min(0).max(1000000000000)
).default('0');
const updateSchema = Joi.object({
  ...invoiceFields,
  discount: exactDiscount,
  ...legacyFields,
}).unknown(false);
const editSchema = Joi.object({
  ...invoiceFields,
  ...legacyFields,
  invoiceId: Joi.string().pattern(objectIdPattern).message('Invalid ObjectId for invoice').optional(),
  discount: Joi.when('invoiceId', { is: Joi.exist(), then: exactDiscount, otherwise: invoiceFields.discount }),
}).unknown(false);

const invoiceIdSchema = Joi.object({
  invoiceId: Joi.string().pattern(objectIdPattern).message('Invalid ObjectId for invoice').required(),
}).unknown(false);

const sendSchema = Joi.object({
  payment: Joi.string().pattern(objectIdPattern).message('Invalid ObjectId for payment').required(),
}).unknown(false);

const idempotencyKeySchema = Joi.string()
  .trim()
  .min(8)
  .max(128)
  .pattern(/^[A-Za-z0-9._:-]+$/)
  .required();

const listQuerySchema = Joi.object({
  page: Joi.number().integer().min(1).max(MAX_INVOICE_PAGE).optional(),
  limit: Joi.number().integer().min(1).max(100).default(25),
  skip: Joi.number().integer().min(0).max(MAX_INVOICE_SKIP).default(0),
  search: Joi.string().trim().max(100).allow(''),
  status: Joi.string().valid('draft', 'issued', 'paid', 'void', 'archived'),
  startDate: Joi.date().iso(),
  endDate: Joi.date().iso(),
  sortBy: Joi.string().valid('createdAt', 'issued', 'due', 'number', 'total').default('createdAt'),
  sortOrder: Joi.string().valid('asc', 'desc').default('desc'),
}).custom((query, helpers) => {
  query.usesPage = query.page !== undefined;
  if (query.page !== undefined) {
    query.skip = (query.page - 1) * query.limit;
    if (query.skip > MAX_INVOICE_SKIP) return helpers.error('any.invalid');
  }
  query.page = query.page ?? Math.floor(query.skip / query.limit) + 1;
  const end = query.endDate || new Date();
  const start = query.startDate || new Date(end.getTime() - 366 * 24 * 60 * 60 * 1000);
  if (start > end || end - start > 366 * 24 * 60 * 60 * 1000) {
    return helpers.error('any.invalid');
  }
  return query;
});

const statusTransitionSchema = Joi.object({
  status: Joi.string().valid('issued', 'void', 'archived').required(),
  reason: Joi.string().trim().max(500).allow('').default(''),
}).unknown(false);

module.exports = {
  createSchema,
  updateSchema,
  editSchema,
  invoiceIdSchema,
  sendSchema,
  idempotencyKeySchema,
  listQuerySchema,
  statusTransitionSchema,
  MAX_INVOICE_SKIP,
  MAX_INVOICE_PAGE,
};
