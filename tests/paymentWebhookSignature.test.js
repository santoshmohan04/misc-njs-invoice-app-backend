const previousApiKey = process.env.STRIPE_SECRET_KEY;
const previousWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
process.env.STRIPE_SECRET_KEY = 'sk_test_synthetic';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_synthetic_signature_test';

const Stripe = require('stripe');
const StripeWebhookService = require('../src/services/stripeWebhookService');

describe('Stripe webhook signature verification', () => {
  const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
  const secret = process.env.STRIPE_WEBHOOK_SECRET;

  afterAll(() => {
    if (previousApiKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = previousApiKey;
    if (previousWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = previousWebhookSecret;
  });

  test('accepts a real test signature and rejects a tampered signature', () => {
    const event = {
      id: 'evt_signature_test',
      type: 'refund.created',
      data: { object: { id: 're_signature_test' } },
    };
    const rawBody = Buffer.from(JSON.stringify(event));
    const signature = stripe.webhooks.generateTestHeaderString({
      payload: rawBody.toString('utf8'),
      secret,
    });

    expect(StripeWebhookService.constructEvent(rawBody, signature, secret)).toMatchObject(event);
    expect(() => StripeWebhookService.constructEvent(rawBody, 't=1,v1=invalid', secret)).toThrow();
  });
});
