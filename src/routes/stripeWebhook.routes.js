const express = require('express');
const StripeWebhookService = require('../services/stripeWebhookService');
const Logger = require('../utils/logger');

const router = express.Router();

/**
 * @swagger
 * /api/webhooks/stripe:
 *   post:
 *     tags: [Payments]
 *     summary: Receive a signed Stripe event
 *     description: Payment-intent success and failure are processed transactionally. Unsupported charge.refunded, charge.refund.* and refund.* events return 503 for manual reconciliation. Other event types are acknowledged as ignored.
 *     security: []
 *     parameters:
 *       - in: header
 *         name: stripe-signature
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Event processed, safely ignored or duplicate }
 *       400: { description: Invalid signature, event or reconciliation-required payment event }
 *       503: { description: Unsupported refund requires manual reconciliation }
 */
router.post('/stripe', async (req, res) => {
  try {
    const signature = req.header('stripe-signature');
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    if (!signature || !webhookSecret) {
      return res.status(400).json({ success: false, message: 'Missing Stripe signature or webhook secret' });
    }

    const event = StripeWebhookService.constructEvent(req.body, signature, webhookSecret);
    const result = await StripeWebhookService.processEvent(event);

    return res.status(200).json({
      success: true,
      message: result.duplicate ? 'Duplicate event ignored' : 'Webhook processed',
    });
  } catch (error) {
    Logger.error('stripe.webhook.error', { error: error.message });
    const status = error.code === 'REFUND_RECONCILIATION_REQUIRED' ? 503 : 400;
    return res.status(status).json({ success: false, message: `Webhook Error: ${error.message}` });
  }
});

module.exports = router;
