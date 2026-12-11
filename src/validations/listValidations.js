const Joi = require('joi');
const MAX_LIST_PAGE = 10000;
const MAX_LIST_SKIP = 1000000;

const paginationFields = {
  page: Joi.number().integer().min(1).max(MAX_LIST_PAGE).optional(),
  limit: Joi.number().integer().min(1).max(100).default(50),
  skip: Joi.number().integer().min(0).max(MAX_LIST_SKIP).optional(),
  search: Joi.string().trim().max(100).allow('').optional(),
  sortBy: Joi.string().trim().max(32).optional(),
  sortOrder: Joi.string().valid('asc', 'desc').optional(),
};

const customerListQuerySchema = Joi.object({
  ...paginationFields,
  sortBy: Joi.string().valid('name', 'email', 'phone', 'number_invoices', 'total', 'createdAt').optional(),
  sort: Joi.string().valid(
    'name', '-name', 'email', '-email', 'phone', '-phone',
    'number_invoices', '-number_invoices', 'total', '-total', 'createdAt', '-createdAt',
  ).optional(),
}).unknown(false);

const itemListQuerySchema = Joi.object({
  ...paginationFields,
  sortBy: Joi.string().valid('name', 'price', 'createdAt').optional(),
  sort: Joi.string().valid('name', '-name', 'price', '-price', 'createdAt', '-createdAt').optional(),
}).unknown(false);

const itemSearchQuerySchema = Joi.object({
  q: Joi.string().trim().min(1).max(100).required(),
  limit: Joi.number().integer().min(1).max(100).default(20),
  skip: paginationFields.skip,
  page: paginationFields.page,
  sortBy: Joi.string().valid('name', 'price', 'createdAt').optional(),
  sortOrder: paginationFields.sortOrder,
  sort: Joi.string().valid('name', '-name', 'price', '-price', 'createdAt', '-createdAt').optional(),
}).unknown(false);

const resolveListOptions = (query, defaultSortBy) => {
  const limit = query.limit ?? 50;
  const page = query.page ?? (query.skip === undefined ? 1 : Math.floor(query.skip / limit) + 1);
  const skip = query.page === undefined ? (query.skip ?? 0) : (page - 1) * limit;
  const legacySort = query.sort;
  const sortBy = query.sortBy ?? (legacySort ? legacySort.replace(/^-/, '') : defaultSortBy);
  const sortOrder = query.sortOrder ?? (legacySort?.startsWith('-') ? 'desc' : 'asc');

  return {
    page,
    limit,
    skip,
    maxNextSkip: query.page === undefined
      ? MAX_LIST_SKIP
      : Math.min(MAX_LIST_SKIP, (MAX_LIST_PAGE - 1) * limit),
    search: query.search,
    sortBy,
    sortOrder,
  };
};

const createPaginationMetadata = ({ page, limit, skip, total, maxNextSkip = Infinity }) => {
  const totalPages = Math.ceil(total / limit);
  const hasNextPage = skip + limit < total && skip + limit <= maxNextSkip;
  const hasPreviousPage = skip > 0;

  return {
    page,
    limit,
    skip,
    total,
    totalItems: total,
    totalPages,
    hasNextPage,
    hasPreviousPage,
    hasMore: hasNextPage,
  };
};

module.exports = {
  customerListQuerySchema,
  itemListQuerySchema,
  itemSearchQuerySchema,
  resolveListOptions,
  createPaginationMetadata,
};
