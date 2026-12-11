jest.mock('../src/middlewares/authenticate', () => ({
  authenticate: (req, _res, next) => {
    req.user = { _id: '64a1b2c3d4e5f6a7b8c9d001' };
    next();
  },
}));

const express = require('express');
const request = require('supertest');

const customerRoutes = require('../src/controllers/customerController');
const itemRoutes = require('../src/controllers/itemController');
const paymentRoutes = require('../src/controllers/paymentController');
const invoiceRoutes = require('../src/controllers/invoiceController');

const InvoiceService = require('../src/services/invoiceService');
const CustomerService = require('../src/services/customerService');
const ItemService = require('../src/services/itemService');
const invoiceRepository = require('../src/repositories/invoiceRepository');
const customerRepository = require('../src/repositories/customerRepository');
const itemRepository = require('../src/repositories/itemRepository');
const AuditService = require('../src/services/auditService');

const app = express();
app.use(express.json());
app.use('/api/customer', customerRoutes);
app.use('/api/item', itemRoutes);
app.use('/api/payment', paymentRoutes);
app.use('/api/invoice', invoiceRoutes);

describe('QA regression fixes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('POST /api/invoice/send returns 400 immediately when Idempotency-Key is missing', async () => {
    const res = await request(app)
      .post('/api/invoice/send')
      .send({ payment: '64a1b2c3d4e5f6a7b8c9d010' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/Idempotency-Key/i);
  });

  test('Invalid ObjectId route params return 400 on customer, item, and payment routes', async () => {
    const [custGet, custPut, custDel, itemGet, payGet, payProc] = await Promise.all([
      request(app).get('/api/customer/null'),
      request(app).put('/api/customer/not-an-id').send({ name: 'Test' }),
      request(app).delete('/api/customer/123'),
      request(app).get('/api/item/null'),
      request(app).get('/api/payment/null'),
      request(app).post('/api/payment/null/process').send({ paymentMethodId: 'pm_card_visa', type: 'card' }),
    ]);

    for (const res of [custGet, custPut, custDel, itemGet, payGet, payProc]) {
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    }
  });

  test('PATCH /api/invoice/:invoiceId/status allows transitioning draft invoice to issued', async () => {
    const invoiceId = '64a1b2c3d4e5f6a7b8c9d020';
    const merchantId = '64a1b2c3d4e5f6a7b8c9d001';
    const snapshot = { invoiceNumber: 'INV-000001', items: [], totals: { total: '100.00' } };

    jest.spyOn(invoiceRepository, 'findByIdAndMerchant').mockResolvedValue({
      _id: invoiceId,
      status: 'draft',
      snapshot,
      issuedSnapshot: null,
    });
    jest.spyOn(invoiceRepository, 'findActiveDelivery').mockResolvedValue(null);
    const freezeSpy = jest.spyOn(invoiceRepository, 'freezeIssuedSnapshot').mockResolvedValue({ _id: invoiceId });
    jest.spyOn(invoiceRepository, 'transitionStatus').mockResolvedValue({
      toJSON: () => ({ _id: invoiceId, status: 'issued' }),
    });
    jest.spyOn(AuditService, 'logDurably').mockResolvedValue({});

    const res = await request(app)
      .patch(`/api/invoice/${invoiceId}/status`)
      .send({ status: 'issued', reason: 'Ready for payment' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.invoice.status).toBe('issued');
    expect(freezeSpy).toHaveBeenCalledWith(invoiceId, merchantId, snapshot, snapshot);
  });

  test('CustomerService.delete ignores voided and archived invoices when checking unpaid invoices', async () => {
    const customerId = '64a1b2c3d4e5f6a7b8c9d030';
    const merchantId = '64a1b2c3d4e5f6a7b8c9d001';

    jest.spyOn(customerRepository, 'findById').mockResolvedValue({ _id: customerId, merchant: merchantId });
    const findInvSpy = jest.spyOn(invoiceRepository, 'find').mockResolvedValue([]);
    jest.spyOn(customerRepository, 'deleteById').mockResolvedValue({});
    jest.spyOn(AuditService, 'log').mockResolvedValue({});

    const result = await CustomerService.delete(customerId, merchantId);

    expect(result.success).toBe(true);
    expect(findInvSpy).toHaveBeenCalledWith({
      merchant: merchantId,
      customer: customerId,
      status: { $nin: ['paid', 'void', 'archived'] },
    });
  });

  test('ItemService.delete ignores voided and archived invoices when checking item usage', async () => {
    const itemId = '64a1b2c3d4e5f6a7b8c9d040';
    const merchantId = '64a1b2c3d4e5f6a7b8c9d001';

    jest.spyOn(itemRepository, 'findById').mockResolvedValue({ _id: itemId, merchant: merchantId });
    const findInvSpy = jest.spyOn(invoiceRepository, 'find').mockResolvedValue([]);
    jest.spyOn(itemRepository, 'deleteById').mockResolvedValue({});

    const result = await ItemService.delete(itemId, merchantId);

    expect(result.success).toBe(true);
    expect(findInvSpy).toHaveBeenCalledWith({
      merchant: merchantId,
      'items.item': itemId,
      status: { $nin: ['void', 'archived'] },
    });
  });
});
