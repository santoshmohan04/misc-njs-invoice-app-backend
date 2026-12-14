jest.mock('stripe', () => () => ({
  webhooks: { constructEvent: jest.fn() },
}));

const express = require('express');
const request = require('supertest');
const StripeWebhookService = require('../src/services/stripeWebhookService');
const { ProcessedWebhookEvent } = require('../models/processedWebhookEvent');
const router = require('../src/routes/stripeWebhook.routes');

describe('unsupported refund events', () => {
  const refundTypes = [
    'charge.refunded',
    'charge.refund.updated',
    'refund.created',
    'refund.updated',
    'refund.failed',
  ];

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('generated OpenAPI exposes the payment version, decimal and webhook contracts', () => {
    const { swaggerSpec } = require('../src/config/swagger');
    const create = swaggerSpec.paths['/api/payment/create'].post;
    expect(create.parameters.find((parameter) => parameter.name === 'Idempotency-Key').required).toBe(true);
    expect(swaggerSpec.components.schemas.PaymentCreateRequest.properties.amount.type).toBe('string');
    expect(swaggerSpec.components.schemas.PaymentStatusUpdateRequest.required).toContain('expectedVersion');
    expect(swaggerSpec.paths['/api/payment/{id}/process'].post.responses['503']).toBeDefined();
    expect(swaggerSpec.paths['/api/webhooks/stripe'].post.responses['503']).toBeDefined();
    expect(swaggerSpec.paths['/api/invoice/{invoiceId}/payments'].get).toBeDefined();
  });

  test('concurrent ignored-event insertion races return a duplicate result', async () => {
    jest.spyOn(ProcessedWebhookEvent, 'findOne').mockResolvedValue(null);
    jest.spyOn(ProcessedWebhookEvent, 'create').mockRejectedValue(
      Object.assign(new Error('duplicate event'), { code: 11000 })
    );
    jest.spyOn(ProcessedWebhookEvent, 'exists').mockResolvedValue(true);

    await expect(StripeWebhookService.processEvent({
      id: 'evt_ignored_duplicate',
      type: 'customer.updated',
      data: { object: { id: 'cus_synthetic' } },
    })).resolves.toEqual({ processed: false, duplicate: true });
  });

  test.each(refundTypes)('%s remains unacknowledged on repeated delivery', async (type) => {
    const find = jest.spyOn(ProcessedWebhookEvent, 'findOne').mockResolvedValue(null);
    const create = jest.spyOn(ProcessedWebhookEvent, 'create').mockResolvedValue({});
    const event = { id: 'evt_refund_synthetic', type, data: { object: { id: 're_synthetic' } } };

    await expect(StripeWebhookService.processEvent(event))
      .rejects.toMatchObject({ code: 'REFUND_RECONCILIATION_REQUIRED' });
    await expect(StripeWebhookService.processEvent(event))
      .rejects.toMatchObject({ code: 'REFUND_RECONCILIATION_REQUIRED' });
    expect(find).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  test('refund.created returns HTTP 503 without creating a processed marker', async () => {
    jest.spyOn(ProcessedWebhookEvent, 'findOne').mockResolvedValue(null);
    const create = jest.spyOn(ProcessedWebhookEvent, 'create').mockResolvedValue({});
    jest.spyOn(StripeWebhookService, 'constructEvent').mockReturnValue({
      id: 'evt_http_refund_synthetic', type: 'refund.created',
      data: { object: { id: 're_synthetic' } },
    });
    const previous = process.env.STRIPE_WEBHOOK_SECRET;
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_synthetic';
    const app = express().use(express.json()).use('/webhooks', router);
    try {
      const response = await request(app).post('/webhooks/stripe')
        .set('stripe-signature', 'synthetic').send({});
      expect(response.status).toBe(503);
      expect(response.body.success).toBe(false);
      expect(create).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
      else process.env.STRIPE_WEBHOOK_SECRET = previous;
    }
  });
});
