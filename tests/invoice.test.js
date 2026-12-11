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
  findForPdfGeneration: jest.fn(),
  listForMerchant: jest.fn(),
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
const lineId = new mongoose.Types.ObjectId();

const invoiceData = () => ({
  customer: customerId.toString(),
  issued: new Date('2026-01-01T00:00:00.000Z'),
  due: new Date('2026-02-01T00:00:00.000Z'),
  items: [{ item: itemId.toString(), quantity: 2 }],
  discount: '1.00',
});

test('invoice list stops advertising pages beyond its supported offset', async () => {
  invoiceRepository.listForMerchant.mockResolvedValue({
    documents: [], total: 10050, deliveries: new Map(),
  });
  const result = await InvoiceService.getAll(merchantId, {
    page: 401, limit: 25, skip: 10000,
  });
  expect(result.data.pagination).toMatchObject({
    totalItems: 10050, totalPages: 402, hasNextPage: false, hasMore: false,
  });

  const legacy = await InvoiceService.getAll(merchantId, {
    page: 10000, limit: 1, skip: 9999, usesPage: false,
  });
  expect(legacy.data.pagination).toMatchObject({ hasNextPage: true, hasMore: true });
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
      select: jest.fn().mockResolvedValue({
        base_currency: 'USD', name: 'Merchant', company: 'Original business',
        email: 'old@example.test', phone: '123', address: 'Original address',
      }),
    });
    Item.find.mockImplementation((query) => ({
      select: jest.fn().mockResolvedValue(query.merchant ? [{
        _id: itemId,
        name: 'Consulting',
        description: 'Hourly service',
        price: '10.00',
        taxRateBps: 0,
      }] : query._id.$in.map((id) => ({ _id: id, merchant: merchantId }))),
    }));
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
    const snapshot = {
      items: [{ itemId: String(itemId), name: 'Consulting', description: 'Hourly service', unitPrice: '10.00', taxRateBps: 0 }],
    };
    invoiceRepository.findByIdAndMerchant.mockResolvedValue({
      _id: invoiceId,
      number: 'INV-00001',
      customer: customerId,
      status: 'draft',
      issuedSnapshot: null,
      currency: 'USD',
      currencyPrecision: 2,
      snapshot,
      items: [{ _id: lineId, item: itemId, unitPrice: '10.00', taxRateBps: 0 }],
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
      snapshot,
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

  test('stores backend-calculated line tax and fixed invoice discount in snapshots', async () => {
    const data = { ...invoiceData(), discount: '1.00' };
    Item.find.mockReturnValue({
      select: jest.fn().mockResolvedValue([{
        _id: itemId,
        name: 'Consulting',
        description: 'Hourly service',
        price: '10.00',
        taxRateBps: 1000,
      }]),
    });

    await InvoiceService.createOrUpdate(data, merchantId, null, 'invoice-taxed-001');

    expect(invoiceRepository.createForMerchant).toHaveBeenCalledWith(expect.objectContaining({
      snapshot: expect.objectContaining({
        items: [expect.objectContaining({
          unitPrice: '10.00',
          subtotal: '20.00',
          discount: '1.00',
          taxableAmount: '19.00',
          taxRateBps: 1000,
          taxAmount: '1.90',
          total: '20.90',
        })],
        totals: {
          subtotal: '20.00',
          discount: '1.00',
          taxableSubtotal: '19.00',
          tax: '1.90',
          total: '20.90',
        },
      }),
    }));
  });

  test('captures business, customer and catalogue data when creating a snapshot', async () => {
    const business = { base_currency: 'USD', name: 'Merchant', company: 'Original business', email: 'old@example.test', phone: '123', address: 'Original address' };
    const customer = { _id: customerId, name: 'Acme Corporation', addresses: ['123 Main Street'] };
    const item = { _id: itemId, name: 'Consulting', description: 'Hourly service', price: '10.00', taxRateBps: 0 };
    User.findById.mockReturnValue({ select: jest.fn().mockResolvedValue(business) });
    customerRepository.findOne.mockResolvedValue(customer);
    Item.find.mockReturnValue({ select: jest.fn().mockResolvedValue([item]) });
    await InvoiceService.createOrUpdate(invoiceData(), merchantId);
    const snapshot = invoiceRepository.createForMerchant.mock.calls[0][0].snapshot;
    business.company = 'Changed business';
    business.address = 'Changed business address';
    customer.name = 'Changed customer';
    customer.addresses[0] = 'Changed customer address';
    item.name = 'Changed item';
    item.price = '99.00';
    expect(snapshot.merchant).toEqual({
      name: 'Merchant', company: 'Original business', email: 'old@example.test',
      phone: '123', address: 'Original address',
    });
    expect(snapshot.customer).toMatchObject({ name: 'Acme Corporation', addresses: ['123 Main Street'] });
    expect(snapshot.items[0]).toMatchObject({ name: 'Consulting', unitPrice: '10.00' });
  });

  test('rejects edits after issuance and when a concurrent freeze wins', async () => {
    invoiceRepository.findByIdAndMerchant.mockResolvedValue({
      _id: invoiceId, number: 'INV-00001', customer: customerId,
      status: 'issued', issuedSnapshot: { totals: { total: '19.00' } },
    });
    expect((await InvoiceService.createOrUpdate(invoiceData(), merchantId, invoiceId)).statusCode).toBe(409);
    expect(invoiceRepository.updateForMerchant).not.toHaveBeenCalled();

    invoiceRepository.findByIdAndMerchant.mockResolvedValue({
      _id: invoiceId, number: 'INV-00001', customer: customerId, status: 'draft',
      currency: 'USD', currencyPrecision: 2, items: [],
    });
    invoiceRepository.updateForMerchant.mockResolvedValue(null);
    expect((await InvoiceService.createOrUpdate(invoiceData(), merchantId, invoiceId)).statusCode).toBe(409);
  });

  test('preserves multiple saved lines and currency despite catalogue and profile changes', async () => {
    const secondItem = new mongoose.Types.ObjectId();
    const secondLine = new mongoose.Types.ObjectId();
    const snapshot = { items: [
      { itemId: String(itemId), name: 'Original A', description: 'First', unitPrice: '10.00', taxRateBps: 1000 },
      { itemId: String(secondItem), name: 'Original B', description: 'Second', unitPrice: '5.00', taxRateBps: 0 },
    ] };
    invoiceRepository.findByIdAndMerchant.mockResolvedValue({
      _id: invoiceId, number: 'INV-00001', customer: customerId, status: 'draft',
      currency: 'USD', currencyPrecision: 2, snapshot,
      items: [
        { _id: lineId, item: itemId, clientLineKey: 'line-original-a', unitPrice: '10.00', taxRateBps: 1000 },
        { _id: secondLine, item: secondItem, unitPrice: '5.00', taxRateBps: 0 },
      ],
    });
    User.findById.mockReturnValue({ select: jest.fn().mockResolvedValue({ base_currency: 'EUR' }) });
    invoiceRepository.updateForMerchant.mockResolvedValue(savedInvoice());
    const result = await InvoiceService.createOrUpdate({
      ...invoiceData(), discount: '1.00',
      items: [
        { item: String(itemId), lineId: String(lineId), quantity: 2 },
        { item: String(secondItem), lineId: String(secondLine), quantity: 1 },
      ],
    }, merchantId, String(invoiceId));
    expect(result.success).toBe(true);
    expect(Item.find).toHaveBeenCalledTimes(1);
    expect(Item.find.mock.results[0].value.select).toHaveBeenCalledWith('_id merchant');
    const update = invoiceRepository.updateForMerchant.mock.calls[0][2];
    expect(update.currency).toBe('USD');
    expect(update.snapshot.items).toMatchObject([
      { name: 'Original A', description: 'First', unitPrice: '10.00', quantity: 2, discount: '0.80', taxAmount: '1.92' },
      { name: 'Original B', description: 'Second', unitPrice: '5.00', quantity: 1, discount: '0.20', taxAmount: '0.00' },
    ]);
    expect(update.snapshot.totals.total).toBe('25.92');
  });

  test('new lines use owned catalogue values only when business and draft currencies match', async () => {
    const newItem = new mongoose.Types.ObjectId();
    const snapshot = { items: [{ itemId: String(itemId), name: 'Original', description: 'Saved', unitPrice: '10.00', taxRateBps: 0 }] };
    invoiceRepository.findByIdAndMerchant.mockResolvedValue({
      _id: invoiceId, number: 'INV-00001', customer: customerId, status: 'draft',
      currency: 'USD', currencyPrecision: 2, snapshot,
      items: [{ _id: lineId, item: itemId, unitPrice: '10.00', taxRateBps: 0 }],
    });
    Item.find.mockImplementation((query) => ({
      select: jest.fn().mockResolvedValue(query.merchant ? [{
        _id: newItem, name: 'New item', description: 'New description', price: '7.00', taxRateBps: 500,
      }] : [{ _id: itemId, merchant: merchantId }]),
    }));
    invoiceRepository.updateForMerchant.mockResolvedValue(savedInvoice());
    const data = { ...invoiceData(), items: [
      { item: String(itemId), lineId: String(lineId), quantity: 2 },
      { item: String(newItem), clientLineKey: 'new-line-123', quantity: 1 },
    ] };
    expect((await InvoiceService.createOrUpdate(data, merchantId, String(invoiceId))).success).toBe(true);
    const update = invoiceRepository.updateForMerchant.mock.calls[0][2];
    expect(update.snapshot.items[0].unitPrice).toBe('10.00');
    expect(update.snapshot.items[1]).toMatchObject({ name: 'New item', unitPrice: '7.00', taxRateBps: 500 });
    expect(update.items[1].clientLineKey).toBe('new-line-123');
    User.findById.mockReturnValue({ select: jest.fn().mockResolvedValue({ base_currency: 'EUR' }) });
    const mismatch = await InvoiceService.createOrUpdate(data, merchantId, String(invoiceId));
    expect(mismatch.statusCode).toBe(409);
    expect(invoiceRepository.updateForMerchant).toHaveBeenCalledTimes(1);
  });

  test('preserves stored discounts and taxes when accounting inputs have not changed', async () => {
    const historicalLine = {
      itemId: String(itemId), name: 'Saved', description: 'Original', quantity: 2,
      unitPrice: '10.00', subtotal: '20.00', discount: '1.00',
      taxableAmount: '19.00', taxRateBps: 1000, taxAmount: '1.89', total: '20.89',
    };
    const snapshot = {
      currency: 'USD', currencyPrecision: 2, items: [historicalLine],
      totals: { subtotal: '20.00', discount: '1.00', taxableSubtotal: '19.00', tax: '1.89', total: '20.89' },
    };
    invoiceRepository.findByIdAndMerchant.mockResolvedValue({
      customer: customerId, status: 'draft', number: 'INV-00001', currency: 'USD', currencyPrecision: 2, snapshot,
      items: [{ _id: lineId, item: itemId, unitPrice: '10.00', taxRateBps: 1000 }],
    });
    invoiceRepository.updateForMerchant.mockResolvedValue(savedInvoice());
    const data = { ...invoiceData(), items: [{ item: String(itemId), lineId: String(lineId), quantity: 2 }] };
    expect((await InvoiceService.createOrUpdate(data, merchantId, String(invoiceId))).success).toBe(true);
    expect(invoiceRepository.updateForMerchant.mock.calls[0][2].snapshot.items).toEqual([historicalLine]);
    expect(invoiceRepository.updateForMerchant.mock.calls[0][2].snapshot.totals).toEqual(snapshot.totals);
  });

  test('matches reordered duplicate items by line identity and preserves their saved amounts', async () => {
    const secondLine = new mongoose.Types.ObjectId();
    const snapshot = {
      currency: 'USD', currencyPrecision: 2,
      items: [
        { itemId: String(itemId), name: 'First', description: 'First description', quantity: 2, unitPrice: '10.00', subtotal: '20.00', discount: '0.80', taxableAmount: '19.20', taxRateBps: 1000, taxAmount: '1.91', total: '21.11' },
        { itemId: String(itemId), name: 'Second', description: 'Second description', quantity: 1, unitPrice: '5.00', subtotal: '5.00', discount: '0.20', taxableAmount: '4.80', taxRateBps: 500, taxAmount: '0.24', total: '5.04' },
      ],
      totals: { subtotal: '25.00', discount: '1.00', taxableSubtotal: '24.00', tax: '2.15', total: '26.15' },
    };
    invoiceRepository.findByIdAndMerchant.mockResolvedValue({
      customer: customerId, status: 'draft', number: 'INV-00001', currency: 'USD', currencyPrecision: 2, snapshot,
      items: [
        { _id: lineId, item: itemId, clientLineKey: 'first-line', unitPrice: '10.00', taxRateBps: 1000 },
        { _id: secondLine, item: itemId, clientLineKey: 'second-line', unitPrice: '5.00', taxRateBps: 500 },
      ],
    });
    invoiceRepository.updateForMerchant.mockResolvedValue(savedInvoice());
    const data = { ...invoiceData(), items: [
      { item: String(itemId), clientLineKey: 'second-line', quantity: 1 },
      { item: String(itemId), lineId: String(lineId), quantity: 2 },
    ] };
    expect((await InvoiceService.createOrUpdate(data, merchantId, String(invoiceId))).success).toBe(true);
    let update = invoiceRepository.updateForMerchant.mock.calls[0][2];
    expect(update.snapshot.items).toEqual([snapshot.items[1], snapshot.items[0]]);
    expect(update.snapshot.totals).toEqual(snapshot.totals);
    expect(update.items.map((line) => String(line._id))).toEqual([String(secondLine), String(lineId)]);

    data.items[0].quantity = 3;
    expect((await InvoiceService.createOrUpdate(data, merchantId, String(invoiceId))).success).toBe(true);
    update = invoiceRepository.updateForMerchant.mock.calls[1][2];
    expect(update.snapshot.totals).toEqual({ subtotal: '35.00', discount: '1.00', taxableSubtotal: '34.00', tax: '2.67', total: '36.67' });
    expect(update.snapshot.items.map((line) => line.unitPrice)).toEqual(['5.00', '10.00']);

    data.discount = '2.00';
    expect((await InvoiceService.createOrUpdate(data, merchantId, String(invoiceId))).success).toBe(true);
    update = invoiceRepository.updateForMerchant.mock.calls[2][2];
    expect(update.snapshot.items).toMatchObject([
      { description: 'Second description', unitPrice: '5.00', quantity: 3, discount: '0.86', taxAmount: '0.71' },
      { description: 'First description', unitPrice: '10.00', quantity: 2, discount: '1.14', taxAmount: '1.89' },
    ]);
    expect(update.snapshot.totals).toEqual({ subtotal: '35.00', discount: '2.00', taxableSubtotal: '33.00', tax: '2.60', total: '35.60' });
    expect(update.currency).toBe('USD');
  });

  test('rejects ambiguous legacy duplicate lines instead of assigning the wrong saved price', async () => {
    invoiceRepository.findByIdAndMerchant.mockResolvedValue({
      customer: customerId, status: 'draft', number: 'INV-00001', currency: 'USD', currencyPrecision: 2,
      items: [
        { _id: lineId, item: itemId, unitPrice: '10.00', taxRateBps: 0 },
        { _id: new mongoose.Types.ObjectId(), item: itemId, unitPrice: '5.00', taxRateBps: 0 },
      ],
    });
    const result = await InvoiceService.createOrUpdate({
      ...invoiceData(), items: [{ item: String(itemId), quantity: 1 }, { item: String(itemId), quantity: 2 }],
    }, merchantId, String(invoiceId));
    expect(result.statusCode).toBe(409);
    expect(result.message).toMatch(/line identif/i);
    expect(invoiceRepository.updateForMerchant).not.toHaveBeenCalled();

    invoiceRepository.findByIdAndMerchant.mockResolvedValue({
      customer: customerId, status: 'draft', number: 'INV-00001', currency: 'USD', currencyPrecision: 2,
      items: [{ _id: lineId, item: itemId, unitPrice: '10.00', taxRateBps: 0 }],
    });
    const mixed = await InvoiceService.createOrUpdate({
      ...invoiceData(), items: [
        { item: String(itemId), quantity: 1 },
        { item: String(itemId), lineId: String(lineId), quantity: 2 },
      ],
    }, merchantId, String(invoiceId));
    expect(mixed.statusCode).toBe(409);
    expect(invoiceRepository.updateForMerchant).not.toHaveBeenCalled();
  });

  test('recovered create line keys retain prices and forged line IDs are rejected', async () => {
    const snapshot = { items: [{ itemId: String(itemId), name: 'Saved', unitPrice: '10.00', taxRateBps: 0 }] };
    invoiceRepository.findByIdAndMerchant.mockResolvedValue({
      _id: invoiceId, number: 'INV-00001', customer: customerId, status: 'draft', currency: 'USD',
      currencyPrecision: 2, snapshot,
      items: [{ _id: lineId, item: itemId, clientLineKey: 'recovery-line', unitPrice: '10.00', taxRateBps: 0 }],
    });
    invoiceRepository.updateForMerchant.mockResolvedValue(savedInvoice());
    const data = { ...invoiceData(), items: [{ item: String(itemId), clientLineKey: 'recovery-line', quantity: 3 }] };
    expect((await InvoiceService.createOrUpdate(data, merchantId, String(invoiceId))).success).toBe(true);
    expect(Item.find).toHaveBeenCalledTimes(1);
    expect(Item.find.mock.results[0].value.select).toHaveBeenCalledWith('_id merchant');
    expect(invoiceRepository.updateForMerchant.mock.calls[0][2].snapshot.items[0].unitPrice).toBe('10.00');
    data.items[0].lineId = String(new mongoose.Types.ObjectId());
    expect((await InvoiceService.createOrUpdate(data, merchantId, String(invoiceId))).success).toBe(false);
    expect(invoiceRepository.updateForMerchant).toHaveBeenCalledTimes(1);
  });

  test('refuses updates for another merchant or cross-merchant item references', async () => {
    invoiceRepository.findByIdAndMerchant.mockResolvedValueOnce(null);
    expect((await InvoiceService.createOrUpdate(invoiceData(), merchantId, String(invoiceId))).statusCode).toBe(404);
    expect(invoiceRepository.findByIdAndMerchant).toHaveBeenCalledWith(String(invoiceId), merchantId);
    invoiceRepository.findByIdAndMerchant.mockResolvedValue({
      customer: customerId, status: 'draft', currency: 'USD', currencyPrecision: 2,
      snapshot: { items: [{ itemId: String(itemId), name: 'Saved', unitPrice: '10.00', taxRateBps: 0 }] },
      items: [{ _id: lineId, item: itemId }],
    });
    Item.find.mockReturnValue({ select: jest.fn().mockResolvedValue([{ _id: itemId, merchant: new mongoose.Types.ObjectId() }]) });
    expect((await InvoiceService.createOrUpdate(invoiceData(), merchantId, String(invoiceId))).statusCode).toBe(404);
    expect(invoiceRepository.updateForMerchant).not.toHaveBeenCalled();
  });
});

