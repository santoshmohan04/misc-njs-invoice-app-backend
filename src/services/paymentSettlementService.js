const mongoose = require('mongoose');
const { Payment } = require('../../models/payment');
const { Invoice } = require('../../models/invoice');
const { AuditLog } = require('../../models/auditLog');
const { ProcessedWebhookEvent } = require('../../models/processedWebhookEvent');
const { fromMinorUnits, toMinorUnits, getCurrencyPrecision } = require('../utils/money');
const IdempotencyService = require('./idempotencyService');

class SettlementError extends Error {
  constructor(message, statusCode, code) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const conflict = (message, code) => new SettlementError(message, 409, code);
const MANUAL_PAYMENT_METHODS = new Set(['bank_transfer', 'cash', 'check']);
const PAYMENT_METHODS = new Set(['card', ...MANUAL_PAYMENT_METHODS]);
const PAYMENT_STATUSES = new Set(['pending', 'completed', 'failed', 'cancelled']);

function hasExcessPrecision(value, precision) {
  const fraction = String(value).split('.')[1] || '';
  return /[1-9]/.test(fraction.slice(precision));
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

async function applyStatus(payment, invoice, status, session, fields = {}, auditContext = {}) {
  const isNewPayment = payment.isNew;
  const previousPaymentStatus = payment.status;
  const precision = invoice.currencyPrecision ?? 2;
  const total = toMinorUnits(invoice.total, precision, 'invoice total');
  const amount = toMinorUnits(payment.amount, precision, 'payment amount');
  if (amount <= 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new SettlementError('Payment amount is outside the supported range', 400, 'INVALID_PAYMENT_AMOUNT');
  }
  if (hasExcessPrecision(payment.amount, precision)) {
    throw new SettlementError('Payment amount exceeds currency precision', 400, 'INVALID_PAYMENT_PRECISION');
  }
  const rows = await Payment.collection.find({ invoice: invoice._id }, { session }).toArray();
  let collected = 0n;
  for (const row of rows) {
    if (!row.merchant || String(row.merchant) !== String(invoice.merchant)
      || String(row.currency).toUpperCase() !== String(invoice.currency).toUpperCase()
      || !['pending', 'completed', 'failed', 'cancelled'].includes(row.status)
      || row.amount?._bsontype !== 'Decimal128'
      || row.amount_paid?._bsontype !== 'Decimal128'
      || hasExcessPrecision(row.amount, precision)
      || hasExcessPrecision(row.amount_paid, precision)) {
      throw conflict('Existing payments require manual reconciliation', 'ACCOUNTING_RECONCILIATION_REQUIRED');
    }
    const recorded = toMinorUnits(row.amount_paid, precision, 'completed payment amount');
    if (row.status === 'completed') {
      if (recorded <= 0n) throw conflict('Existing payments require manual reconciliation', 'ACCOUNTING_RECONCILIATION_REQUIRED');
      collected += recorded;
    } else if (recorded !== 0n) {
      throw conflict('Existing payments require manual reconciliation', 'ACCOUNTING_RECONCILIATION_REQUIRED');
    }
  }
  if (collected > total) throw conflict('Existing payments exceed invoice total; reconcile before continuing', 'ACCOUNTING_RECONCILIATION_REQUIRED');
  const recordedInvoice = await Invoice.collection.findOne(
    { _id: invoice._id },
    { projection: { amount_paid: 1, amount_due: 1 }, session }
  );
  if (recordedInvoice?.amount_paid?._bsontype !== 'Decimal128'
    || recordedInvoice?.amount_due?._bsontype !== 'Decimal128'
    || hasExcessPrecision(recordedInvoice.amount_paid, precision)
    || hasExcessPrecision(recordedInvoice.amount_due, precision)
    || toMinorUnits(recordedInvoice.amount_paid, precision, 'invoice collected amount') !== collected
    || toMinorUnits(recordedInvoice.amount_due, precision, 'invoice outstanding amount') !== total - collected
    || (invoice.status === 'paid' && collected !== total)) {
    throw conflict('Invoice balance requires manual reconciliation', 'ACCOUNTING_RECONCILIATION_REQUIRED');
  }
  if (payment.isNew && amount > total - collected) {
    throw conflict('Payment exceeds outstanding invoice balance', 'PAYMENT_EXCEEDS_BALANCE');
  }
  const wasCompleted = payment.status === 'completed';
  if (wasCompleted && status !== 'completed') {
    collected -= toMinorUnits(payment.amount_paid, precision, 'payment amount');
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
  if (invoice.status === 'archived' && wasCompleted && status !== 'completed') {
    invoice.archivedReversalOutstanding = collected < total;
  }
  payment.status = status;
  const settledAmount = wasCompleted
    ? toMinorUnits(payment.amount_paid, precision, 'recorded payment amount')
    : amount;
  payment.amount_paid = status === 'completed' ? fromMinorUnits(settledAmount, precision) : '0';
  payment.amount_due = fromMinorUnits(total - collected, precision);
  if (status === 'completed' && !wasCompleted) payment.paid_on = new Date();
  if (status !== 'completed') payment.paid_on = null;
  Object.assign(payment, fields);
  await payment.save({ session });
  if (isNewPayment || previousPaymentStatus !== status) {
    await AuditLog.create([{
      actorId: auditContext.actorId || null,
      action: isNewPayment ? 'payment.created' : 'payment.status_changed',
      entityType: 'payment',
      entityId: String(payment._id),
      metadata: {
        from: isNewPayment ? null : previousPaymentStatus,
        to: status,
        amount: payment.amount.toString(),
        currency: payment.currency,
        method: payment.method,
        origin: auditContext.origin || 'manual',
        ...(auditContext.reason ? { reason: auditContext.reason } : {}),
        ...(auditContext.eventId ? { providerEventId: auditContext.eventId } : {}),
      },
    }], { session });
  }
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
    const method = data.method || 'card';
    const status = data.status || 'pending';
    if (!PAYMENT_METHODS.has(method) || !PAYMENT_STATUSES.has(status)) {
      throw new SettlementError('Invalid payment method or status', 400, 'INVALID_PAYMENT_STATE');
    }
    if (method === 'card' && status !== 'pending') {
      throw conflict('Card payments must remain pending until verified by the provider', 'PROVIDER_STATUS_REQUIRES_VERIFICATION');
    }

    const payload = {
      invoice: String(data.invoice), amount: data.amount, currency: data.currency || null,
      method, status,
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
          currency: invoice.currency, method, status: 'pending',
          amount_paid: 0, amount_due: 0, paid_on: null,
          lastStatusOrigin: method === 'card' ? undefined : 'manual',
          ...(key ? { idempotencyKey: key, requestHash } : {}),
        });
        return applyStatus(payment, invoice, status, session, {}, {
          actorId: merchantId,
          origin: method === 'card' ? 'merchant' : 'manual',
        });
      });
    } catch (error) {
      if (key && error.code === 11000) {
        const existing = await lookup();
        if (existing) return replay(existing);
      }
      throw error;
    }
  }

  static async updateStatus(paymentId, status, merchantId, expectedVersion, reason = '') {
    return transaction(async (session) => {
      const payment = await Payment.findOne({ _id: paymentId, merchant: merchantId }).session(session);
      if (!payment) throw new SettlementError('Payment not found', 404, 'PAYMENT_NOT_FOUND');
      const version = payment.statusVersion ?? 0;
      if (version !== expectedVersion) {
        if (version === expectedVersion + 1
          && payment.lastStatusRequest?.expectedVersion === expectedVersion
          && payment.lastStatusRequest?.status === status) return payment;
        throw conflict('Payment status version is stale', 'STALE_PAYMENT_STATUS_VERSION');
      }
      if (!MANUAL_PAYMENT_METHODS.has(payment.method)) {
        throw conflict('Card payment status can only be changed by a verified provider event', 'PROVIDER_STATUS_REQUIRES_VERIFICATION');
      }
      const allowedTransitions = {
        pending: ['pending', 'completed', 'failed', 'cancelled'],
        completed: ['completed', 'pending', 'failed', 'cancelled'],
        failed: ['failed'],
        cancelled: ['cancelled'],
      };
      if (!(allowedTransitions[payment.status] || []).includes(status)) {
        throw conflict('Payment status transition is not allowed', 'INVALID_PAYMENT_TRANSITION');
      }
      if (payment.status === 'completed' && status !== 'completed') {
        if (payment.lastStatusOrigin !== 'manual') {
          throw conflict('Provider-settled payments require provider refund or reconciliation', 'PROVIDER_STATUS_REQUIRES_VERIFICATION');
        }
        if (!reason || !reason.trim()) {
          throw new SettlementError('A reason is required to reverse a completed manual payment', 400, 'PAYMENT_REVERSAL_REASON_REQUIRED');
        }
      }
      const invoice = await Invoice.findOne({ _id: payment.invoice, merchant: merchantId }).session(session);
      if (!invoice) throw new SettlementError('Invoice not found', 404, 'INVOICE_NOT_FOUND');
      return applyStatus(payment, invoice, status, session, {
        statusVersion: version + 1,
        lastStatusRequest: { expectedVersion, status },
        lastStatusOrigin: 'manual',
      }, {
        actorId: merchantId,
        origin: 'manual',
        reason,
      });
    });
  }

  static async processProviderEvent(event) {
    try {
      return await transaction(async (session) => {
        const existing = await ProcessedWebhookEvent.findOne({ eventId: event.id }).session(session);
        if (existing) return { processed: false, duplicate: true };
        const intent = event.data?.object;
        const paymentId = intent?.metadata?.paymentId;
        if (!paymentId || typeof intent.id !== 'string' || !intent.id) {
          throw new Error('Payment provider event is missing payment metadata');
        }
        const payment = await Payment.findById(paymentId).session(session);
        if (!payment || !payment.merchant || payment.method !== 'card'
          || !['pending', 'failed', 'completed'].includes(payment.status)
          || (payment.stripePaymentIntentId && payment.stripePaymentIntentId !== intent.id)) {
          throw new Error('Payment provider event requires manual reconciliation');
        }
        const invoice = await Invoice.findOne({ _id: payment.invoice, merchant: payment.merchant }).session(session);
        if (!invoice) throw new Error('Payment provider event requires manual reconciliation');
        const currency = String(payment.currency).toUpperCase();
        const amount = toMinorUnits(payment.amount, getCurrencyPrecision(currency), 'payment amount');
        if (String(intent.currency).toUpperCase() !== currency
          || (event.type === 'payment_intent.succeeded'
            && (!Number.isSafeInteger(intent.amount_received) || BigInt(intent.amount_received) !== amount))
          || (event.type === 'payment_intent.payment_failed'
            && (!Number.isSafeInteger(intent.amount) || BigInt(intent.amount) !== amount))) {
          throw new Error('Payment provider event does not match the recorded payment');
        }

        const isSuccess = event.type === 'payment_intent.succeeded';
        const fields = {
          stripePaymentIntentId: intent.id,
          lastWebhookEventId: event.id,
          lastWebhookEventType: event.type,
          processedAt: new Date(),
          statusVersion: (payment.statusVersion ?? 0) + 1,
          lastStatusRequest: undefined,
          lastStatusOrigin: 'provider',
        };
        if (isSuccess) {
          if (payment.status !== 'completed'
            && (payment.status === 'cancelled' || payment.lastStatusOrigin === 'manual'
              || (payment.status === 'failed' && payment.lastWebhookEventType !== 'payment_intent.payment_failed')
              || (payment.lastWebhookEventType && payment.lastWebhookEventType !== 'payment_intent.payment_failed'))) {
            throw new Error('Payment provider event requires manual reconciliation');
          }
          await applyStatus(payment, invoice, 'completed', session, fields, {
            origin: 'provider',
            eventId: event.id,
          });
        } else if (payment.status !== 'completed') {
          if (payment.status === 'cancelled' || payment.lastStatusOrigin === 'manual'
            || payment.lastWebhookEventType === 'payment_intent.succeeded') {
            throw new Error('Payment provider event requires manual reconciliation');
          }
          await applyStatus(payment, invoice, 'failed', session, fields, {
            origin: 'provider',
            eventId: event.id,
          });
        }
        await ProcessedWebhookEvent.create([{
          eventId: event.id, type: event.type, payload: { objectId: intent.id },
        }], { session });
        return { processed: true, duplicate: false };
      });
    } catch (error) {
      if (error.code === 11000 && await ProcessedWebhookEvent.exists({ eventId: event.id })) {
        return { processed: false, duplicate: true };
      }
      throw error;
    }
  }
}

module.exports = { PaymentSettlementService, SettlementError };
