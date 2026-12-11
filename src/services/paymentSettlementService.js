const mongoose = require('mongoose');
const { Payment } = require('../../models/payment');
const { Invoice } = require('../../models/invoice');
const { AuditLog } = require('../../models/auditLog');
const { fromMinorUnits, toMinorUnits } = require('../utils/money');
const IdempotencyService = require('./idempotencyService');

class SettlementError extends Error {
  constructor(message, statusCode, code) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const conflict = (message, code) => new SettlementError(message, 409, code);

function paymentNumber(minor, precision) {
  const value = Number(fromMinorUnits(minor, precision));
  if (!Number.isFinite(value) || toMinorUnits(value, precision) !== minor) {
    throw new SettlementError('Payment amount is outside the supported range', 400, 'INVALID_PAYMENT_AMOUNT');
  }
  return value;
}

async function transaction(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => { result = await work(session); });
    return result;
  } finally {
    await session.endSession();
  }
}

async function applyStatus(payment, invoice, status, session, fields = {}) {
  const precision = invoice.currencyPrecision ?? 2;
  const total = toMinorUnits(invoice.total, precision, 'invoice total');
  const amount = toMinorUnits(payment.amount, precision, 'payment amount');
  if (amount <= 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new SettlementError('Payment amount is outside the supported range', 400, 'INVALID_PAYMENT_AMOUNT');
  }
  if (paymentNumber(amount, precision) !== payment.amount) {
    throw new SettlementError('Payment amount exceeds currency precision', 400, 'INVALID_PAYMENT_PRECISION');
  }
  const completed = await Payment.find({ invoice: invoice._id, status: 'completed' }).session(session);
  let collected = 0n;
  for (const row of completed) {
    if (!row.merchant || String(row.merchant) !== String(invoice.merchant)
      || String(row.currency).toUpperCase() !== String(invoice.currency).toUpperCase()) {
      throw conflict('Existing payments require manual reconciliation', 'ACCOUNTING_RECONCILIATION_REQUIRED');
    }
    const recorded = row.amount_paid > 0 ? row.amount_paid : row.amount;
    collected += toMinorUnits(recorded, precision, 'completed payment amount');
  }
  if (collected > total) throw conflict('Existing payments exceed invoice total; reconcile before continuing', 'ACCOUNTING_RECONCILIATION_REQUIRED');
  if (payment.isNew && amount > total - collected) {
    throw conflict('Payment exceeds outstanding invoice balance', 'PAYMENT_EXCEEDS_BALANCE');
  }
  const wasCompleted = payment.status === 'completed';
  if (wasCompleted && status !== 'completed') {
    collected -= toMinorUnits(payment.amount_paid > 0 ? payment.amount_paid : payment.amount, precision, 'payment amount');
  } else if (!wasCompleted && status === 'completed') {
    if (!['issued', 'paid'].includes(invoice.status)) {
      throw conflict('Only issued invoices can be paid', 'INVOICE_NOT_ISSUED');
    }
    if (collected + amount > total) throw conflict('Payment exceeds outstanding invoice balance', 'PAYMENT_EXCEEDS_BALANCE');
    collected += amount;
  }
  if (collected < 0n) throw conflict('Payment accounting is inconsistent', 'ACCOUNTING_RECONCILIATION_REQUIRED');

  const previousStatus = invoice.status;
  if (['issued', 'paid'].includes(previousStatus)) {
    invoice.status = collected === total ? 'paid' : 'issued';
    if (invoice.status !== previousStatus) {
      invoice.statusHistory.push({
        from: previousStatus, to: invoice.status, actorId: invoice.merchant,
        reason: status === 'completed' ? 'Payment completed' : 'Payment reversed',
        changedAt: new Date(),
      });
    }
  }
  invoice.amount_paid = fromMinorUnits(collected, precision);
  invoice.amount_due = fromMinorUnits(total - collected, precision);
  payment.status = status;
  const settledAmount = wasCompleted && payment.amount_paid > 0
    ? toMinorUnits(payment.amount_paid, precision, 'recorded payment amount')
    : amount;
  payment.amount_paid = status === 'completed' ? paymentNumber(settledAmount, precision) : 0;
  payment.amount_due = paymentNumber(total - collected, precision);
  if (status === 'completed' && !wasCompleted) payment.paid_on = new Date();
  if (status !== 'completed') payment.paid_on = null;
  Object.assign(payment, fields);
  await payment.save({ session });
  await Payment.updateMany(
    { invoice: invoice._id, merchant: invoice.merchant, _id: { $ne: payment._id } },
    { $set: { amount_due: payment.amount_due } },
    { session }
  );
  await invoice.save({ session });
  if (invoice.status !== previousStatus) {
    await AuditLog.create([{
      actorId: invoice.merchant, action: invoice.status === 'paid' ? 'invoice.paid' : 'invoice.payment_reversed',
      entityType: 'invoice', entityId: String(invoice._id),
      metadata: { from: previousStatus, to: invoice.status, reason: 'Payment accounting' },
    }], { session });
  }
  return payment;
}

class PaymentSettlementService {
  static async create(data, merchantId, key) {
    const payload = {
      invoice: String(data.invoice), amount: data.amount, currency: data.currency || null,
      method: data.method || 'card', status: data.status || 'pending',
    };
    const requestHash = IdempotencyService.hashRequest(payload);
    const lookup = async () => Payment.findOne({ merchant: merchantId, idempotencyKey: key }).select('+requestHash');
    const replay = (existing) => {
      if (existing.requestHash !== requestHash) throw conflict('Idempotency key was already used with a different request', 'IDEMPOTENCY_KEY_REUSED');
      return existing;
    };
    try {
      return await transaction(async (session) => {
        if (key) {
          const existing = await Payment.findOne({ merchant: merchantId, idempotencyKey: key }).select('+requestHash').session(session);
          if (existing) return replay(existing);
        }
        const invoice = await Invoice.findOne({ _id: data.invoice, merchant: merchantId }).session(session);
        if (!invoice) throw new SettlementError('Invoice not found', 404, 'INVOICE_NOT_FOUND');
        if (data.currency && data.currency.toUpperCase() !== invoice.currency.toUpperCase()) {
          throw new SettlementError('Payment currency must match invoice currency', 400, 'CURRENCY_MISMATCH');
        }
        const payment = new Payment({
          merchant: merchantId, invoice: invoice._id, amount: data.amount,
          currency: invoice.currency, method: data.method || 'card', status: 'pending',
          amount_paid: 0, amount_due: 0, paid_on: null,
          ...(key ? { idempotencyKey: key, requestHash } : {}),
        });
        return applyStatus(payment, invoice, data.status || 'pending', session);
      });
    } catch (error) {
      if (key && error.code === 11000) {
        const existing = await lookup();
        if (existing) return replay(existing);
      }
      throw error;
    }
  }

  static async updateStatus(paymentId, status, merchantId, fields = {}) {
    return transaction(async (session) => {
      const payment = await Payment.findOne({ _id: paymentId, merchant: merchantId }).session(session);
      if (!payment) throw new SettlementError('Payment not found', 404, 'PAYMENT_NOT_FOUND');
      const invoice = await Invoice.findOne({ _id: payment.invoice, merchant: merchantId }).session(session);
      if (!invoice) throw new SettlementError('Invoice not found', 404, 'INVOICE_NOT_FOUND');
      return applyStatus(payment, invoice, status, session, fields);
    });
  }
}

module.exports = { PaymentSettlementService, SettlementError };
