jest.mock('../src/repositories/paymentRepository', () => ({
  findOne: jest.fn(),
  updateById: jest.fn(),
}));

const PaymentService = require('../src/services/paymentService');
const {
  createSchema,
  paymentListQuerySchema,
  paymentStatusListQuerySchema,
} = require('../src/validations/paymentValidations');

describe('PaymentService', () => {
  test('updateStatus rejects invalid status values', async () => {
    const result = await PaymentService.updateStatus('64a1b2c3d4e5f6a7b8c9d010', 'unknown', '64a1b2c3d4e5f6a7b8c9d001');
    expect(result.success).toBe(false);
    expect(result.statusCode).toBe(400);
  });
});

describe('payment request validation', () => {
  const invoice = '64a1b2c3d4e5f6a7b8c9d0e1';

  test('allows a pending card payment and rejects client-confirmed card statuses', () => {
    const pending = createSchema.validate({ invoice, amount: '10.00' });
    expect(pending.error).toBeUndefined();
    expect(pending.value.status).toBe('pending');

    for (const status of ['completed', 'failed', 'cancelled']) {
      expect(createSchema.validate({ invoice, amount: '10.00', status }).error).toBeDefined();
    }
  });

  test('preserves merchant-entered manual payment statuses', () => {
    for (const method of ['cash', 'bank_transfer', 'check']) {
      expect(createSchema.validate({
        invoice, amount: '10.00', method, status: 'completed',
      }).error).toBeUndefined();
    }
  });

  test('validates bounded history pagination and allowlisted sorting', () => {
    const valid = paymentListQuerySchema.validate({
      page: '2', limit: '25', sortBy: 'amount', sortOrder: 'asc', status: 'pending',
    });
    expect(valid.error).toBeUndefined();
    expect(valid.value.skip).toBe(25);
    expect(valid.value.sortBy).toBe('amount');

    for (const query of [
      { limit: '-1' },
      { limit: '201' },
      { skip: '-1' },
      { skip: '10001' },
      { sort: 'amount.$where' },
      { sort: 'createdAt', sortOrder: 'asc' },
      { page: '10000', limit: '200' },
    ]) {
      expect(paymentListQuerySchema.validate(query).error).toBeDefined();
    }

    expect(paymentStatusListQuerySchema.validate({ status: 'pending' }).error).toBeDefined();
  });
});
