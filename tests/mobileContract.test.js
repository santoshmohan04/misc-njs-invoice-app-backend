jest.mock('../src/middlewares/authenticate', () => ({
  authenticate: (req, _res, next) => {
    req.user = { _id: '64a1b2c3d4e5f6a7b8c9d001' };
    next();
  },
}));

jest.mock('../src/services/customerService', () => ({
  create: jest.fn(),
  getById: jest.fn(),
  update: jest.fn(),
}));

jest.mock('../src/services/invoiceService', () => ({
  createOrUpdate: jest.fn(),
  getById: jest.fn(),
}));

jest.mock('../src/services/idempotencyService', () => ({
  execute: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const customerRoutes = require('../src/controllers/customerController');
const invoiceRoutes = require('../src/controllers/invoiceController');
const CustomerService = require('../src/services/customerService');
const InvoiceService = require('../src/services/invoiceService');
const IdempotencyService = require('../src/services/idempotencyService');

const app = express();
app.use(express.json());
app.use('/customer', customerRoutes);
app.use('/invoice', invoiceRoutes);

const customerId = '64a1b2c3d4e5f6a7b8c9d010';
const invoiceId = '64a1b2c3d4e5f6a7b8c9d020';
const itemId = '64a1b2c3d4e5f6a7b8c9d030';
const baseInvoice = {
  customer: customerId,
  issued: '2026-01-01',
  due: '2026-02-01',
  items: [{ item: itemId, quantity: 2 }],
};
const normalizedInvoice = {
  ...baseInvoice,
  issued: new Date('2026-01-01T00:00:00.000Z'),
  due: new Date('2026-02-01T00:00:00.000Z'),
};

describe('mobile invoice and customer API contracts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    IdempotencyService.execute.mockImplementation(({ handler }) => handler());
  });

  test('creates an invoice with the mobile payload and preserves idempotency', async () => {
    InvoiceService.createOrUpdate.mockResolvedValue({
      success: true,
      statusCode: 201,
      message: 'Invoice created',
      data: { invoice: { _id: invoiceId, ...baseInvoice } },
    });

    const response = await request(app)
      .post('/invoice/create')
      .set('Idempotency-Key', 'invoice-create-001')
      .send(baseInvoice)
      .expect(201);

    expect(response.body.data.invoice._id).toBe(invoiceId);
    expect(IdempotencyService.execute).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: '64a1b2c3d4e5f6a7b8c9d001',
      operation: 'invoice.create',
      key: 'invoice-create-001',
      payload: { ...normalizedInvoice, discount: '0' },
      handler: expect.any(Function),
    }));
    expect(InvoiceService.createOrUpdate).toHaveBeenCalledWith(
      { ...normalizedInvoice, discount: '0' },
      '64a1b2c3d4e5f6a7b8c9d001',
      null,
      'invoice-create-001',
    );
  });

  test('accepts legacy optional invoice fields but passes only supported data to the service', async () => {
    InvoiceService.createOrUpdate.mockResolvedValue({
      success: true,
      statusCode: 201,
      data: { invoice: { _id: invoiceId } },
    });

    await request(app)
      .post('/invoice/create')
      .set('Idempotency-Key', 'invoice-create-002')
      .send({
        ...baseInvoice,
        number: 'INV-00001',
        payment: null,
        subtotal: 30,
        total: 30,
      })
      .expect(201);

    expect(InvoiceService.createOrUpdate).toHaveBeenCalledWith(
      { ...normalizedInvoice, discount: '0' },
      expect.any(String),
      null,
      'invoice-create-002',
    );
  });

  test('rejects unsupported invoice notes and invalid invoice data', async () => {
    await request(app)
      .post('/invoice/create')
      .set('Idempotency-Key', 'invoice-create-003')
      .send({ ...baseInvoice, notes: 'Not part of the persisted invoice contract' })
      .expect(400);

    await request(app)
      .post('/invoice/create')
      .set('Idempotency-Key', 'invoice-create-004')
      .send({ ...baseInvoice, items: [] })
      .expect(400);

    expect(InvoiceService.createOrUpdate).not.toHaveBeenCalled();
    expect(IdempotencyService.execute).not.toHaveBeenCalled();
  });

  test('updates an invoice without requiring a create idempotency key', async () => {
    InvoiceService.createOrUpdate.mockResolvedValue({
      success: true,
      statusCode: 200,
      data: { invoice: { _id: invoiceId } },
    });

    await request(app)
      .put(`/invoice/${invoiceId}`)
      .send({ ...baseInvoice, discount: '1.25' })
      .expect(200);

    expect(InvoiceService.createOrUpdate).toHaveBeenCalledWith(
      { ...normalizedInvoice, discount: '1.25' },
      '64a1b2c3d4e5f6a7b8c9d001',
      invoiceId,
    );
    expect(IdempotencyService.execute).not.toHaveBeenCalled();
  });

  test('passes saved and new line identities and exact discount strings through draft updates', async () => {
    InvoiceService.createOrUpdate.mockResolvedValue({
      success: true, statusCode: 200, data: { invoice: { _id: invoiceId } },
    });
    const items = [
      { item: itemId, lineId: '64a1b2c3d4e5f6a7b8c9d040', quantity: 2 },
      { item: itemId, clientLineKey: 'new-line-123', quantity: 1 },
    ];
    await request(app).put(`/invoice/${invoiceId}`).send({
      ...baseInvoice, items, discount: '1000000000000.0001',
    }).expect(200);
    expect(InvoiceService.createOrUpdate).toHaveBeenCalledWith(
      { ...normalizedInvoice, items, discount: '1000000000000.0001' },
      '64a1b2c3d4e5f6a7b8c9d001', invoiceId,
    );
  });

  test('accepts stable line keys on idempotent creates', async () => {
    InvoiceService.createOrUpdate.mockResolvedValue({
      success: true, statusCode: 201, data: { invoice: { _id: invoiceId } },
    });
    const items = [{ item: itemId, quantity: 2, clientLineKey: 'draft-line-123' }];
    await request(app).post('/invoice/create').set('Idempotency-Key', 'invoice-create-keyed')
      .send({ ...baseInvoice, items }).expect(201);
    expect(InvoiceService.createOrUpdate).toHaveBeenCalledWith(
      { ...normalizedInvoice, items, discount: '0' },
      '64a1b2c3d4e5f6a7b8c9d001', null, 'invoice-create-keyed',
    );
  });

  test('keeps the legacy invoice edit update route compatible', async () => {
    InvoiceService.createOrUpdate.mockResolvedValue({
      success: true,
      statusCode: 200,
      data: { invoice: { _id: invoiceId } },
    });

    await request(app)
      .post('/invoice/edit')
      .send({ ...baseInvoice, invoiceId, number: 'INV-00001' })
      .expect(200);

    expect(InvoiceService.createOrUpdate).toHaveBeenCalledWith(
      { ...normalizedInvoice, discount: '0' },
      '64a1b2c3d4e5f6a7b8c9d001',
      invoiceId,
    );
  });

  test('retrieves an invoice using the existing detail response envelope', async () => {
    const invoice = { _id: invoiceId, notes: undefined, number: 'INV-00001' };
    InvoiceService.getById.mockResolvedValue({
      success: true,
      data: { invoice },
    });

    const response = await request(app).get(`/invoice/${invoiceId}`).expect(200);

    expect(response.body.data.invoice).toMatchObject({ _id: invoiceId, number: 'INV-00001' });
    expect(InvoiceService.getById).toHaveBeenCalledWith(invoiceId, '64a1b2c3d4e5f6a7b8c9d001');
  });

  test('creates customers with the legacy address field and with addresses arrays', async () => {
    CustomerService.create.mockImplementation(async (data) => ({
      success: true,
      statusCode: 201,
      data: { customer: data },
    }));

    const legacy = await request(app)
      .post('/customer/create')
      .send({
        name: 'Acme Corporation',
        email: 'legacy@example.com',
        phone: '12345678',
        address: '123 Main Street, Suite 4',
      })
      .expect(201);

    expect(legacy.body.data.customer.address).toBe('123 Main Street, Suite 4');

    await request(app)
      .post('/customer/create')
      .send({
        name: 'Acme Corporation',
        email: 'multiple@example.com',
        phone: '12345678',
        addresses: ['123 Main Street, Suite 4', '456 Second Avenue'],
      })
      .expect(201);

    expect(CustomerService.create).toHaveBeenLastCalledWith(expect.objectContaining({
      addresses: ['123 Main Street, Suite 4', '456 Second Avenue'],
    }), '64a1b2c3d4e5f6a7b8c9d001');
  });

  test('updates customers through the legacy scalar address contract', async () => {
    CustomerService.update.mockResolvedValue({
      success: true,
      data: { customer: { _id: customerId, addresses: ['789 New Street', '456 Second Avenue'] } },
    });

    const response = await request(app)
      .put(`/customer/${customerId}`)
      .send({ address: '789 New Street, Suite 2' })
      .expect(200);

    expect(CustomerService.update).toHaveBeenCalledWith(
      customerId,
      expect.objectContaining({ address: '789 New Street, Suite 2' }),
      '64a1b2c3d4e5f6a7b8c9d001',
    );
    expect(response.body.data.customer.addresses).toEqual(['789 New Street', '456 Second Avenue']);
  });

  test('retrieves customers with the existing addresses array response', async () => {
    CustomerService.getById.mockResolvedValue({
      success: true,
      data: { customer: { _id: customerId, addresses: ['123 Main Street', '456 Second Avenue'] } },
    });

    const response = await request(app).get(`/customer/${customerId}`).expect(200);

    expect(response.body.data.customer.addresses).toEqual(['123 Main Street', '456 Second Avenue']);
  });
});
