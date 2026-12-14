jest.mock('stripe', () => () => ({
  paymentIntents: { create: () => { throw new Error('Stripe must not be called'); } },
  webhooks: { constructEvent: () => { throw new Error('Stripe must not be called'); } },
}));
jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({ sendMail: jest.fn().mockResolvedValue({ accepted: [] }) })),
}));

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');
const integration = process.env.QA_INTERNAL === '1' ? test : test.skip;

integration('standalone MongoDB rejects settlement without partial writes', async () => {
  const mongo = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
  let server;
  try {
    process.env.NODE_ENV = 'test';
    process.env.MONGODB_URL = mongo.getUri('qa_standalone');
    process.env.JWT_SECRET = 'qa-isolated-access-secret-123456';
    process.env.JWT_REFRESH_SECRET = 'qa-isolated-refresh-secret-123456';
    process.env.BCRYPT_SALT_ROUNDS = '4';
    const app = await require('../src/app')();
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
      listener.on('error', reject);
    });
    const registered = await request(server).post('/api/user/register').send({
      name: 'Standalone Owner', email: 'standalone.qa@example.com', password: 'SyntheticPassword123',
      phone: '1234567890', address: '123 Test Street', base_currency: 'USD',
    });
    expect(registered.status).toBe(201);
    const merchant = registered.body.data.user._id;
    const token = registered.body.data.accessToken;
    const { Invoice } = require('../models/invoice');
    const { Payment } = require('../models/payment');
    const bill = await Invoice.create({
      number: 'INV-STANDALONE', merchant, customer: new mongoose.Types.ObjectId(),
      subtotal: '20.90', discount: '0', tax: '0', total: '20.90',
      currency: 'USD', currencyPrecision: 2, status: 'issued', items: [],
    });
    const payment = await Payment.create({
      merchant, invoice: bill._id, status: 'pending', amount: 10,
      currency: 'USD', method: 'cash', amount_paid: 0, amount_due: 20.90,
    });
    const response = await request(server).put(`/api/payment/${payment._id}/status`)
      .set('Authorization', `Bearer ${token}`).send({ status: 'completed', expectedVersion: 0 });
    expect(response.status).toBe(503);
    expect(response.body.code).toBe('TRANSACTIONS_REQUIRED');
    expect((await Payment.findById(payment._id)).status).toBe('pending');
    expect((await Invoice.findById(bill._id)).status).toBe('issued');
  } finally {
    if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (mongoose.connection.readyState) await mongoose.disconnect();
    await mongo.stop();
  }
}, 120000);
