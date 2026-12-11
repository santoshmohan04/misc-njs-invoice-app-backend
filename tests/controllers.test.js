jest.mock('../src/middlewares/authenticate', () => ({
  authenticate: (req, res, next) => {
    if (req.headers['x-test-unauth'] === '1') {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }
    req.user = {
      _id: '64a1b2c3d4e5f6a7b8c9d001',
      email: 'owner@example.com',
      role: req.headers['x-test-role'] || 'owner',
      permissions: [],
      toJSON: () => ({
        _id: '64a1b2c3d4e5f6a7b8c9d001',
        email: 'owner@example.com',
        role: req.headers['x-test-role'] || 'owner',
      }),
    };
    req.token = 'test-access-token';
    return next();
  },
}));

const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');

const routes = require('../src/routes');
const AuthService = require('../src/services/authService');
const AuthActionService = require('../src/services/authActionService');
const CustomerService = require('../src/services/customerService');
const ItemService = require('../src/services/itemService');
const InvoiceService = require('../src/services/invoiceService');
const IdempotencyService = require('../src/services/idempotencyService');
const PaymentService = require('../src/services/paymentService');
const ReportingService = require('../src/services/reportingService');
const StripeWebhookService = require('../src/services/stripeWebhookService');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/', routes);

const VALID_ID = '64a1b2c3d4e5f6a7b8c9d010';

