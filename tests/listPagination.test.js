jest.mock('../src/middlewares/authenticate', () => ({
  authenticate: (req, _res, next) => {
    req.user = { _id: '64a1b2c3d4e5f6a7b8c9d001' };
    next();
  },
}));

jest.mock('../src/services/customerService', () => ({ getAll: jest.fn() }));
jest.mock('../src/services/itemService', () => ({
  getAll: jest.fn(),
  search: jest.fn(),
}));
jest.mock('../src/services/invoiceService', () => ({ getAll: jest.fn() }));

jest.mock('../models/customer', () => ({
  Customer: {
    collection: { name: 'customers' },
    find: jest.fn(),
    countDocuments: jest.fn(),
  },
}));
jest.mock('../models/item', () => ({
  Item: {
    find: jest.fn(),
    countDocuments: jest.fn(),
  },
}));
jest.mock('../models/invoice', () => ({
  Invoice: {
    aggregate: jest.fn(),
    find: jest.fn(),
  },
}));
jest.mock('../models/invoiceCounter', () => ({ InvoiceCounter: {} }));
jest.mock('../models/invoiceDelivery', () => ({
  InvoiceDelivery: { aggregate: jest.fn() },
}));

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const customerController = require('../src/controllers/customerController');
const itemController = require('../src/controllers/itemController');
const invoiceController = require('../src/controllers/invoiceController');
const customerService = require('../src/services/customerService');
const itemService = require('../src/services/itemService');
const invoiceService = require('../src/services/invoiceService');
const customerModel = require('../models/customer').Customer;
const itemModel = require('../models/item').Item;
const invoiceModel = require('../models/invoice').Invoice;
const { InvoiceDelivery } = require('../models/invoiceDelivery');
const customerRepository = require('../src/repositories/customerRepository');
const itemRepository = require('../src/repositories/itemRepository');
const invoiceRepository = require('../src/repositories/invoiceRepository');
const {
  customerListQuerySchema,
  itemListQuerySchema,
  resolveListOptions,
  createPaginationMetadata,
} = require('../src/validations/listValidations');
const { listQuerySchema, MAX_INVOICE_SKIP, MAX_INVOICE_PAGE } = require('../src/validations/invoiceValidations');

const app = express();
app.use(express.json());
app.use('/customer', customerController);
app.use('/item', itemController);
app.use('/invoice', invoiceController);

const merchantId = new mongoose.Types.ObjectId('64a1b2c3d4e5f6a7b8c9d001');
const makeFindQuery = (documents) => {
  const query = {
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockResolvedValue(documents),
  };
  return query;
};

