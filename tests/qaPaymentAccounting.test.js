// Opt in: uses a disposable replica set and never invokes external providers.
jest.mock('stripe', () => () => ({
  paymentIntents: { create: () => { throw new Error('Stripe is excluded from this test'); } },
  webhooks: { constructEvent: () => { throw new Error('Stripe is excluded from this test'); } },
}));
jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({ sendMail: jest.fn().mockResolvedValue({ accepted: [] }) })),
}));

const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const request = require('supertest');
const { toMinorUnits } = require('../src/utils/money');
const { AuditLog } = require('../models/auditLog');

const integration = process.env.QA_INTERNAL === '1' ? describe : describe.skip;

integration('payment accounting on a disposable replica set', () => {
  let replicaSet;
  let server;
  let token;
  let merchant;
  let Invoice;
  let Payment;
  const versions = new Map();

  beforeAll(async () => {
    replicaSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
      instanceOpts: [{ ip: '127.0.0.1' }],
    });
    process.env.NODE_ENV = 'test';
    process.env.MONGODB_URL = replicaSet.getUri('qa_payment');
    process.env.JWT_SECRET = 'qa-isolated-access-secret-123456';
    process.env.JWT_REFRESH_SECRET = 'qa-isolated-refresh-secret-123456';
    process.env.API_RATE_LIMIT_MAX_REQUESTS = '2000';
    process.env.BCRYPT_SALT_ROUNDS = '4';
    const app = await require('../src/app')();
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
      listener.on('error', reject);
    });
    const registration = await request(server).post('/api/user/register').send({
      name: 'Payment Owner', email: 'payment.qa@example.com', password: 'SyntheticPassword123',
      phone: '1234567890', address: '123 Test Street', base_currency: 'USD',
    });
    expect(registration.status).toBe(201);
    token = registration.body.data.accessToken;
    merchant = registration.body.data.user._id;
    ({ Invoice } = require('../models/invoice'));
    ({ Payment } = require('../models/payment'));
  }, 120000);

  afterAll(async () => {
    if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (mongoose.connection.readyState) await mongoose.disconnect();
    if (replicaSet) await replicaSet.stop();
  });

  beforeEach(async () => {
    versions.clear();
    await Payment.deleteMany({});
    await Invoice.deleteMany({});
    await AuditLog.deleteMany({});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function invoice(total = '20.90') {
    return Invoice.create({
      number: `INV-${new mongoose.Types.ObjectId()}`, merchant, customer: new mongoose.Types.ObjectId(),
      subtotal: total, discount: '0', tax: '0', total, currency: 'USD', currencyPrecision: 2,
      issued: new Date(), due: new Date(Date.now() + 86400000), status: 'issued', items: [],
    });
  }

  async function create(invoiceId, amount, status = 'pending', method = 'cash') {
    const response = await request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `qa-${new mongoose.Types.ObjectId()}`)
      .send({ invoice: String(invoiceId), amount: String(amount), currency: 'USD', method, status });
    expect(response.status).toBe(201);
    return response.body.data.payment;
  }

  async function status(paymentId, value, reason) {
    const response = await request(server).put(`/api/payment/${paymentId}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        status: value,
        expectedVersion: versions.get(paymentId) ?? 0,
        ...(reason ? { reason } : {}),
      });
    if (response.status === 200) versions.set(paymentId, response.body.data.payment.statusVersion);
    return response;
  }

  test('partial completion records the collected amount and outstanding report', async () => {
    const bill = await invoice();
    const payment = await create(bill._id, 10);
    expect((await status(payment._id, 'completed')).status).toBe(200);
    expect((await Invoice.findById(bill._id)).status).toBe('issued');
    expect((await Payment.findById(payment._id)).amount_paid.toString()).toBe('10.00');
    const revenue = await request(server).get('/api/reports/revenue').set('Authorization', `Bearer ${token}`);
    const outstanding = await request(server).get('/api/reports/outstanding-balances').set('Authorization', `Bearer ${token}`);
    expect(revenue.status).toBe(200);
    expect(outstanding.status).toBe(200);
    expect(Number(revenue.body.data.revenueByCurrency[0].totalRevenue)).toBeCloseTo(10);
    expect(Number(outstanding.body.data.outstandingByCurrency[0].outstandingTotal)).toBeCloseTo(10.90);
  });

  test('remaining payment settles the invoice without duplicating reports', async () => {
    const bill = await invoice();
    const first = await create(bill._id, 10);
    expect((await status(first._id, 'completed')).status).toBe(200);
    const second = await create(bill._id, 10.90);
    expect((await status(second._id, 'completed')).status).toBe(200);
    expect((await Invoice.findById(bill._id)).status).toBe('paid');
    expect(await Payment.countDocuments({ invoice: bill._id, status: 'completed' })).toBe(2);
    expect((await Payment.findById(first._id)).amount_due.toString()).toBe('0.00');
    expect((await Payment.findById(second._id)).amount_due.toString()).toBe('0.00');
    const revenue = await request(server).get('/api/reports/revenue').set('Authorization', `Bearer ${token}`);
    expect(Number(revenue.body.data.revenueByCurrency[0].totalRevenue)).toBeCloseTo(20.90);
    const outstanding = await request(server).get('/api/reports/outstanding-balances').set('Authorization', `Bearer ${token}`);
    expect(outstanding.body.data.outstandingByCurrency).toHaveLength(0);
  });

  test('multiple partial payments settle to the exact total', async () => {
    const bill = await invoice();
    for (const amount of [5, 5, 10.90]) {
      const payment = await create(bill._id, amount);
      expect((await status(payment._id, 'completed')).status).toBe(200);
    }
    const payments = await Payment.find({ invoice: bill._id, status: 'completed' });
    expect(payments).toHaveLength(3);
    expect(payments.reduce((sum, payment) => sum + toMinorUnits(payment.amount_paid, 2), 0n)).toBe(2090n);
    expect((await Invoice.findById(bill._id)).status).toBe('paid');
  });

  test('one full payment completes and duplicate completion is idempotent', async () => {
    const bill = await invoice();
    const payment = await create(bill._id, 20.90);
    expect((await status(payment._id, 'completed')).status).toBe(200);
    expect((await status(payment._id, 'completed')).status).toBe(200);
    expect((await Invoice.findById(bill._id)).status).toBe('paid');
    expect((await Payment.findById(payment._id)).amount_paid.toString()).toBe('20.90');
  });

  test('a payment created completed records its collected amount', async () => {
    const bill = await invoice();
    const payment = await create(bill._id, 10, 'completed');
    expect((await Invoice.findById(bill._id)).status).toBe('issued');
    expect((await Payment.findById(payment._id)).amount_paid.toString()).toBe('10.00');
  });

  test('reports preserve partial revenue and the remaining outstanding balance', async () => {
    const bill = await invoice();
    const payment = await create(bill._id, 10);
    expect((await status(payment._id, 'completed')).status).toBe(200);
    const revenue = await request(server).get('/api/reports/revenue').set('Authorization', `Bearer ${token}`);
    const outstanding = await request(server).get('/api/reports/outstanding-balances').set('Authorization', `Bearer ${token}`);
    expect(revenue.status).toBe(200);
    expect(outstanding.status).toBe(200);
    expect(Number(revenue.body.data.revenueByCurrency[0].totalRevenue)).toBeCloseTo(10);
    expect(outstanding.body.data.outstandingByCurrency).toHaveLength(1);
    expect(Number(outstanding.body.data.outstandingByCurrency[0].outstandingTotal)).toBeCloseTo(10.90);
  });

  test.each(['pending', 'failed', 'cancelled'])('%s does not collect money', async (value) => {
    const bill = await invoice();
    const payment = await create(bill._id, 10);
    expect((await status(payment._id, value)).status).toBe(200);
    expect((await Invoice.findById(bill._id)).status).toBe('issued');
    expect((await Payment.findById(payment._id)).amount_paid.toString()).toBe('0');
    expect((await Payment.findById(payment._id)).amount_due.toString()).toBe('20.90');
  });

  test('overpayment is rejected without changing the payment or invoice', async () => {
    const bill = await invoice();
    const overpayment = await request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`).set('Idempotency-Key', 'qa-overpayment')
      .send({ invoice: String(bill._id), amount: '21', currency: 'USD' });
    expect(overpayment.status).toBe(409);
    const payment = await create(bill._id, 15);
    const other = await create(bill._id, 10);
    expect((await status(other._id, 'completed')).status).toBe(200);
    expect((await status(payment._id, 'completed')).status).toBe(409);
    expect((await Invoice.findById(bill._id)).status).toBe('issued');
    expect((await Payment.findById(payment._id)).status).toBe('pending');
  });

  test('currency precision rejects fractional JPY and supports three-decimal KWD', async () => {
    const yen = await invoice('20');
    await Invoice.updateOne({ _id: yen._id }, { $set: { currency: 'JPY', currencyPrecision: 0 } });
    const fractional = await request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`).set('Idempotency-Key', 'qa-yen-payment')
      .send({ invoice: String(yen._id), amount: '10.5', currency: 'JPY' });
    expect(fractional.status).toBe(400);
    expect(await Payment.countDocuments({ invoice: yen._id })).toBe(0);
    const wholeYen = await request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`).set('Idempotency-Key', 'qa-whole-yen-payment')
      .send({ invoice: String(yen._id), amount: '1', currency: 'JPY', method: 'cash' });
    expect(wholeYen.status).toBe(201);
    expect((await status(wholeYen.body.data.payment._id, 'completed')).status).toBe(200);
    expect((await Invoice.findById(yen._id)).amount_due.toString()).toBe('19');
    const dinar = await invoice('20.900');
    await Invoice.updateOne({ _id: dinar._id }, { $set: { currency: 'KWD', currencyPrecision: 3 } });
    const small = await request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`).set('Idempotency-Key', 'qa-dinar-payment')
      .send({ invoice: String(dinar._id), amount: '0.001', currency: 'KWD', method: 'cash' });
    expect(small.status).toBe(201);
    expect((await status(small.body.data.payment._id, 'completed')).status).toBe(200);
    const saved = await Invoice.findById(dinar._id);
    expect(saved.amount_paid.toString()).toBe('0.001');
    expect(saved.amount_due.toString()).toBe('20.899');
    const dollars = await invoice('20.00');
    const dollarPayment = await create(dollars._id, '0.01');
    expect((await status(dollarPayment._id, 'completed')).status).toBe(200);
    expect((await Invoice.findById(dollars._id)).amount_due.toString()).toBe('19.99');
    const revenue = await request(server).get('/api/reports/revenue').set('Authorization', `Bearer ${token}`);
    expect(Object.fromEntries(revenue.body.data.revenueByCurrency.map((row) => [row.currency, Number(row.totalRevenue)])))
      .toEqual({ JPY: 1, KWD: 0.001, USD: 0.01 });
    const statistics = await request(server).get('/api/payment/statistics/overview').set('Authorization', `Bearer ${token}`);
    expect(statistics.body.data.totalAmount).toBeNull();
    expect(statistics.body.data.byCurrency).toHaveLength(3);
  });

  test('large decimal payment is exact in storage, invoice, and revenue', async () => {
    const bill = await invoice('12345678901234.56');
    const unsafeNumber = await request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`).set('Idempotency-Key', 'unsafe-numeric-amount')
      .send({ invoice: String(bill._id), amount: 12345678901234.56, currency: 'USD' });
    expect(unsafeNumber.status).toBe(400);
    const payment = await create(bill._id, '12345678901234.56');
    expect(payment.amount).toBe('12345678901234.56');
    expect((await status(payment._id, 'completed')).status).toBe(200);
    const raw = await Payment.collection.findOne({ _id: new mongoose.Types.ObjectId(payment._id) });
    expect(raw.amount._bsontype).toBe('Decimal128');
    expect(raw.amount_paid.toString()).toBe('12345678901234.56');
    expect((await Invoice.findById(bill._id)).amount_paid.toString()).toBe('12345678901234.56');
    const revenue = await request(server).get('/api/reports/revenue').set('Authorization', `Bearer ${token}`);
    expect(revenue.status).toBe(200);
    expect(revenue.body.data.revenueByCurrency[0].totalRevenue).toBe('12345678901234.56');
  });

  test.each([
    ['missing', { amount: 10 }],
    ['legacy double', { amount: 10, amount_paid: 10 }],
  ])('%s historical collection is not inferred or silently converted', async (_label, fields) => {
    const bill = await invoice();
    const raw = {
      invoice: bill._id, merchant: new mongoose.Types.ObjectId(merchant), status: 'completed',
      currency: 'USD', ...fields,
    };
    const inserted = await Payment.collection.insertOne(raw);
    const before = await Payment.collection.findOne({ _id: inserted.insertedId });
    const pending = await request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`).set('Idempotency-Key', `history-${inserted.insertedId}`)
      .send({ invoice: String(bill._id), amount: '1', currency: 'USD', method: 'cash' });
    expect(pending.status).toBe(409);
    expect(pending.body.code).toBe('ACCOUNTING_RECONCILIATION_REQUIRED');
    const revenue = await request(server).get('/api/reports/revenue').set('Authorization', `Bearer ${token}`);
    expect(revenue.status).toBe(409);
    expect(revenue.body.code).toBe('ACCOUNTING_RECONCILIATION_REQUIRED');
    expect(await Payment.collection.findOne({ _id: inserted.insertedId })).toEqual(before);
    const saved = await Invoice.findById(bill._id);
    expect(saved.amount_paid.toString()).toBe('0');
    expect(saved.amount_due.toString()).toBe('20.90');
  });

  test('currency-mismatched historical payments block reports and new settlement', async () => {
    const bill = await invoice();
    await Payment.collection.insertOne({
      invoice: bill._id, merchant: new mongoose.Types.ObjectId(merchant), status: 'completed',
      amount: mongoose.Types.Decimal128.fromString('10'),
      amount_paid: mongoose.Types.Decimal128.fromString('10'),
      amount_due: mongoose.Types.Decimal128.fromString('10.90'), currency: 'EUR',
    });
    const response = await request(server).get('/api/reports/revenue').set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('ACCOUNTING_RECONCILIATION_REQUIRED');
    const pending = await request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`).set('Idempotency-Key', 'legacy-currency-mismatch')
      .send({ invoice: String(bill._id), amount: '1', currency: 'USD', method: 'cash' });
    expect(pending.status).toBe(409);
  });

  test('paid invoice without settlement evidence is not silently rewritten', async () => {
    const bill = await invoice();
    await Invoice.updateOne({ _id: bill._id }, {
      $set: { status: 'paid', amount_paid: '20.90', amount_due: '0.00' },
    });
    const report = await request(server).get('/api/reports/outstanding-balances').set('Authorization', `Bearer ${token}`);
    expect(report.status).toBe(409);
    const pending = await request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`).set('Idempotency-Key', 'paid-without-payment')
      .send({ invoice: String(bill._id), amount: '1', currency: 'USD' });
    expect(pending.status).toBe(409);
    const saved = await Invoice.findById(bill._id);
    expect(saved.status).toBe('paid');
    expect(saved.amount_paid.toString()).toBe('20.90');
    expect(saved.amount_due.toString()).toBe('0.00');
    expect(await Payment.countDocuments({ invoice: bill._id })).toBe(0);
  });

  test('concurrent completion of one payment collects it once', async () => {
    const bill = await invoice();
    const payment = await create(bill._id, 10);
    const results = await Promise.all([status(payment._id, 'completed'), status(payment._id, 'completed')]);
    expect(results.map((result) => result.status)).toEqual([200, 200]);
    expect((await Payment.findById(payment._id)).amount_paid.toString()).toBe('10.00');
    expect((await Invoice.findById(bill._id)).status).toBe('issued');
  });

  test('concurrent separate settlements cannot exceed the invoice total', async () => {
    const bill = await invoice();
    const first = await create(bill._id, 10);
    const second = await create(bill._id, 15);
    const results = await Promise.all([status(first._id, 'completed'), status(second._id, 'completed')]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const payments = await Payment.find({ invoice: bill._id, status: 'completed' });
    expect(payments).toHaveLength(1);
    const saved = await Invoice.findById(bill._id);
    expect(toMinorUnits(saved.amount_paid, 2)).toBe(toMinorUnits(payments[0].amount, 2));
    expect(toMinorUnits(saved.amount_due, 2)).toBe(2090n - toMinorUnits(payments[0].amount, 2));
  });

  test('creation idempotency key replays the same record and rejects changed requests', async () => {
    const bill = await invoice();
    const body = { invoice: String(bill._id), amount: '10', currency: 'USD', method: 'cash' };
    const send = (payload) => request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`).set('Idempotency-Key', 'qa-payment-key').send(payload);
    const missing = await request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`).send(body);
    expect(missing.status).toBe(400);
    const [first, replay] = await Promise.all([send(body), send(body)]);
    const conflict = await send({ ...body, amount: '11' });
    expect([first.status, replay.status, conflict.status]).toEqual([201, 201, 409]);
    expect(first.body.data.payment._id).toBe(replay.body.data.payment._id);
    expect(await Payment.countDocuments({ invoice: bill._id })).toBe(1);
    expect(await AuditLog.countDocuments({
      entityType: 'payment', entityId: first.body.data.payment._id, action: 'payment.created',
    })).toBe(1);
  });

  test('a failed transactional settlement audit write rolls back payment completion', async () => {
    const bill = await invoice();
    const payment = await create(bill._id, 10);
    jest.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('synthetic audit failure'));
    const response = await status(payment._id, 'completed');
    expect(response.status).toBe(503);
    expect((await Payment.findById(payment._id)).status).toBe('pending');
    expect(toMinorUnits((await Invoice.findById(bill._id)).amount_paid, 2)).toBe(0n);
  });

  test('invoice write failure rolls back the payment status', async () => {
    const bill = await invoice();
    const payment = await create(bill._id, 10);
    const save = jest.spyOn(Invoice.prototype, 'save').mockRejectedValueOnce(new Error('synthetic invoice write failure'));
    try {
      expect((await status(payment._id, 'completed')).status).toBe(503);
    } finally {
      save.mockRestore();
    }
    expect((await Payment.findById(payment._id)).status).toBe('pending');
    const saved = await Invoice.findById(bill._id);
    expect(saved.status).toBe('issued');
    expect(toMinorUnits(saved.amount_paid, 2)).toBe(0n);
    expect(saved.amount_due.toString()).toBe('20.90');
  });

  test('all reporting aggregates agree with completed payments without multiplying invoices', async () => {
    const bill = await invoice();
    const { Customer } = require('../models/customer');
    const customer = await Customer.create({
      name: 'Report Customer', email: 'reports.qa@example.com', phone: '12345678', merchant,
    });
    await Invoice.updateOne({ _id: bill._id }, { $set: { customer: customer._id } });
    const first = await create(bill._id, 4);
    const second = await create(bill._id, 6);
    const failed = await create(bill._id, 3);
    expect((await status(first._id, 'completed')).status).toBe(200);
    expect((await status(second._id, 'completed')).status).toBe(200);
    expect((await status(failed._id, 'failed')).status).toBe(200);
    const get = (path) => request(server).get(path).set('Authorization', `Bearer ${token}`);
    const [revenue, outstanding, aging, trends, customers, payments, statistics, invoices] = await Promise.all([
      get('/api/reports/revenue'), get('/api/reports/outstanding-balances'), get('/api/reports/invoice-aging'),
      get('/api/reports/monthly-trends'), get('/api/reports/top-customers'), get('/api/reports/payments'),
      get('/api/payment/statistics/overview'), get('/api/invoice/statistics'),
    ]);
    for (const response of [revenue, outstanding, aging, trends, customers, payments, statistics, invoices]) {
      expect(response.status).toBe(200);
    }
    expect(Number(revenue.body.data.revenueByCurrency[0].totalRevenue)).toBe(10);
    expect(Number(outstanding.body.data.outstandingByCurrency[0].outstandingTotal)).toBeCloseTo(10.90);
    expect(outstanding.body.data.outstandingByCurrency[0].invoices).toBe(1);
    expect(Number(aging.body.data.buckets[0].outstanding)).toBeCloseTo(10.90);
    expect(Number(trends.body.data.trends[0].revenue)).toBe(10);
    expect(Number(customers.body.data.customers[0].collected)).toBe(10);
    expect(Number(customers.body.data.customers[0].outstanding)).toBeCloseTo(10.90);
    expect(Number(payments.body.data.statuses.find((row) => row.status === 'failed').amount)).toBe(0);
    expect(Number(statistics.body.data.byCurrency[0].totalAmount)).toBe(10);
    const invoiceStats = invoices.body.data[0];
    expect(invoiceStats.totalInvoices).toBe(1);
    expect(Number(invoiceStats.paidAmount.$numberDecimal)).toBe(10);
    expect(Number(invoiceStats.pendingAmount.$numberDecimal)).toBeCloseTo(10.90);
  });

  test('payment index migration preserves existing records and removes only invoice uniqueness', async () => {
    const db = mongoose.connection.useDb('qa_payment_legacy', { useCache: true }).db;
    const collection = db.collection('payments');
    const existing = { invoice: new mongoose.Types.ObjectId(), merchant: new mongoose.Types.ObjectId(), status: 'completed', amount: 10, amount_paid: 0 };
    await collection.insertOne(existing);
    await collection.createIndex({ invoice: 1 }, { unique: true });
    await collection.createIndex({ stripePaymentIntentId: 1 });
    const { migratePaymentInvoiceIndex } = require('../scripts/migratePaymentInvoiceIndex');
    await migratePaymentInvoiceIndex(db);
    await migratePaymentInvoiceIndex(db);
    expect(await collection.findOne({ _id: existing._id })).toEqual(existing);
    await collection.insertOne({ invoice: existing.invoice, merchant: existing.merchant, status: 'pending', amount: 1 });
    const indexes = await collection.indexes();
    expect(indexes.find((index) => index.name === 'invoice_1').unique).not.toBe(true);
    expect(indexes.find((index) => index.name === 'merchant_1_idempotencyKey_1').unique).toBe(true);
    expect(indexes.find((index) => index.name === 'unique_stripe_payment_intent').unique).toBe(true);
  });

  test('legacy completed payment with unknown collection blocks settlement without changing its record', async () => {
    const bill = await invoice();
    const legacy = await Payment.create({
      invoice: bill._id, merchant, status: 'completed', amount: 10,
      currency: 'USD', amount_paid: 0, amount_due: 20.90,
    });
    await Invoice.updateOne({ _id: bill._id }, { $set: { status: 'paid' } });
    const remaining = await request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`).set('Idempotency-Key', 'legacy-unknown-payment')
      .send({ invoice: String(bill._id), amount: '10.90', currency: 'USD', method: 'cash' });
    expect(remaining.status).toBe(409);
    expect(remaining.body.code).toBe('ACCOUNTING_RECONCILIATION_REQUIRED');
    const updated = await Invoice.findById(bill._id);
    expect(updated.status).toBe('paid');
    expect(updated.amount_paid.toString()).toBe('0');
    expect(updated.amount_due.toString()).toBe('20.90');
    expect((await Payment.findById(legacy._id)).amount_paid.toString()).toBe('0');
    const revenue = await request(server).get('/api/reports/revenue').set('Authorization', `Bearer ${token}`);
    expect(revenue.status).toBe(409);
    expect(revenue.body.code).toBe('ACCOUNTING_RECONCILIATION_REQUIRED');
  });

  test('migration stops before removing invoice uniqueness when provider references conflict', async () => {
    const db = mongoose.connection.useDb('qa_payment_conflict', { useCache: true }).db;
    const collection = db.collection('payments');
    await collection.insertMany([
      { invoice: new mongoose.Types.ObjectId(), stripePaymentIntentId: 'pi_duplicate' },
      { invoice: new mongoose.Types.ObjectId(), stripePaymentIntentId: 'pi_duplicate' },
    ]);
    await collection.createIndex({ invoice: 1 }, { unique: true });
    const { migratePaymentInvoiceIndex } = require('../scripts/migratePaymentInvoiceIndex');
    await expect(migratePaymentInvoiceIndex(db)).rejects.toMatchObject({ code: 11000 });
    expect((await collection.indexes()).find((index) => index.name === 'invoice_1').unique).toBe(true);
    expect(await collection.countDocuments()).toBe(2);
  });

  test('provider processing is explicitly unavailable without making an external call', async () => {
    const bill = await invoice();
    const payment = await create(bill._id, 10);
    const response = await request(server).post(`/api/payment/${payment._id}/process`)
      .set('Authorization', `Bearer ${token}`).send({ paymentMethodId: 'pm_synthetic' });
    expect(response.status).toBe(503);
    expect(response.body.code).toBe('PROVIDER_PROCESSING_UNAVAILABLE');
    expect((await Payment.findById(payment._id)).status).toBe('pending');
    expect((await Invoice.findById(bill._id)).amount_paid.toString()).toBe('0.00');
  });

  test('reversing a completed payment restores the outstanding balance', async () => {
    const bill = await invoice();
    const payment = await create(bill._id, 20.90);
    expect((await status(payment._id, 'completed')).status).toBe(200);
    const missingReason = await status(payment._id, 'cancelled');
    expect(missingReason.status).toBe(400);
    expect(missingReason.body.code).toBe('PAYMENT_REVERSAL_REASON_REQUIRED');
    expect((await status(payment._id, 'cancelled', 'Duplicate manual entry')).status).toBe(200);
    expect((await Invoice.findById(bill._id)).status).toBe('issued');
    expect((await Payment.findById(payment._id)).amount_paid.toString()).toBe('0');
    const audit = await AuditLog.findOne({ entityType: 'payment', entityId: String(payment._id), action: 'payment.status_changed' });
    expect(audit.metadata.reason).toBe('Duplicate manual entry');
    expect(audit.metadata.origin).toBe('manual');
  });

  test('card payments cannot be completed through the client status endpoint', async () => {
    const bill = await invoice();
    const refusedCreate = await request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'qa-card-client-complete')
      .send({ invoice: String(bill._id), amount: '10', method: 'card', status: 'completed' });
    expect(refusedCreate.status).toBe(400);

    const payment = await create(bill._id, 10, 'pending', 'card');
    const response = await status(payment._id, 'completed');
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('PROVIDER_STATUS_REQUIRES_VERIFICATION');
    expect((await Payment.findById(payment._id)).status).toBe('pending');
    expect((await Invoice.findById(bill._id)).amount_paid.toString()).toBe('0.00');
  });

  test('invoice payment history is tenant-scoped, filtered, sorted and paginated', async () => {
    const bill = await invoice();
    const first = await create(bill._id, 5);
    await create(bill._id, 10);
    expect((await status(first._id, 'completed')).status).toBe(200);

    const page = await request(server).get(`/api/invoice/${bill._id}/payments?page=1&limit=1&sortBy=amount&sortOrder=asc`)
      .set('Authorization', `Bearer ${token}`);
    expect(page.status).toBe(200);
    expect(page.body.data.payments).toHaveLength(1);
    expect(page.body.data.payments[0]._id).toBe(String(first._id));
    expect(page.body.data).toMatchObject({
      page: 1, limit: 1, totalItems: 2, totalPages: 2, hasNextPage: true, hasPreviousPage: false,
    });

    const secondPage = await request(server).get(`/api/invoice/${bill._id}/payments?page=2&limit=1&sortBy=amount&sortOrder=asc`)
      .set('Authorization', `Bearer ${token}`);
    expect(secondPage.status).toBe(200);
    expect(secondPage.body.data).toMatchObject({
      page: 2, limit: 1, totalItems: 2, totalPages: 2, hasNextPage: false, hasPreviousPage: true,
    });

    const descending = await request(server).get(`/api/invoice/${bill._id}/payments?limit=1&sortBy=amount&sortOrder=desc`)
      .set('Authorization', `Bearer ${token}`);
    expect(toMinorUnits(descending.body.data.payments[0].amount, 2)).toBe(1000n);

    const pending = await request(server).get(`/api/invoice/${bill._id}/payments?status=pending`)
      .set('Authorization', `Bearer ${token}`);
    expect(pending.status).toBe(200);
    expect(pending.body.data.payments).toHaveLength(1);
    expect(pending.body.data.payments[0].status).toBe('pending');

    const emptyBill = await invoice();
    const empty = await request(server).get(`/api/invoice/${emptyBill._id}/payments`)
      .set('Authorization', `Bearer ${token}`);
    expect(empty.status).toBe(200);
    expect(empty.body.data).toMatchObject({ payments: [], totalItems: 0, totalPages: 0 });

    expect((await request(server).get(`/api/invoice/${bill._id}/payments?limit=201`)
      .set('Authorization', `Bearer ${token}`)).status).toBe(400);
    expect((await request(server).get('/api/payment/all?sort=createdAt&sortOrder=asc')
      .set('Authorization', `Bearer ${token}`)).status).toBe(400);
    expect((await request(server).get('/api/payment/status/unknown')
      .set('Authorization', `Bearer ${token}`)).status).toBe(400);
    expect((await request(server).get('/api/payment/all?limit=201')
      .set('Authorization', `Bearer ${token}`)).status).toBe(400);
    const statusPage = await request(server).get('/api/payment/status/pending?page=1&limit=1')
      .set('Authorization', `Bearer ${token}`);
    expect(statusPage.status).toBe(200);
    expect(statusPage.body.data).toHaveProperty('totalItems');
    expect((await request(server).get('/api/invoice/not-an-id/payments')
      .set('Authorization', `Bearer ${token}`)).status).toBe(400);
    expect((await request(server).get(`/api/invoice/${bill._id}/payments`)).status).toBe(401);

    const foreign = await Invoice.create({
      number: `INV-${new mongoose.Types.ObjectId()}`, merchant: new mongoose.Types.ObjectId(),
      customer: new mongoose.Types.ObjectId(), subtotal: '20.90', discount: '0', tax: '0', total: '20.90',
      currency: 'USD', currencyPrecision: 2, issued: new Date(), due: new Date(),
      status: 'issued', items: [],
    });
    expect((await request(server).get(`/api/invoice/${foreign._id}/payments`)
      .set('Authorization', `Bearer ${token}`)).status).toBe(404);
  });

  test('a failed transactional payment audit write rolls back record creation', async () => {
    const bill = await invoice();
    jest.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('synthetic audit failure'));
    const response = await request(server).post('/api/payment/create')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'qa-audit-rollback')
      .send({ invoice: String(bill._id), amount: '10', method: 'cash' });
    expect(response.status).toBe(503);
    expect(await Payment.countDocuments({ invoice: bill._id })).toBe(0);
    const saved = await Invoice.findById(bill._id);
    expect(toMinorUnits(saved.amount_paid, 2)).toBe(0n);
    expect(saved.amount_due.toString()).toBe('20.90');
  });

  test('refund events are not acknowledged without accounting reconciliation', async () => {
    const service = require('../src/services/stripeWebhookService');
    const { ProcessedWebhookEvent } = require('../models/processedWebhookEvent');
    const event = { id: 'evt_qa_refund', type: 'charge.refunded', data: { object: { payment_intent: 'pi_synthetic' } } };
    await expect(service.processEvent(event)).rejects.toThrow();
    const constructEvent = jest.spyOn(service, 'constructEvent').mockReturnValue(event);
    const previousSecret = process.env.STRIPE_WEBHOOK_SECRET;
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_synthetic';
    try {
      const response = await request(server).post('/api/webhooks/stripe')
        .set('stripe-signature', 'synthetic').send({});
      expect(response.status).toBe(503);
    } finally {
      constructEvent.mockRestore();
      if (previousSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
      else process.env.STRIPE_WEBHOOK_SECRET = previousSecret;
    }
    expect(await ProcessedWebhookEvent.findOne({ eventId: event.id })).toBeNull();
  });

  test('local provider success callback settles once and validates amount', async () => {
    const bill = await invoice();
    const payment = await create(bill._id, 10, 'pending', 'card');
    const service = require('../src/services/stripeWebhookService');
    const intent = { id: 'pi_synthetic_success', currency: 'usd', amount_received: 1000, metadata: { paymentId: payment._id } };
    const event = { id: 'evt_qa_success', type: 'payment_intent.succeeded', data: { object: intent } };
    expect(await service.processEvent(event)).toEqual({ processed: true, duplicate: false });
    expect(await service.processEvent(event)).toEqual({ processed: false, duplicate: true });
    expect((await Invoice.findById(bill._id)).amount_paid.toString()).toBe('10.00');
    const bad = { id: 'evt_qa_bad_amount', type: event.type, data: { object: { ...intent, amount_received: 999 } } };
    await expect(service.processEvent(bad)).rejects.toThrow('does not match');
    expect((await Invoice.findById(bill._id)).amount_paid.toString()).toBe('10.00');
    const otherBill = await invoice();
    const other = await create(otherBill._id, 10, 'pending', 'card');
    const reused = {
      id: 'evt_qa_reused_intent', type: event.type,
      data: { object: { ...intent, metadata: { paymentId: other._id } } },
    };
    await expect(service.processEvent(reused)).rejects.toMatchObject({ code: 11000 });
    expect((await Payment.findById(other._id)).status).toBe('pending');
    expect((await Invoice.findById(otherBill._id)).amount_paid.toString()).toBe('0.00');
  });

  test('provider events cannot settle a manual payment', async () => {
    const bill = await invoice();
    const payment = await create(bill._id, 10, 'pending', 'cash');
    const service = require('../src/services/stripeWebhookService');
    const event = {
      id: 'evt_manual_payment_synthetic',
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_manual_payment_synthetic',
          currency: 'usd',
          amount_received: 1000,
          metadata: { paymentId: payment._id },
        },
      },
    };
    await expect(service.processEvent(event)).rejects.toThrow('manual reconciliation');
    expect((await Payment.findById(payment._id)).status).toBe('pending');
    expect((await Invoice.findById(bill._id)).amount_paid.toString()).toBe('0.00');
  });
});
