jest.mock('../models/item', () => ({
  Item: { find: jest.fn() },
}));

jest.mock('../models/user', () => ({
  User: { findById: jest.fn() },
}));

jest.mock('../src/repositories/invoiceRepository', () => ({
  findByCreateIdempotencyKey: jest.fn(),
  findByIdAndMerchant: jest.fn(),
  allocateNextNumber: jest.fn(),
  createForMerchant: jest.fn(),
  updateForMerchant: jest.fn(),
}));

jest.mock('../src/repositories/customerRepository', () => ({
  findOne: jest.fn(),
  incrementInvoiceCount: jest.fn(),
}));

jest.mock('../src/services/auditService', () => ({
  log: jest.fn().mockResolvedValue(undefined),
}));

const mongoose = require('mongoose');
const InvoiceService = require('../src/services/invoiceService');
const IdempotencyService = require('../src/services/idempotencyService');
const invoiceRepository = require('../src/repositories/invoiceRepository');
const customerRepository = require('../src/repositories/customerRepository');
const { Item } = require('../models/item');
const { User } = require('../models/user');

const merchantId = new mongoose.Types.ObjectId();
const customerId = new mongoose.Types.ObjectId();
const itemId = new mongoose.Types.ObjectId();
const invoiceId = new mongoose.Types.ObjectId();

const invoiceData = () => ({
  customer: customerId.toString(),
  issued: new Date('2026-01-01T00:00:00.000Z'),
  due: new Date('2026-02-01T00:00:00.000Z'),
  items: [{ item: itemId.toString(), quantity: 2 }],
  discount: '1.00',
});

const savedInvoice = (overrides = {}) => ({
  _id: invoiceId,
  number: 'INV-00001',
  toJSON: () => ({ _id: invoiceId, number: 'INV-00001', ...overrides }),
});

describe('InvoiceService create and update', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    customerRepository.findOne.mockResolvedValue({
      _id: customerId,
      name: 'Acme Corporation',
      merchant: merchantId,
      addresses: ['123 Main Street'],
    });
    User.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({ base_currency: 'USD' }),
    });
    Item.find.mockReturnValue({
      select: jest.fn().mockResolvedValue([{
        _id: itemId,
        name: 'Consulting',
        description: 'Hourly service',
        price: '10.00',
        taxRateBps: 0,
      }]),
    });
    invoiceRepository.findByCreateIdempotencyKey.mockResolvedValue(null);
    invoiceRepository.allocateNextNumber.mockResolvedValue('INV-00001');
    invoiceRepository.createForMerchant.mockResolvedValue(savedInvoice());
  });

  test('creates an invoice using server-calculated amounts and a stable idempotency key', async () => {
    const data = invoiceData();
    const result = await InvoiceService.createOrUpdate(data, merchantId, null, 'invoice-create-001');

    expect(result.success).toBe(true);
    expect(result.statusCode).toBe(201);
    expect(result.data.invoice.number).toBe('INV-00001');
    expect(invoiceRepository.createForMerchant).toHaveBeenCalledWith(expect.objectContaining({
      merchant: merchantId,
      number: 'INV-00001',
      customer: customerId,
      subtotal: expect.anything(),
      discount: expect.anything(),
      total: expect.anything(),
      createIdempotencyKey: 'invoice-create-001',
      createRequestHash: IdempotencyService.hashRequest(data),
    }));
    expect(invoiceRepository.allocateNextNumber).toHaveBeenCalledWith(merchantId);
  });

  test('updates an existing draft invoice without allocating a new number', async () => {
    const data = invoiceData();
    invoiceRepository.findByIdAndMerchant.mockResolvedValue({
      _id: invoiceId,
      number: 'INV-00001',
      customer: customerId,
      status: 'draft',
      issuedSnapshot: null,
    });
    invoiceRepository.updateForMerchant.mockResolvedValue(savedInvoice());

    const result = await InvoiceService.createOrUpdate(data, merchantId, invoiceId.toString());

    expect(result.success).toBe(true);
    expect(result.statusCode).toBe(200);
    expect(invoiceRepository.updateForMerchant).toHaveBeenCalledWith(
      invoiceId.toString(),
      merchantId,
      expect.objectContaining({
        customer: customerId,
        issued: data.issued,
        due: data.due,
        items: expect.any(Array),
      }),
    );
    expect(invoiceRepository.createForMerchant).not.toHaveBeenCalled();
    expect(invoiceRepository.allocateNextNumber).not.toHaveBeenCalled();
  });

  test('replays a matching idempotent create without creating a duplicate invoice', async () => {
    const data = invoiceData();
    const existing = savedInvoice();
    invoiceRepository.findByCreateIdempotencyKey.mockResolvedValue({
      createRequestHash: IdempotencyService.hashRequest(data),
      toJSON: existing.toJSON,
    });

    const result = await InvoiceService.createOrUpdate(data, merchantId, null, 'invoice-create-001');

    expect(result.success).toBe(true);
    expect(result.statusCode).toBe(201);
    expect(invoiceRepository.createForMerchant).not.toHaveBeenCalled();
    expect(invoiceRepository.allocateNextNumber).not.toHaveBeenCalled();
  });

  test('rejects a reused idempotency key when the request changes', async () => {
    invoiceRepository.findByCreateIdempotencyKey.mockResolvedValue({
      createRequestHash: 'different-request-hash',
    });

    const result = await InvoiceService.createOrUpdate(
      invoiceData(),
      merchantId,
      null,
      'invoice-create-001',
    );

    expect(result.success).toBe(false);
    expect(result.statusCode).toBe(409);
    expect(invoiceRepository.createForMerchant).not.toHaveBeenCalled();
  });

  test('returns not found when the customer is not owned by the merchant', async () => {
    customerRepository.findOne.mockResolvedValue(null);

    const result = await InvoiceService.createOrUpdate(invoiceData(), merchantId);

    expect(result.success).toBe(false);
    expect(result.statusCode).toBe(404);
    expect(invoiceRepository.createForMerchant).not.toHaveBeenCalled();
  });
});
