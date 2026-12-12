// Opt-in: starts its own disposable MongoDB and loopback HTTP server.
jest.mock('stripe', () => () => ({
  paymentIntents: { create: () => { throw new Error('Stripe is excluded from this test'); } },
  webhooks: { constructEvent: () => { throw new Error('Stripe is excluded from this test'); } },
}));
jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({
    sendMail: jest.fn().mockResolvedValue({ accepted: [] }),
  })),
}));

const { MongoMemoryReplSet } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const request = require('supertest');
const bcrypt = require('bcrypt');
const { createHash } = require('crypto');
const nodemailer = require('nodemailer');
const jwt = require('jsonwebtoken');

const integration = process.env.QA_INTERNAL === '1' ? describe : describe.skip;
const password = 'SyntheticPassword123';
const changedPassword = 'SyntheticPassword456';
const users = {};
const state = {};
let mongo;
let server;
let mail;

const idPath = (path) => path.replace(/[a-f\d]{24}/gi, ':id');
const amount = (value) => Number(value && value.$numberDecimal !== undefined ? value.$numberDecimal : value);
const http = async (method, path, { token, body, headers = {}, expected } = {}) => {
  let call = request(server)[method](path).set(headers);
  if (token) call = call.set('Authorization', `Bearer ${token}`);
  if (body !== undefined) call = call.send(body);
  const response = await call;
  process.stdout.write(`QA_HTTP ${JSON.stringify({
    method: method.toUpperCase(),
    path: idPath(path),
    expected,
    actual: response.status,
    success: response.body.success,
    code: response.body.code,
  })}\n`);
  if (expected !== undefined) {
    if (Array.isArray(expected)) expect(expected).toContain(response.status);
    else expect(response.status).toBe(expected);
  }
  expect(response.headers['content-type']).toMatch(/application\/json/);
  return response;
};

const register = async (name, email) => {
  const response = await http('post', '/api/user/register', {
    body: { name, email, password, phone: '1234567890', address: '123 Test Street', base_currency: 'USD' },
    expected: 201,
  });
  return { email, id: response.body.data.user._id, token: response.body.data.accessToken, refresh: response.body.data.refreshToken };
};