describe('All API Controllers & Routes (success & failure scenarios)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('GET /health returns 200', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  describe('User APIs', () => {
    test('POST /api/user/register success & conflict failure', async () => {
      jest.spyOn(AuthService, 'register').mockResolvedValueOnce({
        success: true,
        statusCode: 201,
        message: 'User registered successfully',
        data: { user: { _id: 'u1' }, accessToken: 'at', refreshToken: 'rt' },
      });
      const ok = await request(app).post('/api/user/register').send({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'Password123!',
        phone: '+1234567890',
        address: '123 Main Street',
        base_currency: 'USD',
      });
      expect(ok.status).toBe(201);
      expect(ok.headers['x-auth']).toBe('at');
      expect(ok.headers['x-refresh-token']).toBe('rt');

      jest.spyOn(AuthService, 'register').mockResolvedValueOnce({
        success: false,
        statusCode: 409,
        message: 'Email already exists',
      });
      const fail = await request(app).post('/api/user/register').send({
        name: 'John Doe',
        email: 'john@example.com',
        password: 'Password123!',
        phone: '+1234567890',
        address: '123 Main Street',
        base_currency: 'USD',
      });
      expect(fail.status).toBe(409);
    });

    test('POST /api/user/login success & failure', async () => {
      jest.spyOn(AuthService, 'login').mockResolvedValueOnce({
        success: true,
        statusCode: 200,
        message: 'Login successful',
        data: { user: { _id: 'u1' }, accessToken: 'at', refreshToken: 'rt' },
      });
      const ok = await request(app).post('/api/user/login').send({
        email: 'john@example.com',
        password: 'Password123!',
      });
      expect(ok.status).toBe(200);
      expect(ok.headers['x-auth']).toBe('at');

      jest.spyOn(AuthService, 'login').mockResolvedValueOnce({
        success: false,
        statusCode: 401,
        message: 'Invalid email or password',
      });
      const fail = await request(app).post('/api/user/login').send({
        email: 'john@example.com',
        password: 'wrong',
      });
      expect(fail.status).toBe(401);
    });

    test('POST /api/user/refresh missing token, success & failure', async () => {
      const missing = await request(app).post('/api/user/refresh').send({});
      expect(missing.status).toBe(400);

      jest.spyOn(AuthService, 'refreshToken').mockResolvedValueOnce({
        success: true,
        statusCode: 200,
        message: 'Token refreshed',
        data: { accessToken: 'new-at', refreshToken: 'new-rt' },
      });
      const ok = await request(app).post('/api/user/refresh').send({ refreshToken: 'old-rt' });
      expect(ok.status).toBe(200);
      expect(ok.headers['x-auth']).toBe('new-at');

      jest.spyOn(AuthService, 'refreshToken').mockResolvedValueOnce({
        success: false,
        statusCode: 401,
        message: 'Invalid refresh token',
      });
      const fail = await request(app).post('/api/user/refresh').send({ refreshToken: 'bad-rt' });
      expect(fail.status).toBe(401);
    });

    test('POST /api/user/email-verification/request & confirm', async () => {
      jest.spyOn(AuthActionService, 'requestEmailVerification').mockResolvedValueOnce({
        success: true,
        statusCode: 202,
        message: 'Sent',
        data: null,
      });
      const reqRes = await request(app).post('/api/user/email-verification/request').send({});
      expect(reqRes.status).toBe(200);

      jest.spyOn(AuthActionService, 'confirmEmailVerification').mockResolvedValueOnce({
        success: false,
        statusCode: 400,
        message: 'Invalid token',
      });
      const confFail = await request(app).post('/api/user/email-verification/confirm').send({ token: 'abc12345678901234567890' });
      expect(confFail.status).toBe(400);
    });

    test('POST /api/user/edit success & failure', async () => {
      jest.spyOn(AuthService, 'updateProfile').mockResolvedValueOnce({
        success: true,
        statusCode: 200,
        message: 'Updated',
        data: { user: { name: 'Jane' } },
      });
      const ok = await request(app).post('/api/user/edit').send({
        name: 'Jane Doe',
        phone: '+1234567890',
        address: '123 Main Street',
        base_currency: 'USD',
      });
      expect(ok.status).toBe(200);

      jest.spyOn(AuthService, 'updateProfile').mockResolvedValueOnce({
        success: false,
        statusCode: 400,
        message: 'Update failed',
      });
      const fail = await request(app).post('/api/user/edit').send({
        name: 'Jane Doe',
        phone: '+1234567890',
        address: '123 Main Street',
        base_currency: 'USD',
      });
      expect(fail.status).toBe(400);
    });

    test('DELETE /api/user/logout & logout-all & GET /api/user/user & POST /api/user/verify', async () => {
      jest.spyOn(AuthService, 'logout').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'Logged out', data: null });
      const lo = await request(app).delete('/api/user/logout').send({ refreshToken: 'rt' });
      expect(lo.status).toBe(200);

      jest.spyOn(AuthService, 'logout').mockResolvedValueOnce({ success: false, statusCode: 400, message: 'Logout failed' });
      const loFail = await request(app).delete('/api/user/logout').send({});
      expect(loFail.status).toBe(400);

      jest.spyOn(AuthService, 'logoutAll').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'All logged out', data: null });
      const loa = await request(app).delete('/api/user/logout-all');
      expect(loa.status).toBe(200);

      jest.spyOn(AuthService, 'logoutAll').mockResolvedValueOnce({ success: false, statusCode: 500, message: 'Failed' });
      const loaFail = await request(app).delete('/api/user/logout-all');
      expect(loaFail.status).toBe(500);

      const prof = await request(app).get('/api/user/user');
      expect(prof.status).toBe(200);
      expect(prof.body.data.user.email).toBe('owner@example.com');

      const verMissing = await request(app).post('/api/user/verify').send({});
      expect(verMissing.status).toBe(400);

      jest.spyOn(AuthService, 'verifyUser').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'Valid', data: { user: {} } });
      const verOk = await request(app).post('/api/user/verify').send({ token: 'jwt-token' });
      expect(verOk.status).toBe(200);

      jest.spyOn(AuthService, 'verifyUser').mockResolvedValueOnce({ success: false, statusCode: 401, message: 'Invalid' });
      const verFail = await request(app).post('/api/user/verify').send({ token: 'bad-token' });
      expect(verFail.status).toBe(401);
    });
  });

  describe('Customer APIs', () => {
    test('CRUD and statistics success & failure', async () => {
      jest.spyOn(CustomerService, 'create').mockResolvedValueOnce({ success: false, statusCode: 409, message: 'Duplicate' });
      const createFail = await request(app).post('/api/customer/create').send({
        name: 'Cust',
        email: 'c@example.com',
        phone: '+1234567890',
        address: '123 Main Street',
      });
      expect(createFail.status).toBe(409);

      jest.spyOn(CustomerService, 'getAll').mockResolvedValueOnce({ success: false, statusCode: 500, message: 'DB error' });
      expect((await request(app).get('/api/customer/all')).status).toBe(500);

      jest.spyOn(CustomerService, 'getById').mockResolvedValueOnce({ success: false, statusCode: 404, message: 'Not found' });
      expect((await request(app).get(`/api/customer/${VALID_ID}`)).status).toBe(404);

      jest.spyOn(CustomerService, 'update').mockResolvedValueOnce({ success: false, statusCode: 404, message: 'Not found' });
      expect((await request(app).put(`/api/customer/${VALID_ID}`).send({ name: 'New Name' })).status).toBe(404);

      jest.spyOn(CustomerService, 'delete').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'Deleted', data: null });
      expect((await request(app).delete(`/api/customer/${VALID_ID}`)).status).toBe(200);

      jest.spyOn(CustomerService, 'delete').mockResolvedValueOnce({ success: false, statusCode: 400, message: 'Unpaid invoices' });
      expect((await request(app).delete(`/api/customer/${VALID_ID}`)).status).toBe(400);

      jest.spyOn(CustomerService, 'getStatistics').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'OK', data: { total: 5 } });
      expect((await request(app).get('/api/customer/statistics/overview')).status).toBe(200);

      jest.spyOn(CustomerService, 'getStatistics').mockResolvedValueOnce({ success: false, statusCode: 500, message: 'Failed' });
      expect((await request(app).get('/api/customer/statistics/overview')).status).toBe(500);
    });
  });

  describe('Item APIs', () => {
    test('CRUD, search, category success & failure', async () => {
      jest.spyOn(ItemService, 'create').mockResolvedValueOnce({ success: true, statusCode: 201, message: 'Created', data: { item: { _id: VALID_ID } } });
      expect((await request(app).post('/api/item/create').send({ name: 'Widget', price: 10 })).status).toBe(201);

      jest.spyOn(ItemService, 'create').mockResolvedValueOnce({ success: false, statusCode: 400, message: 'Bad' });
      expect((await request(app).post('/api/item/create').send({ name: 'Widget', price: 10 })).status).toBe(400);

      jest.spyOn(ItemService, 'getAll').mockResolvedValueOnce({ success: false, statusCode: 500, message: 'Error' });
      expect((await request(app).get('/api/item/all')).status).toBe(500);

      jest.spyOn(ItemService, 'search').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'OK', data: { items: [] } });
      expect((await request(app).get('/api/item/search?q=Widget')).status).toBe(200);

      jest.spyOn(ItemService, 'search').mockResolvedValueOnce({ success: false, statusCode: 500, message: 'Err' });
      expect((await request(app).get('/api/item/search?q=Widget')).status).toBe(500);

      jest.spyOn(ItemService, 'getById').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'OK', data: { item: {} } });
      expect((await request(app).get(`/api/item/${VALID_ID}`)).status).toBe(200);

      jest.spyOn(ItemService, 'getById').mockResolvedValueOnce({ success: false, statusCode: 404, message: 'Not found' });
      expect((await request(app).get(`/api/item/${VALID_ID}`)).status).toBe(404);

      jest.spyOn(ItemService, 'update').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'OK', data: { item: {} } });
      expect((await request(app).put(`/api/item/${VALID_ID}`).send({ price: 20 })).status).toBe(200);

      jest.spyOn(ItemService, 'update').mockResolvedValueOnce({ success: false, statusCode: 404, message: 'Not found' });
      expect((await request(app).put(`/api/item/${VALID_ID}`).send({ price: 20 })).status).toBe(404);

      jest.spyOn(ItemService, 'delete').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'OK', data: null });
      expect((await request(app).delete(`/api/item/${VALID_ID}`)).status).toBe(200);

      jest.spyOn(ItemService, 'delete').mockResolvedValueOnce({ success: false, statusCode: 400, message: 'In use' });
      expect((await request(app).delete(`/api/item/${VALID_ID}`)).status).toBe(400);

      jest.spyOn(ItemService, 'getByCategory').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'OK', data: { items: [] } });
      expect((await request(app).get('/api/item/category/consulting')).status).toBe(200);

      jest.spyOn(ItemService, 'getByCategory').mockResolvedValueOnce({ success: false, statusCode: 500, message: 'Err' });
      expect((await request(app).get('/api/item/category/consulting')).status).toBe(500);
    });
  });

  describe('Invoice APIs', () => {
    const validInvoiceBody = {
      customer: VALID_ID,
      issued: '2026-01-01T00:00:00.000Z',
      due: '2026-01-31T00:00:00.000Z',
      items: [{ item: VALID_ID, quantity: 2 }],
    };

    test('create, edit, delivery, statistics, delete, send', async () => {
      jest.spyOn(IdempotencyService, 'execute').mockResolvedValueOnce({
        success: true,
        statusCode: 201,
        message: 'Created',
        data: { invoice: { _id: VALID_ID } },
      });
      const createNew = await request(app)
        .post('/api/invoice/edit')
        .set('Idempotency-Key', 'idem-key-12345')
        .send(validInvoiceBody);
      expect(createNew.status).toBe(201);

      jest.spyOn(InvoiceService, 'createOrUpdate').mockResolvedValueOnce({
        success: false,
        statusCode: 404,
        message: 'Not found',
      });
      const putFail = await request(app).put(`/api/invoice/${VALID_ID}`).send(validInvoiceBody);
      expect(putFail.status).toBe(404);

      jest.spyOn(InvoiceService, 'getDeliveryStatus').mockResolvedValueOnce({
        success: true,
        statusCode: 200,
        message: 'OK',
        data: { delivery: null },
      });
      expect((await request(app).get(`/api/invoice/${VALID_ID}/delivery`)).status).toBe(200);

      jest.spyOn(InvoiceService, 'getStatistics').mockResolvedValueOnce({
        success: true,
        statusCode: 200,
        message: 'OK',
        data: { total: 1 },
      });
      expect((await request(app).get('/api/invoice/statistics')).status).toBe(200);

      jest.spyOn(InvoiceService, 'transitionStatus').mockResolvedValueOnce({
        success: true,
        statusCode: 200,
        message: 'Archived',
        data: { invoice: { status: 'archived' } },
      });
      expect((await request(app).delete(`/api/invoice/${VALID_ID}`)).status).toBe(200);

      jest.spyOn(IdempotencyService, 'execute').mockResolvedValueOnce({
        success: true,
        statusCode: 200,
        message: 'Sent',
        data: { delivery: { status: 'sent' } },
      });
      const sendOk = await request(app)
        .post('/api/invoice/send')
        .set('Idempotency-Key', 'send-key-12345')
        .send({ payment: VALID_ID });
      expect(sendOk.status).toBe(200);
    });
  });

  describe('Payment APIs', () => {
    test('CRUD, status, process, statistics success & failure', async () => {
      jest.spyOn(PaymentService, 'create').mockResolvedValueOnce({ success: true, statusCode: 201, message: 'Created', data: { payment: { _id: VALID_ID } } });
      expect((await request(app).post('/api/payment/create').send({ invoice: VALID_ID, amount: '50' })).status).toBe(201);

      jest.spyOn(PaymentService, 'create').mockResolvedValueOnce({ success: false, statusCode: 400, message: 'Bad' });
      expect((await request(app).post('/api/payment/create').send({ invoice: VALID_ID, amount: '50' })).status).toBe(400);

      jest.spyOn(PaymentService, 'getAll').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'OK', data: { payments: [] } });
      expect((await request(app).get('/api/payment/all')).status).toBe(200);

      jest.spyOn(PaymentService, 'getAll').mockResolvedValueOnce({ success: false, statusCode: 500, message: 'Err' });
      expect((await request(app).get('/api/payment/all')).status).toBe(500);

      jest.spyOn(PaymentService, 'getById').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'OK', data: { payment: {} } });
      expect((await request(app).get(`/api/payment/${VALID_ID}`)).status).toBe(200);

      jest.spyOn(PaymentService, 'getById').mockResolvedValueOnce({ success: false, statusCode: 404, message: 'Not found' });
      expect((await request(app).get(`/api/payment/${VALID_ID}`)).status).toBe(404);

      jest.spyOn(PaymentService, 'updateStatus').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'OK', data: { payment: {} } });
      expect((await request(app).put(`/api/payment/${VALID_ID}/status`).send({ status: 'completed', expectedVersion: 0 })).status).toBe(200);

      jest.spyOn(PaymentService, 'updateStatus').mockResolvedValueOnce({ success: false, statusCode: 409, message: 'Conflict' });
      expect((await request(app).put(`/api/payment/${VALID_ID}/status`).send({ status: 'completed', expectedVersion: 0 })).status).toBe(409);

      jest.spyOn(PaymentService, 'processPayment').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'Processed', data: {} });
      expect((await request(app).post(`/api/payment/${VALID_ID}/process`).send({ paymentMethodId: 'pm_card_visa', type: 'card' })).status).toBe(200);

      jest.spyOn(PaymentService, 'processPayment').mockResolvedValueOnce({ success: false, statusCode: 402, message: 'Card declined' });
      expect((await request(app).post(`/api/payment/${VALID_ID}/process`).send({ paymentMethodId: 'pm_card_visa', type: 'card' })).status).toBe(402);

      jest.spyOn(PaymentService, 'getStatistics').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'OK', data: {} });
      expect((await request(app).get('/api/payment/statistics/overview')).status).toBe(200);

      jest.spyOn(PaymentService, 'getStatistics').mockResolvedValueOnce({ success: false, statusCode: 500, message: 'Err' });
      expect((await request(app).get('/api/payment/statistics/overview')).status).toBe(500);

      jest.spyOn(PaymentService, 'getByStatus').mockResolvedValueOnce({ success: true, statusCode: 200, message: 'OK', data: [] });
      expect((await request(app).get('/api/payment/status/completed')).status).toBe(200);

      jest.spyOn(PaymentService, 'getByStatus').mockResolvedValueOnce({ success: false, statusCode: 400, message: 'Invalid status' });
      expect((await request(app).get('/api/payment/status/unknown')).status).toBe(400);
    });
  });

  describe('Reporting APIs', () => {
    test('all 6 reporting endpoints success & forbidden for staff without permission', async () => {
      const endpoints = [
        ['invoice-aging', 'invoiceAging'],
        ['revenue', 'revenueAnalytics'],
        ['payments', 'paymentAnalytics'],
        ['top-customers', 'topCustomers'],
        ['monthly-trends', 'monthlyTrends'],
        ['outstanding-balances', 'outstandingBalances'],
      ];

      for (const [slug, method] of endpoints) {
        jest.spyOn(ReportingService, method).mockResolvedValueOnce([]);
        const ok = await request(app).get(`/api/reports/${slug}`);
        expect(ok.status).toBe(200);

        const forbidden = await request(app).get(`/api/reports/${slug}`).set('x-test-role', 'guest');
        expect(forbidden.status).toBe(403);
      }
    });
  });

  describe('Stripe Webhook API', () => {
    test('missing signature, valid event, duplicate event, and signature error', async () => {
      const origSecret = process.env.STRIPE_WEBHOOK_SECRET;
      process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';

      const missingSig = await request(app).post('/api/webhooks/stripe').send({});
      expect(missingSig.status).toBe(400);

      jest.spyOn(StripeWebhookService, 'constructEvent').mockReturnValueOnce({ id: 'evt_1', type: 'payment_intent.succeeded' });
      jest.spyOn(StripeWebhookService, 'processEvent').mockResolvedValueOnce({ duplicate: false });
      const ok = await request(app).post('/api/webhooks/stripe').set('stripe-signature', 'sig_1').send({});
      expect(ok.status).toBe(200);
      expect(ok.body.message).toBe('Webhook processed');

      jest.spyOn(StripeWebhookService, 'constructEvent').mockReturnValueOnce({ id: 'evt_1', type: 'payment_intent.succeeded' });
      jest.spyOn(StripeWebhookService, 'processEvent').mockResolvedValueOnce({ duplicate: true });
      const dup = await request(app).post('/api/webhooks/stripe').set('stripe-signature', 'sig_1').send({});
      expect(dup.status).toBe(200);
      expect(dup.body.message).toBe('Duplicate event ignored');

      jest.spyOn(StripeWebhookService, 'constructEvent').mockImplementationOnce(() => {
        throw new Error('Invalid signature');
      });
      const badSig = await request(app).post('/api/webhooks/stripe').set('stripe-signature', 'bad').send({});
      expect(badSig.status).toBe(400);

      const refundError = new Error('Refund requires manual accounting reconciliation');
      refundError.code = 'REFUND_RECONCILIATION_REQUIRED';
      jest.spyOn(StripeWebhookService, 'constructEvent').mockReturnValueOnce({ id: 'evt_refund', type: 'charge.refunded' });
      jest.spyOn(StripeWebhookService, 'processEvent').mockRejectedValueOnce(refundError);
      const refund = await request(app).post('/api/webhooks/stripe').set('stripe-signature', 'sig_refund').send({});
      expect(refund.status).toBe(503);

      process.env.STRIPE_WEBHOOK_SECRET = origSecret;
    });
  });
});