describe('Invoice accounting validation', () => {
  const { calculateInvoice } = require('../src/utils/money');
  const line = (quantity, price, taxRateBps) => ({
    quantity, item: { _id: itemId, name: 'Item', price, taxRateBps },
  });

  test('rejects invalid quantities, amounts, discounts and tax rates', () => {
    for (const invalidLine of [line(0, '10', 0), line(1.5, '10', 0), line(1, '-1', 0), line(1, '10', 1.5), line(1, '10', 10001)]) {
      expect(() => calculateInvoice({ lines: [invalidLine], discount: '0', currency: 'USD' })).toThrow();
    }
    expect(() => calculateInvoice({ lines: [line(1, '10', 0)], discount: '10.01', currency: 'USD' })).toThrow();
  });

  test('rounds three-decimal prices and taxes and allocates ties by line order', () => {
    const result = calculateInvoice({
      lines: [line(1, '1.2345', 500), line(1, '1.2345', 500)],
      discount: '0.001', currency: 'KWD',
    });
    expect(result.lines.map((value) => value.discount)).toEqual(['0.001', '0.000']);
    expect(result.totals).toEqual({ subtotal: '2.470', discount: '0.001', taxableSubtotal: '2.469', tax: '0.124', total: '2.593' });
  });
});

describe('Invoice PDF snapshot', () => {
  test('uses frozen business and backend totals instead of changed profile values', async () => {
    const { EventEmitter } = require('events');
    const fs = require('fs');
    const storage = require('../src/config/storage');
    const { calculateInvoice, formatCurrency } = require('../src/utils/money');
    const texts = [];
    const stream = new EventEmitter();
    jest.spyOn(fs, 'createWriteStream').mockReturnValue(stream);
    jest.spyOn(storage, 'createTempPdfPath').mockResolvedValue('test-invoice.pdf');
    jest.doMock('pdfkit', () => class {
      constructor() { this.y = 100; }
      pipe() { return this; }
      fontSize() { return this; }
      text(value) { texts.push(value); return this; }
      moveDown() { return this; }
      addPage() { return this; }
      end() { process.nextTick(() => stream.emit('finish')); }
    });

    const accounting = calculateInvoice({
      currency: 'USD', discount: '1.00',
      lines: [{ quantity: 2, item: { _id: itemId, name: 'Old item', price: '10.00', taxRateBps: 1000 } }],
    });
    const snapshot = {
      invoiceNumber: 'INV-000001', currency: accounting.currency, currencyPrecision: accounting.currencyPrecision,
      merchant: { company: 'Old business', address: 'Old address' },
      customer: { name: 'Old customer', email: 'old@example.test', addresses: [] },
      items: accounting.lines, totals: accounting.totals,
    };
    invoiceRepository.findForPdfGeneration.mockResolvedValue({
      number: 'INV-000001', issued: new Date('2026-01-01'), due: new Date('2026-02-01'),
      issuedSnapshot: snapshot,
    });
    const result = await InvoiceService.generatePdf('payment', {
      _id: merchantId, company: 'Changed business', address: 'Changed address',
    });
    expect(result.success).toBe(true);
    expect(texts).toContain('Old business');
    expect(texts).toContain('Old address');
    expect(texts).not.toContain('Changed business');
    expect(texts).toContain(`Total: ${formatCurrency(accounting.totals.total, 'USD', 2)}`);
    jest.dontMock('pdfkit');
  });
});

