const Joi = require('joi');

const objectIdPattern = /^[0-9a-fA-F]{24}$/;

const invoiceFields = {
  customer: Joi.string().pattern(objectIdPattern).message('Invalid ObjectId for customer').required(),
  issued: Joi.date().iso().required(),
  due: Joi.date().iso().required(),
  items: Joi.array().items(
    Joi.object({
      item: Joi.string().pattern(objectIdPattern).message('Invalid ObjectId for item').required(),
      quantity: Joi.number().integer().min(0).max(1000000).required(),
      subtotal: Joi.number().min(0).max(1000000000000).required(),
    }).unknown(false)
  ).min(1).max(200).required(),
  subtotal: Joi.number().min(0).max(1000000000000).required(),
  discount: Joi.number().min(0).max(1000000000000).required(),
  total: Joi.number().min(0).max(1000000000000).required(),
};

// Legacy number/payment fields remain accepted during client migration, but
// are deliberately ignored by the controller and can no longer set invoice
// identity or payment relationships.
const legacyFields = {
  number: Joi.string().trim().max(64).optional(),
  payment: Joi.string().pattern(objectIdPattern).message('Invalid ObjectId for payment').allow(null, '').optional(),
};

const createSchema = Joi.object({ ...invoiceFields, ...legacyFields }).unknown(false);
const updateSchema = Joi.object({ ...invoiceFields, ...legacyFields }).unknown(false);
const editSchema = Joi.object({
  ...invoiceFields,
  ...legacyFields,
  invoiceId: Joi.string().pattern(objectIdPattern).message('Invalid ObjectId for invoice').optional(),
}).unknown(false);

const invoiceIdSchema = Joi.object({
  invoiceId: Joi.string().pattern(objectIdPattern).message('Invalid ObjectId for invoice').required(),
}).unknown(false);

const sendSchema = Joi.object({
  payment: Joi.string().pattern(objectIdPattern).message('Invalid ObjectId for payment').required(),
}).unknown(false);

module.exports = {
  createSchema,
  updateSchema,
  editSchema,
  invoiceIdSchema,
  sendSchema,
};