integration('isolated internal API integration', () => {
  jest.setTimeout(120000);

  beforeAll(async () => {
    mongo = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
      instanceOpts: [{ ip: '127.0.0.1' }],
    });
    process.env.NODE_ENV = 'test';
    process.env.MONGODB_URL = mongo.getUri('qa_internal');
    process.env.JWT_SECRET = 'qa-isolated-access-secret-123456';
    process.env.JWT_REFRESH_SECRET = 'qa-isolated-refresh-secret-123456';
    process.env.EMAIL_USER = 'qa@example.com';
    process.env.EMAIL_PASS = 'synthetic-only';
    process.env.EMAIL_FROM = 'qa@example.com';
    process.env.FRONTEND_URL = 'http://localhost:3000';
    process.env.STRIPE_SECRET_KEY = '';
    process.env.STRIPE_WEBHOOK_SECRET = '';
    process.env.API_RATE_LIMIT_MAX_REQUESTS = '2000';
    process.env.LOGIN_RATE_LIMIT_MAX_REQUESTS = '200';
    process.env.BCRYPT_SALT_ROUNDS = '4';
    mail = nodemailer.createTransport;

    const app = await require('../src/app')();
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
      listener.on('error', reject);
    });
  });

  afterAll(async () => {
    if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (mongoose.connection.readyState) await mongoose.disconnect();
    if (mongo) await mongo.stop();
  });

  test('registration persists two isolated users and enforces validation and uniqueness', async () => {
    users.a = await register('Alpha Owner', 'alpha.qa@example.com');
    users.b = await register('Bravo Owner', 'bravo.qa@example.com');
    const { User } = require('../models/user');
    const stored = await User.findById(users.a.id).lean();
    expect(stored.role).toBe('owner');
    expect(stored.emailVerified).toBe(false);
    expect(stored.password).not.toBe(password);
    expect(await bcrypt.compare(password, stored.password)).toBe(true);
    await http('post', '/api/user/register', { body: {}, expected: 400 });
    await http('post', '/api/user/register', {
      body: { name: 'Alpha Owner', email: users.a.email, password, phone: '1234567890', address: '123 Test Street', base_currency: 'USD' },
      expected: 409,
    });
  });

  test('login, verify, profile retrieval and update', async () => {
    await http('post', '/api/user/login', { body: { email: users.a.email, password: 'wrong-password' }, expected: 401 });
    const login = await http('post', '/api/user/login', { body: { email: users.a.email, password }, expected: 200 });
    users.a.token = login.body.data.accessToken;
    users.a.refresh = login.body.data.refreshToken;
    expect(JSON.stringify(login.body.data.user)).not.toContain(password);
    await http('post', '/api/user/verify', { body: { token: users.a.token }, expected: 200 });
    const profile = await http('get', '/api/user/user', { token: users.a.token, expected: 200 });
    expect(profile.body.data.user.email).toBe(users.a.email);
    await http('post', '/api/user/edit', {
      token: users.a.token,
      body: { phone: '0987654321', address: '456 Test Avenue', base_currency: 'USD' },
      expected: 200,
    });
    const { User } = require('../models/user');
    expect((await User.findById(users.a.id).lean()).address).toBe('456 Test Avenue');
    await http('post', '/api/user/edit', { token: users.a.token, body: { phone: '1' }, expected: 400 });
    const expired = jwt.sign(
      { _id: users.a.id, type: 'access' },
      process.env.JWT_SECRET,
      { expiresIn: -1 }
    );
    await http('get', '/api/user/user', { token: expired, expected: 401 });
  });

  test('customer create, list, search, update, statistics and tenant isolation', async () => {
    const body = { name: 'Alpha Customer', email: 'customer.qa@example.com', phone: '1234567890', address: '123 Customer Road' };
    const created = await http('post', '/api/customer/create', { token: users.a.token, body, expected: 201 });
    state.customer = created.body.data.customer._id;
    const other = await http('post', '/api/customer/create', {
      token: users.b.token, body: { ...body, name: 'Bravo Customer', email: 'other.qa@example.com' }, expected: 201,
    });
    state.otherCustomer = other.body.data.customer._id;
    await http('post', '/api/customer/create', { token: users.a.token, body: { ...body, email: 'bad' }, expected: 400 });
    const list = await http('get', '/api/customer/all?search=Alpha&page=1&limit=1', { token: users.a.token, expected: 200 });
    expect(list.body.data.customers).toHaveLength(1);
    await http('get', `/api/customer/${state.customer}`, { token: users.a.token, expected: 200 });
    await http('get', `/api/customer/${state.customer}`, { token: users.b.token, expected: 404 });
    await http('get', '/api/customer/not-an-id', { token: users.a.token, expected: 400 });
    await http('put', `/api/customer/${state.customer}`, { token: users.a.token, body: { name: 'Updated Customer' }, expected: 200 });
    const { Customer } = require('../models/customer');
    expect((await Customer.findById(state.customer).lean()).name).toBe('Updated Customer');
    await http('get', '/api/customer/statistics/overview', { token: users.a.token, expected: 200 });
    const temporary = await http('post', '/api/customer/create', {
      token: users.a.token, body: { ...body, email: 'delete.qa@example.com' }, expected: 201,
    });
    await http('delete', `/api/customer/${temporary.body.data.customer._id}`, { token: users.a.token, expected: 200 });
  });

  test('item create, search, category, update, delete and tenant isolation', async () => {
    const body = { name: 'QA Widget', price: '10.00', quantity: 3, category: 'Services' };
    const created = await http('post', '/api/item/create', { token: users.a.token, body, expected: 201 });
    state.item = created.body.data.item._id;
    const other = await http('post', '/api/item/create', { token: users.b.token, body: { ...body, name: 'Bravo Widget' }, expected: 201 });
    state.otherItem = other.body.data.item._id;
    await http('post', '/api/item/create', { token: users.a.token, body: { ...body, price: -1 }, expected: 400 });
    await http('get', '/api/item/all?page=1&limit=10', { token: users.a.token, expected: 200 });
    const search = await http('get', '/api/item/search?q=Widget', { token: users.a.token, expected: 200 });
    expect(search.body.data.items).toHaveLength(1);
    await http('get', '/api/item/category/Services', { token: users.a.token, expected: 200 });
    await http('get', `/api/item/${state.item}`, { token: users.a.token, expected: 200 });
    await http('get', `/api/item/${state.item}`, { token: users.b.token, expected: 404 });
    await http('put', `/api/item/${state.item}`, { token: users.a.token, body: { taxRateBps: 1000 }, expected: 200 });
    const { Item } = require('../models/item');
    expect((await Item.findById(state.item).lean()).taxRateBps).toBe(1000);
    const temp = await http('post', '/api/item/create', { token: users.a.token, body: { ...body, name: 'Temporary Widget' }, expected: 201 });
    await http('delete', `/api/item/${temp.body.data.item._id}`, { token: users.a.token, expected: 200 });
  });

  test('invoice creation, idempotency, calculations, update and tenant isolation', async () => {
    const now = new Date();
    state.invoiceBody = {
      customer: state.customer,
      issued: now.toISOString(),
      due: new Date(now.getTime() + 30 * 86400000).toISOString(),
      items: [{ item: state.item, quantity: 2 }],
      discount: '1.00',
    };
    const headers = { 'Idempotency-Key': 'qa-invoice-create-001' };
    await http('post', '/api/invoice/create', { token: users.a.token, body: state.invoiceBody, expected: 400 });
    const created = await http('post', '/api/invoice/create', { token: users.a.token, body: state.invoiceBody, headers, expected: 201 });
    state.invoice = created.body.data.invoice._id;
    expect(created.body.data.invoice.snapshot.totals).toMatchObject({
      subtotal: '20.00', discount: '1.00', tax: '1.90', total: '20.90',
    });
    const { Invoice } = require('../models/invoice');
    const saved = await Invoice.findById(state.invoice).lean();
    expect(saved.total.toString()).toBe('20.90');
    const replay = await http('post', '/api/invoice/create', { token: users.a.token, body: state.invoiceBody, headers, expected: 201 });
    expect(replay.body.data.invoice._id).toBe(state.invoice);
    expect(await Invoice.countDocuments({ merchant: users.a.id })).toBe(1);
    await http('post', '/api/invoice/create', {
      token: users.a.token, headers, body: { ...state.invoiceBody, discount: '2.00' }, expected: 409,
    });
    await http('post', '/api/invoice/create', {
      token: users.a.token, headers: { 'Idempotency-Key': 'qa-invalid-owner-01' },
      body: { ...state.invoiceBody, customer: state.otherCustomer }, expected: 404,
    });
    await http('post', '/api/invoice/create', {
      token: users.a.token, headers: { 'Idempotency-Key': 'qa-invalid-item-001' },
      body: { ...state.invoiceBody, items: [{ item: state.otherItem, quantity: 1 }] }, expected: 404,
    });
    await http('get', '/api/invoice/all?status=draft&page=1&limit=10', { token: users.a.token, expected: 200 });
    await http('get', `/api/invoice/${state.invoice}`, { token: users.a.token, expected: 200 });
    await http('get', `/api/invoice/${state.invoice}`, { token: users.b.token, expected: 404 });
    await http('get', `/api/invoice/${state.invoice}/delivery`, { token: users.a.token, expected: 200 });
    await http('get', '/api/invoice/statistics', { token: users.a.token, expected: 200 });
    await http('put', `/api/invoice/${state.invoice}`, { token: users.a.token, body: state.invoiceBody, expected: 200 });
    await http('post', '/api/invoice/edit', {
      token: users.a.token, body: { ...state.invoiceBody, invoiceId: state.invoice }, expected: 200,
    });
    await http('patch', `/api/invoice/${state.invoice}/status`, {
      token: users.a.token, body: { status: 'issued' }, expected: 200,
    });
    await http('patch', `/api/invoice/${state.invoice}/status`, {
      token: users.a.token, body: { status: 'issued' }, expected: 409,
    });
  });

  test('payment records, ownership, validation and reporting', async () => {
    const created = await http('post', '/api/payment/create', {
      token: users.a.token, headers: { 'Idempotency-Key': 'qa-payment-001' },
      body: { invoice: state.invoice, amount: '10', currency: 'USD', method: 'cash' }, expected: 201,
    });
    state.payment = created.body.data.payment._id;
    await http('post', '/api/payment/create', {
      token: users.a.token, headers: { 'Idempotency-Key': 'qa-payment-002' },
      body: { invoice: state.invoice, amount: '10' }, expected: 201,
    });
    await http('post', '/api/payment/create', {
      token: users.a.token, body: { invoice: state.invoice, amount: -1 }, expected: 400,
    });
    await http('get', '/api/payment/all', { token: users.a.token, expected: 200 });
    await http('get', `/api/payment/${state.payment}`, { token: users.a.token, expected: 200 });
    await http('get', `/api/payment/${state.payment}`, { token: users.b.token, expected: 404 });
    await http('put', `/api/payment/${state.payment}/status`, { token: users.b.token, body: { status: 'failed', expectedVersion: 0 }, expected: 404 });
    await http('get', '/api/payment/status/pending', { token: users.a.token, expected: 200 });
    await http('put', `/api/payment/${state.payment}/status`, { token: users.a.token, body: { status: 'invalid' }, expected: 400 });
    await http('get', '/api/payment/statistics/overview', { token: users.a.token, expected: 200 });
    for (const slug of ['invoice-aging', 'revenue', 'payments', 'top-customers', 'monthly-trends', 'outstanding-balances']) {
      const report = await http('get', `/api/reports/${slug}`, { token: users.a.token, expected: 200 });
      if (slug === 'revenue') expect(report.body.data.revenueByCurrency).toHaveLength(0);
      if (slug === 'outstanding-balances') {
        expect(amount(report.body.data.outstandingByCurrency[0].outstandingTotal)).toBe(20.9);
      }
      if (slug === 'top-customers') {
        expect(amount(report.body.data.customers[0].total)).toBe(20.9);
      }
    }
    await http('get', '/api/reports/revenue?startDate=not-a-date', { token: users.a.token, expected: 400 });
    const { Payment } = require('../models/payment');
    expect((await Payment.findById(state.payment).lean()).amount.toString()).toBe('10');
  });

  test('partial payment must not mark the entire invoice paid', async () => {
    await http('put', `/api/payment/${state.payment}/status`, {
      token: users.a.token, body: { status: 'completed', expectedVersion: 0 }, expected: 200,
    });
    const { Invoice } = require('../models/invoice');
    const { Payment } = require('../models/payment');
    const invoice = await Invoice.findById(state.invoice).lean();
    const payment = await Payment.findById(state.payment).lean();
    expect(Number(payment.amount.toString())).toBeLessThan(Number(invoice.total.toString()));
    expect(invoice.status).not.toBe('paid');
  });

  test('completed payment persists the amount collected', async () => {
    const { Payment } = require('../models/payment');
    const payment = await Payment.findById(state.payment).lean();
    expect(payment.amount_paid.toString()).toBe('10.00');
  });

  test('archive invoice and retrieve persisted status', async () => {
    await http('delete', `/api/invoice/${state.invoice}`, { token: users.a.token, expected: 200 });
    const { Invoice } = require('../models/invoice');
    expect((await Invoice.findById(state.invoice).lean()).status).toBe('archived');
    await http('get', `/api/invoice/${state.invoice}`, { token: users.a.token, expected: 200 });
  });

  test('refresh rotates tokens and rejects reuse', async () => {
    const refreshed = await http('post', '/api/user/refresh', { body: { refreshToken: users.b.refresh }, expected: 200 });
    expect(refreshed.body.data.refreshToken).not.toBe(users.b.refresh);
    await http('post', '/api/user/refresh', { body: { refreshToken: users.b.refresh }, expected: 401 });
    const login = await http('post', '/api/user/login', { body: { email: users.b.email, password }, expected: 200 });
    users.b.token = login.body.data.accessToken;
  });

  test('change password invalidates the old access token and persists the new hash', async () => {
    await http('patch', '/api/user/change-password', {
      token: users.a.token,
      body: { email: users.a.email, currentPassword: 'wrong-password', newPassword: changedPassword, confirmPassword: changedPassword },
      expected: 400,
    });
    await http('patch', '/api/user/change-password', {
      token: users.a.token,
      body: { email: users.a.email, currentPassword: password, newPassword: changedPassword, confirmPassword: changedPassword },
      expected: 200,
    });
    await http('get', '/api/user/user', { token: users.a.token, expected: 401 });
    await http('post', '/api/user/login', { body: { email: users.a.email, password }, expected: 401 });
    const login = await http('post', '/api/user/login', { body: { email: users.a.email, password: changedPassword }, expected: 200 });
    users.a.token = login.body.data.accessToken;
    users.a.refresh = login.body.data.refreshToken;
  });

  test('email verification uses a fake mail transport and consumes a one-time token', async () => {
    expect(jest.isMockFunction(nodemailer.createTransport)).toBe(true);
    await http('post', '/api/user/email-verification/request', { token: users.b.token, expected: 200 });
    const transport = mail.mock.results[0].value;
    const text = transport.sendMail.mock.calls[0][0].text;
    const token = new URL(text.match(/http:\/\/\S+/)[0]).searchParams.get('token');
    await http('post', '/api/user/email-verification/confirm', { body: { token }, expected: 200 });
    const { User } = require('../models/user');
    expect((await User.findById(users.b.id).lean()).emailVerified).toBe(true);
    await http('post', '/api/user/email-verification/confirm', { body: { token }, expected: 400 });
  });

  test('reset token is hashed, expires, is consumed once, and invalidates sessions', async () => {
    expect(jest.isMockFunction(nodemailer.createTransport)).toBe(true);
    // Isolate this flow from the preceding verification flow's shared IP quota.
    await require('../src/middlewares/rateLimiter').recoveryRateLimiter.resetKey('127.0.0.1');
    const registered = await http('post', '/api/user/password-reset/request', { body: { email: users.b.email }, expected: 200 });
    const unknown = await http('post', '/api/user/password-reset/request', { body: { email: 'unknown.qa@example.com' }, expected: 200 });
    expect(registered.body.message).toBe(unknown.body.message);
    const transport = mail.mock.results[0].value;
    const text = transport.sendMail.mock.calls[0][0].text;
    const link = text.match(/http:\/\/\S+/)[0];
    const token = new URL(link).searchParams.get('token');
    const { AuthActionToken } = require('../models/authActionToken');
    const action = await AuthActionToken.findOne({ userId: users.b.id, purpose: 'password_reset' }).select('+tokenHash').lean();
    expect(action.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(action.expiresAt.getTime()).toBeGreaterThan(Date.now());
    await http('post', '/api/user/password-reset/confirm', {
      body: { token, password: changedPassword, confirmPassword: changedPassword }, expected: 200,
    });
    expect((await AuthActionToken.findById(action._id).lean()).usedAt).toBeTruthy();
    await http('post', '/api/user/password-reset/confirm', { body: { token, password: changedPassword }, expected: 400 });
    const expiredToken = 'q'.repeat(43);
    await AuthActionToken.create({
      userId: users.b.id,
      purpose: 'password_reset',
      tokenHash: createHash('sha256').update(expiredToken).digest('hex'),
      expiresAt: new Date(Date.now() - 60000),
    });
    await http('post', '/api/user/password-reset/confirm', {
      body: { token: expiredToken, password: changedPassword }, expected: 400,
    });
    await http('get', '/api/user/user', { token: users.b.token, expected: 401 });
    await http('post', '/api/user/login', { body: { email: users.b.email, password }, expected: 401 });
    const login = await http('post', '/api/user/login', { body: { email: users.b.email, password: changedPassword }, expected: 200 });
    users.b.token = login.body.data.accessToken;
    expect(transport.sendMail).toHaveBeenCalledTimes(1);
  });

  test('logout and logout-all revoke access', async () => {
    await http('delete', '/api/user/logout', { token: users.a.token, body: { refreshToken: users.a.refresh }, expected: 200 });
    await http('get', '/api/user/user', { token: users.a.token, expected: 401 });
    await http('delete', '/api/user/logout-all', { token: users.b.token, expected: 200 });
    await http('get', '/api/user/user', { token: users.b.token, expected: 401 });
  });
});