describe('InvoiceService legacy PDF snapshots', () => {
  test('does not use populated live customer or catalogue values', () => {
    const snapshot = InvoiceService.createLegacySnapshot({
      number: 'INV-000002',
      currency: 'USD',
      currencyPrecision: 2,
      customer: { _id: customerId, name: 'Changed customer', email: 'current@example.test', addresses: ['Current address'] },
      subtotal: '20.00',
      discount: '1.00',
      tax: '1.90',
      total: '20.90',
      items: [{
        item: { _id: itemId, name: 'Changed catalogue item', price: '99.00' },
        quantity: 2,
        unitPrice: '10.00',
        subtotal: '20.00',
        discount: '1.00',
        taxableAmount: '19.00',
        taxRateBps: 1000,
        taxAmount: '1.90',
      }],
    });

    expect(snapshot.customer.name).toBe('Customer details unavailable (legacy invoice)');
    expect(snapshot.customer.addresses).toEqual([]);
    expect(snapshot.items[0]).toMatchObject({
      name: 'Item',
      unitPrice: '10.00',
      subtotal: '20.00',
      taxableAmount: '19.00',
      taxAmount: '1.90',
      total: '20.90',
    });
    expect(snapshot.totals).toEqual({
      subtotal: '20.00',
      discount: '1.00',
      taxableSubtotal: '19.00',
      tax: '1.90',
      total: '20.90',
    });
  });

  test('preserves zero-decimal currency precision when the snapshot is missing', () => {
    const snapshot = InvoiceService.createLegacySnapshot({
      number: 'INV-000003',
      currency: 'JPY',
      currencyPrecision: 0,
      subtotal: '1000',
      discount: '0',
      tax: '80',
      total: '1080',
      items: [{ quantity: 1, unitPrice: '1000', subtotal: '1000', taxRateBps: 800, taxAmount: '80' }],
    });

    expect(snapshot.currencyPrecision).toBe(0);
    expect(snapshot.items[0].unitPrice).toBe('1000');
    expect(snapshot.totals.total).toBe('1080');
  });
});
