const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY || '');
const { ProcessedWebhookEvent } = require('../../models/processedWebhookEvent');
const paymentRepository = require('../repositories/paymentRepository');
const { PaymentSettlementService } = require('./paymentSettlementService');
const { getCurrencyPrecision, toMinorUnits } = require('../utils/money');
const Logger = require('../utils/logger');

class StripeWebhookService {
  static constructEvent(payload, signature, secret) {
    return stripe.webhooks.constructEvent(payload, signature, secret);
  }

  static async processEvent(event) {
    if (event.type === 'charge.refunded') {
      const error = new Error('Refund requires manual accounting reconciliation');
      error.code = 'REFUND_RECONCILIATION_REQUIRED';
      throw error;
    }

    const existing = await ProcessedWebhookEvent.findOne({ eventId: event.id });
    if (existing) {
      return { processed: false, duplicate: true };
    }

    switch (event.type) {
      case 'payment_intent.succeeded':
        await this.handlePaymentIntentSucceeded(event.data.object, event.id);
        break;
      case 'payment_intent.payment_failed':
        await this.handlePaymentIntentFailed(event.data.object, event.id);
        break;
      default:
        Logger.info('stripe.webhook.ignored', { eventType: event.type, eventId: event.id });
    }

    await ProcessedWebhookEvent.create({
      eventId: event.id,
      type: event.type,
      payload: {
        objectId: event.data?.object?.id,
      },
    });

    return { processed: true, duplicate: false };
  }

  static async handlePaymentIntentSucceeded(paymentIntent, eventId) {
    const paymentId = paymentIntent.metadata?.paymentId;
    if (!paymentId) {
      throw new Error('Payment provider event is missing payment metadata');
    }
    const payment = await paymentRepository.findById(paymentId);
    if (!payment || !payment.merchant) throw new Error('Payment provider event requires manual reconciliation');
    const currency = String(payment.currency).toUpperCase();
    const minor = toMinorUnits(payment.amount, getCurrencyPrecision(currency), 'payment amount');
    if (typeof paymentIntent.id !== 'string' || !paymentIntent.id
      || String(paymentIntent.currency).toUpperCase() !== currency
      || !Number.isSafeInteger(paymentIntent.amount_received)
      || BigInt(paymentIntent.amount_received) !== minor
      || (payment.stripePaymentIntentId && payment.stripePaymentIntentId !== paymentIntent.id)
      || (payment.lastWebhookEventId && payment.status !== 'completed')) {
      throw new Error('Payment provider event does not match the recorded payment');
    }
    await PaymentSettlementService.updateStatus(paymentId, 'completed', payment.merchant, {
      stripePaymentIntentId: paymentIntent.id,
      lastWebhookEventId: eventId,
      processedAt: new Date(),
    });
  }

  static async handlePaymentIntentFailed(paymentIntent, eventId) {
    const paymentId = paymentIntent.metadata?.paymentId;
    if (!paymentId) {
      throw new Error('Payment provider event is missing payment metadata');
    }
    const payment = await paymentRepository.findById(paymentId);
    if (!payment || !payment.merchant || payment.status === 'completed'
      || (payment.stripePaymentIntentId && payment.stripePaymentIntentId !== paymentIntent.id)) {
      throw new Error('Payment provider event requires manual reconciliation');
    }
    await PaymentSettlementService.updateStatus(paymentId, 'failed', payment.merchant, {
      stripePaymentIntentId: paymentIntent.id,
      lastWebhookEventId: eventId,
      processedAt: new Date(),
    });
  }

}

module.exports = StripeWebhookService;
