const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY || '');
const { ProcessedWebhookEvent } = require('../../models/processedWebhookEvent');
const { PaymentSettlementService } = require('./paymentSettlementService');
const Logger = require('../utils/logger');

class StripeWebhookService {
  static constructEvent(payload, signature, secret) {
    return stripe.webhooks.constructEvent(payload, signature, secret);
  }

  static async processEvent(event) {
    if (event.type === 'charge.refunded'
      || event.type.startsWith('charge.refund.')
      || event.type.startsWith('refund.')) {
      const error = new Error('Refund requires manual accounting reconciliation');
      error.code = 'REFUND_RECONCILIATION_REQUIRED';
      throw error;
    }

    if (event.type === 'payment_intent.succeeded' || event.type === 'payment_intent.payment_failed') {
      return PaymentSettlementService.processProviderEvent(event);
    }

    const existing = await ProcessedWebhookEvent.findOne({ eventId: event.id });
    if (existing) {
      return { processed: false, duplicate: true };
    }

    Logger.info('stripe.webhook.ignored', { eventType: event.type, eventId: event.id });

    try {
      await ProcessedWebhookEvent.create({
        eventId: event.id,
        type: event.type,
        payload: {
          objectId: event.data?.object?.id,
        },
      });
      return { processed: true, duplicate: false };
    } catch (error) {
      if (error.code === 11000 && await ProcessedWebhookEvent.exists({ eventId: event.id })) {
        return { processed: false, duplicate: true };
      }
      throw error;
    }
  }

}

module.exports = StripeWebhookService;
