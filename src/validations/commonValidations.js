const Joi = require('joi');

const objectIdSchema = Joi.string().pattern(/^[0-9a-fA-F]{24}$/).message('Invalid ObjectId format');
const idParamSchema = Joi.object({
  id: objectIdSchema.required(),
}).unknown(false);

const paginationSchema = Joi.object({
  limit: Joi.number().integer().min(1).max(200).default(50),
  skip: Joi.number().integer().min(0).default(0),
});

const sortSchema = Joi.object({
  sort: Joi.string().trim().max(120).default('-createdAt'),
});

const dateFilterSchema = Joi.object({
  startDate: Joi.date().iso().optional(),
  endDate: Joi.date().iso().optional(),
}).custom((filters, helpers) => {
  const end = filters.endDate || new Date();
  const start = filters.startDate || new Date(end.getTime() - 366 * 24 * 60 * 60 * 1000);
  if (start > end || end - start > 366 * 24 * 60 * 60 * 1000) return helpers.error('any.invalid');
  return filters;
});

const reportQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(10),
  skip: Joi.number().integer().min(0).max(10000).default(0),
  startDate: Joi.date().iso().optional(),
  endDate: Joi.date().iso().optional(),
}).custom((filters, helpers) => {
  const end = filters.endDate || new Date();
  const start = filters.startDate || new Date(end.getTime() - 366 * 24 * 60 * 60 * 1000);
  if (start > end || end - start > 366 * 24 * 60 * 60 * 1000) {
    return helpers.error('any.invalid');
  }
  return filters;
});

module.exports = {
  objectIdSchema,
  idParamSchema,
  paginationSchema,
  sortSchema,
  dateFilterSchema,
  reportQuerySchema,
};