describe('server-backed list pagination', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('normalizes page parameters and provides complete pagination metadata', () => {
    const { value, error } = customerListQuerySchema.validate({
      page: '3',
      limit: '20',
      search: '  Jane  ',
      sortBy: 'name',
      sortOrder: 'asc',
    });
    expect(error).toBeUndefined();
    expect(resolveListOptions(value, 'name')).toEqual({
      page: 3, limit: 20, skip: 40, maxNextSkip: 199980, search: 'Jane', sortBy: 'name', sortOrder: 'asc',
    });
    expect(createPaginationMetadata({ page: 3, limit: 20, skip: 40, total: 45 })).toEqual({
      page: 3, limit: 20, skip: 40, total: 45, totalItems: 45, totalPages: 3,
      hasNextPage: false, hasPreviousPage: true, hasMore: false,
    });
  });

  test('rejects invalid limits and unapproved sort fields', () => {
    expect(customerListQuerySchema.validate({ limit: '101' }).error).toBeDefined();
    expect(itemListQuerySchema.validate({ sortBy: 'merchant' }).error).toBeDefined();
    expect(customerListQuerySchema.validate({ sort: 'price' }).error).toBeDefined();
    expect(itemListQuerySchema.validate({ sort: 'total' }).error).toBeDefined();
  });

  test('validates request query and preserves legacy list array keys', async () => {
    customerService.getAll.mockResolvedValue({
      success: true,
      data: { customers: [], pagination: { page: 2, limit: 10, totalItems: 0 } },
      message: 'Customers retrieved',
    });

    const response = await request(app)
      .get('/customer/all?page=2&limit=10&search=%20Jane%20&sortBy=name&sortOrder=desc')
      .expect(200);

    expect(response.body.data.customers).toEqual([]);
    expect(customerService.getAll).toHaveBeenCalledWith(
      '64a1b2c3d4e5f6a7b8c9d001',
      { page: 2, limit: 10, skip: 10, maxNextSkip: 99990, search: 'Jane', sortBy: 'name', sortOrder: 'desc' },
    );
    await request(app).get('/customer/all?page=0&limit=101').expect(400);
    expect(customerService.getAll).toHaveBeenCalledTimes(1);
  });

  test('scopes customer and item database filters to one merchant and escapes search text', async () => {
    const customerQuery = makeFindQuery([{ _id: 'customer-1' }]);
    customerModel.find.mockReturnValue(customerQuery);
    customerModel.countDocuments.mockResolvedValue(11);
    const customerResult = await customerRepository.listForMerchant(merchantId, {
      page: 1, limit: 10, skip: 0, search: 'Acme.*', sortBy: 'name', sortOrder: 'asc',
    });

    expect(customerModel.find).toHaveBeenCalledWith(expect.objectContaining({
      merchant: merchantId,
      $or: expect.arrayContaining([
        { name: { $regex: 'Acme\\.\\*', $options: 'i' } },
      ]),
    }));
    expect(customerQuery.sort).toHaveBeenCalledWith({ name: 1, _id: 1 });
    expect(customerResult.total).toBe(11);

    const itemQuery = makeFindQuery([{ _id: 'item-1' }]);
    itemModel.find.mockReturnValue(itemQuery);
    itemModel.countDocuments.mockResolvedValue(1);
    await itemRepository.listForMerchant(merchantId, {
      page: 1, limit: 10, skip: 0, search: '[service]', sortBy: 'price', sortOrder: 'desc',
    });
    expect(itemModel.find).toHaveBeenCalledWith(expect.objectContaining({
      merchant: merchantId,
      $or: expect.arrayContaining([
        { name: { $regex: '\\[service\\]', $options: 'i' } },
      ]),
    }));
    expect(itemQuery.sort).toHaveBeenCalledWith({ price: -1, _id: -1 });
  });

  test('uses a merchant-scoped customer lookup for invoice search without a capped customer-ID list', async () => {
    const invoiceId = new mongoose.Types.ObjectId();
    const invoiceQuery = {
      select: jest.fn().mockReturnThis(),
      populate: jest.fn().mockReturnThis(),
      sort: jest.fn().mockResolvedValue([{ _id: invoiceId }]),
    };
    invoiceModel.aggregate.mockResolvedValue([{
      rows: [{ _id: invoiceId }],
      total: [{ total: 1 }],
    }]);
    invoiceModel.find.mockReturnValue(invoiceQuery);
    InvoiceDelivery.aggregate.mockResolvedValue([]);

    const result = await invoiceRepository.listForMerchant(merchantId, {
      limit: 10, skip: 0, search: 'INV.*', sortBy: 'createdAt', sortOrder: 'desc',
    });

    const pipeline = invoiceModel.aggregate.mock.calls[0][0];
    const lookup = pipeline.find((stage) => stage.$lookup)?.$lookup;
    expect(lookup.from).toBe('customers');
    expect(lookup.pipeline[0].$match).toEqual(expect.objectContaining({
      merchant: merchantId,
      $or: expect.arrayContaining([
        { name: { $regex: 'INV\\.\\*', $options: 'i' } },
      ]),
    }));
    expect(invoiceModel.find).toHaveBeenCalledWith({ _id: { $in: [invoiceId] }, merchant: merchantId });
    expect(result.total).toBe(1);
  });

  test('validates item list query parameters before dispatching', async () => {
    itemService.getAll.mockResolvedValue({
      success: true,
      data: { items: [], pagination: { page: 1, limit: 5, totalItems: 0 } },
      message: 'Items retrieved',
    });
    await request(app).get('/item/all?page=1&limit=5&sortBy=price&sortOrder=desc').expect(200);
    expect(itemService.getAll).toHaveBeenCalledWith(
      '64a1b2c3d4e5f6a7b8c9d001',
      { page: 1, limit: 5, skip: 0, maxNextSkip: 49995, sortBy: 'price', sortOrder: 'desc' },
    );
  });

  test('keeps the existing item search route and adds consistent pagination metadata', async () => {
    itemService.search.mockResolvedValue({
      success: true,
      data: { items: [], pagination: { page: 2, limit: 5, totalItems: 7 } },
      message: 'Items found',
    });
    const response = await request(app)
      .get('/item/search?q=Product&page=2&limit=5&sortBy=name&sortOrder=asc')
      .expect(200);

    expect(response.body.data.items).toEqual([]);
    expect(response.body.data.pagination).toMatchObject({ page: 2, limit: 5, totalItems: 7 });
    expect(itemService.search).toHaveBeenCalledWith(
      'Product',
      '64a1b2c3d4e5f6a7b8c9d001',
      { page: 2, limit: 5, skip: 5, maxNextSkip: 49995, search: 'Product', sortBy: 'name', sortOrder: 'asc' },
    );
  });

  test('supports invoice page numbers while retaining the legacy skip response fields', async () => {
    invoiceService.getAll.mockResolvedValue({
      success: true,
      data: {
        invoices: [],
        pagination: {
          page: 2, limit: 10, skip: 10, total: 15, totalItems: 15,
          totalPages: 2, hasNextPage: false, hasPreviousPage: true, hasMore: false,
        },
      },
      message: 'Invoices retrieved',
    });

    const response = await request(app)
      .get('/invoice/all?page=2&limit=10&search=INV-001&sortBy=number&sortOrder=asc')
      .expect(200);

    expect(response.body.data.pagination).toMatchObject({
      page: 2, limit: 10, skip: 10, total: 15, hasMore: false,
    });
    expect(invoiceService.getAll).toHaveBeenCalledWith(
      '64a1b2c3d4e5f6a7b8c9d001',
      expect.objectContaining({
        page: 2, limit: 10, skip: 10, search: 'INV-001', sortBy: 'number', sortOrder: 'asc',
      }),
    );
    await request(app).get('/invoice/all?page=0&limit=101').expect(400);
    expect(invoiceService.getAll).toHaveBeenCalledTimes(1);
  });

  test('rejects invoice offsets and pages outside the supported range without clamping', async () => {
    invoiceService.getAll.mockResolvedValue({
      success: true, data: { invoices: [], pagination: {} }, message: 'Invoices retrieved',
    });

    await request(app).get('/invoice/all?page=401&limit=25').expect(200);
    expect(invoiceService.getAll).toHaveBeenLastCalledWith(
      expect.anything(), expect.objectContaining({ page: 401, skip: 10000 }),
    );
    await request(app).get('/invoice/all?page=402&limit=25').expect(400);
    await request(app).get('/invoice/all?skip=10001').expect(400);
    expect(listQuerySchema.validate({ skip: 10000, limit: 25 }).error).toBeUndefined();
    expect(listQuerySchema.validate({ skip: 9999, limit: 1 }).value.usesPage).toBe(false);
    expect(listQuerySchema.validate({ page: 10000, limit: 1 }).value.usesPage).toBe(true);
    expect(listQuerySchema.validate({ page: 10001, limit: 1 }).error).toBeDefined();
  });

  test('customer and item pagination respects page limits without blocking legacy offsets', () => {
    for (const schema of [customerListQuerySchema, itemListQuerySchema]) {
      const byPage = resolveListOptions(schema.validate({ page: 10000, limit: 1 }).value, 'name');
      const bySkip = resolveListOptions(schema.validate({ skip: 9999, limit: 1 }).value, 'name');
      expect(createPaginationMetadata({ ...byPage, total: 10001 }).hasNextPage).toBe(false);
      expect(createPaginationMetadata({ ...bySkip, total: 10001 }).hasNextPage).toBe(true);
      expect(schema.validate({ page: 10001, limit: 1 }).error).toBeDefined();
    }
  });

  test.each([
    [1, 25, 0, 0, false],
    [1, 25, 0, 25, false],
    [1, 25, 0, 26, true],
    [400, 25, 9975, 10025, true],
    [401, 25, 10000, 10026, false],
    [10000, 1, 9999, 10001, false],
  ])('reports supported next page for page %i, limit %i, offset %i, total %i', (page, limit, skip, total, expected) => {
    const metadata = createPaginationMetadata({
      page, limit, skip, total,
      maxNextSkip: Math.min(MAX_INVOICE_SKIP, (MAX_INVOICE_PAGE - 1) * limit),
    });
    expect(metadata.totalItems).toBe(total);
    expect(metadata.totalPages).toBe(Math.ceil(total / limit));
    expect(metadata.hasNextPage).toBe(expected);
    expect(metadata.hasMore).toBe(expected);
  });
});
