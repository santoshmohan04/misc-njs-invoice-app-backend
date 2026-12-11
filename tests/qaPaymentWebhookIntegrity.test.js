jest.mock('dotenv', () => ({ config: () => ({ parsed: {} }) }));
jest.mock('stripe', () => () => ({
  paymentIntents: { create: () => { throw new Error('Stripe must not be called'); } },
  webhooks: { constructEvent: () => { throw new Error('Stripe must not be called'); } },
}));
jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({ sendMail: () => { throw new Error('SMTP must not be called'); } })),
}));

const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const request = require('supertest');
const integration = process.env.QA_INTERNAL === '1' ? describe : describe.skip;

integration('webhook settlement integrity on disposable MongoDB', () => {
  let replicaSet;
  let server;
  let token;
  let merchant;
  let Invoice;
  let Payment;
  let ProcessedWebhookEvent;
  let webhook;

  beforeAll(async () => {
    replicaSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
      instanceOpts: [{ ip: '127.0.0.1' }],
    });
    process.env.NODE_ENV = 'test';
    process.env.MONGODB_URL = replicaSet.getUri('qa_webhook_integrity');
    process.env.JWT_SECRET = 'qa-isolated-access-secret-123456';
    process.env.JWT_REFRESH_SECRET = 'qa-isolated-refresh-secret-123456';
    process.env.STRIPE_SECRET_KEY = 'sk_test_synthetic';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_synthetic';
    process.env.BCRYPT_SALT_ROUNDS = '4';
    const app = await require('../src/app')();
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
      listener.on('error', reject);
    });
    const registered = await request(server).post('/api/user/register').send({
      name: 'Webhook Owner', email: 'webhook.qa@example.com', password: 'SyntheticPassword123',
      phone: '1234567890', address: '123 Test Street', base_currency: 'USD',
    });
    expect(registered.status).toBe(201);
    token = registered.body.data.accessToken;
    merchant = registered.body.data.user._id;
    ({ Invoice } = require('../models/invoice'));
    ({ Payment } = require('../models/payment'));
    ({ ProcessedWebhookEvent } = require('../models/processedWebhookEvent'));
    webhook = require('../src/services/stripeWebhookService');
  }, 120000);

  afterAll(async () => {
    if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (mongoose.connection.readyState) await mongoose.disconnect();
    if (replicaSet) await replicaSet.stop();
  });

  beforeEach(async () => {
    await Payment.deleteMany({});
    await Invoice.deleteMany({});
    await ProcessedWebhookEvent.deleteMany({});
  });

  async function fixture() {
    const invoice = await Invoice.create({
      number: `INV-${new mongoose.Types.ObjectId()}`, merchant, customer: new mongoose.Types.ObjectId(),
      subtotal: '20.90', discount: '0', tax: '0', total: '20.90', currency: 'USD', currencyPrecision: 2,
      issued: new Date(), due: new Date(), status: 'issued', items: [],
    });
    const response = await request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `webhook-${new mongoose.Types.ObjectId()}`)
      .send({ invoice: String(invoice._id), amount: '10', currency: 'USD', method: 'cash' });
    expect(response.status).toBe(201);
    const paymentId = response.body.data.payment._id;
    const intent = { id: 'pi_synthetic', currency: 'usd', amount: 1000, amount_received: 1000, metadata: { paymentId } };
    return {
      invoice, paymentId,
      success: { id: `evt_success_${paymentId}`, type: 'payment_intent.succeeded', data: { object: intent } },
      failure: { id: `evt_failed_${paymentId}`, type: 'payment_intent.payment_failed', data: { object: intent } },
    };
  }

  test('a failure delivered after success cannot reverse collected money', async () => {
    const { invoice, paymentId, success, failure } = await fixture();
    await webhook.processEvent(success);
    await webhook.processEvent(failure);
    const payment = await Payment.findById(paymentId);
    const saved = await Invoice.findById(invoice._id);
    expect(payment.status).toBe('completed');
    expect(Number(payment.amount_paid)).toBe(10);
    expect(saved.amount_paid.toString()).toBe('10.00');
    expect(saved.amount_due.toString()).toBe('10.90');
    expect(await ProcessedWebhookEvent.countDocuments({ eventId: failure.id })).toBe(1);
  });

  test('concurrent success and failure converge to one successful settlement', async () => {
    const { invoice, paymentId, success, failure } = await fixture();
    const outcomes = await Promise.allSettled([webhook.processEvent(success), webhook.processEvent(failure)]);
    expect(outcomes.map((item) => item.status)).toEqual(['fulfilled', 'fulfilled']);
    expect((await Payment.findById(paymentId)).status).toBe('completed');
    const saved = await Invoice.findById(invoice._id);
    expect(saved.amount_paid.toString()).toBe('10.00');
    expect(saved.amount_due.toString()).toBe('10.90');
    expect(await ProcessedWebhookEvent.countDocuments()).toBe(2);
  });

  test('a stale failure read is retried after a concurrent completion', async () => {
    const { invoice, paymentId, failure } = await fixture();
    const original = Payment.findById.bind(Payment);
    let readDone;
    let releaseRead;
    let blocked = false;
    const read = new Promise((resolve) => { readDone = resolve; });
    const release = new Promise((resolve) => { releaseRead = resolve; });
    jest.spyOn(Payment, 'findById').mockImplementation((id) => {
      const query = original(id);
      if (!blocked) {
        blocked = true;
        const then = query.then.bind(query);
        query.then = (resolve, reject) => then(async (payment) => {
          readDone();
          await release;
          return payment;
        }).then(resolve, reject);
      }
      return query;
    });
    try {
      const failureRequest = webhook.processEvent(failure);
      await read;
      const completion = await request(server).put(`/api/payment/${paymentId}/status`)
        .set('Authorization', `Bearer ${token}`).send({ status: 'completed', expectedVersion: 0 });
      expect(completion.status).toBe(200);
      releaseRead();
      await failureRequest;
      expect((await Payment.findById(paymentId)).status).toBe('completed');
      const saved = await Invoice.findById(invoice._id);
      expect(saved.amount_paid.toString()).toBe('10.00');
      expect(saved.amount_due.toString()).toBe('10.90');
    } finally {
      releaseRead();
      jest.restoreAllMocks();
    }
  });

  test('event marker failure rolls back settlement and permits a retry', async () => {
    const { invoice, paymentId, success } = await fixture();
    const create = jest.spyOn(ProcessedWebhookEvent, 'create').mockRejectedValueOnce(new Error('synthetic marker failure'));
    await expect(webhook.processEvent(success)).rejects.toThrow('synthetic marker failure');
    create.mockRestore();
    expect(await ProcessedWebhookEvent.countDocuments({ eventId: success.id })).toBe(0);
    expect((await Payment.findById(paymentId)).status).toBe('pending');
    expect((await Invoice.findById(invoice._id)).amount_paid.toString()).toBe('0.00');
    await expect(webhook.processEvent(success)).resolves.toEqual({ processed: true, duplicate: false });
    expect((await Invoice.findById(invoice._id)).amount_paid.toString()).toBe('10.00');
  });

  test('concurrent duplicate success events create one marker and collect once', async () => {
    const { invoice, paymentId, success } = await fixture();
    const outcomes = await Promise.all([webhook.processEvent(success), webhook.processEvent(success)]);
    expect(outcomes.filter((item) => item.duplicate)).toHaveLength(1);
    expect(await ProcessedWebhookEvent.countDocuments({ eventId: success.id })).toBe(1);
    expect((await Payment.findById(paymentId)).status).toBe('completed');
    expect((await Invoice.findById(invoice._id)).amount_paid.toString()).toBe('10.00');
  });

  test('a delayed completion cannot undo a later cancellation', async () => {
    const { invoice, paymentId } = await fixture();
    const status = (value, version) => request(server).put(`/api/payment/${paymentId}/status`)
      .set('Authorization', `Bearer ${token}`).send({ status: value, expectedVersion: version });
    expect((await status('completed', 0)).status).toBe(200);
    expect((await status('completed', 0)).status).toBe(200);
    expect((await status('cancelled', 1)).status).toBe(200);
    const stale = await status('completed', 0);
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('STALE_PAYMENT_STATUS_VERSION');
    const payment = await Payment.findById(paymentId);
    expect(payment.status).toBe('cancelled');
    expect(payment.statusVersion).toBe(2);
    expect((await Invoice.findById(invoice._id)).amount_due.toString()).toBe('20.90');
    expect((await status('completed', 2)).status).toBe(200);
    expect((await Invoice.findById(invoice._id)).amount_paid.toString()).toBe('10.00');
  });

  test('conflicting concurrent status transitions use one version only', async () => {
    const { invoice, paymentId } = await fixture();
    const status = (value) => request(server).put(`/api/payment/${paymentId}/status`)
      .set('Authorization', `Bearer ${token}`).send({ status: value, expectedVersion: 0 });
    const responses = await Promise.all([status('completed'), status('cancelled')]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const payment = await Payment.findById(paymentId);
    const saved = await Invoice.findById(invoice._id);
    expect(payment.statusVersion).toBe(1);
    expect(saved.amount_paid.toString()).toBe(payment.status === 'completed' ? '10.00' : '0.00');
  });

  test('archived invoice reversal remains archived and appears in outstanding reports', async () => {
    const { invoice, paymentId } = await fixture();
    await Invoice.updateOne({ _id: invoice._id }, { $set: { issued: new Date(Date.now() - 400 * 86400000) } });
    const status = (value, version) => request(server).put(`/api/payment/${paymentId}/status`)
      .set('Authorization', `Bearer ${token}`).send({ status: value, expectedVersion: version });
    expect((await status('completed', 0)).status).toBe(200);
    const archive = await request(server).patch(`/api/invoice/${invoice._id}/status`)
      .set('Authorization', `Bearer ${token}`).send({ status: 'archived', reason: 'Synthetic test' });
    expect(archive.status).toBe(200);
    expect((await status('cancelled', 1)).status).toBe(200);
    const saved = await Invoice.findById(invoice._id);
    expect(saved.status).toBe('archived');
    expect(saved.archivedReversalOutstanding).toBe(true);
    expect(saved.amount_paid.toString()).toBe('0.00');
    expect(saved.amount_due.toString()).toBe('20.90');
    const outstanding = await request(server).get('/api/reports/outstanding-balances')
      .set('Authorization', `Bearer ${token}`);
    const aging = await request(server).get('/api/reports/invoice-aging')
      .set('Authorization', `Bearer ${token}`);
    expect(outstanding.status).toBe(200);
    expect(outstanding.body.data.outstandingByCurrency[0].outstandingTotal).toBe('20.90');
    expect(aging.status).toBe(200);
    expect(aging.body.data.buckets[0].outstanding).toBe('20.90');
  });
});
