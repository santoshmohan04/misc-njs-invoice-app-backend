jest.mock('../src/repositories/customerRepository', () => ({
  findByEmailAndMerchant: jest.fn(),
  findById: jest.fn(),
  create: jest.fn(),
  updateById: jest.fn(),
}));

jest.mock('../src/services/auditService', () => ({
  log: jest.fn().mockResolvedValue(undefined),
}));

const CustomerService = require('../src/services/customerService');
const customerRepository = require('../src/repositories/customerRepository');
const { Customer } = require('../models/customer');

const merchantId = '64a1b2c3d4e5f6a7b8c9d001';
const customerId = '64a1b2c3d4e5f6a7b8c9d010';

describe('customer address persistence contract', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    customerRepository.findByEmailAndMerchant.mockResolvedValue(null);
  });

  test('maps a legacy scalar address to the persisted addresses array on create', async () => {
    customerRepository.create.mockImplementation(async (data) => new Customer(data));

    const result = await CustomerService.create({
      name: 'Acme Corporation',
      email: 'billing@example.com',
      phone: '12345678',
      address: '123 Main Street',
    }, merchantId);

    expect(result.success).toBe(true);
    expect(customerRepository.create).toHaveBeenCalledWith(expect.objectContaining({
      addresses: ['123 Main Street'],
      merchant: merchantId,
    }));
    expect(customerRepository.create.mock.calls[0][0]).not.toHaveProperty('address');
    expect(result.data.customer.toJSON().addresses).toEqual(['123 Main Street']);
  });

  test('preserves multiple addresses supplied by current clients on create', async () => {
    customerRepository.create.mockImplementation(async (data) => new Customer(data));
    const addresses = ['123 Main Street', '456 Second Avenue'];

    const result = await CustomerService.create({
      name: 'Acme Corporation',
      email: 'billing@example.com',
      phone: '12345678',
      addresses,
    }, merchantId);

    expect(result.success).toBe(true);
    expect(result.data.customer.toJSON().addresses).toEqual(addresses);
  });

  test('updates the primary address without overwriting existing secondary addresses', async () => {
    customerRepository.findById.mockResolvedValue({
      _id: customerId,
      merchant: { toString: () => merchantId },
      addresses: ['123 Main Street', '456 Second Avenue', '789 Third Road'],
    });
    customerRepository.updateById.mockImplementation(async (_id, data) => ({
      _id: customerId,
      ...data,
    }));

    const result = await CustomerService.update(customerId, {
      address: '321 New Main Street',
    }, merchantId);

    expect(result.success).toBe(true);
    expect(customerRepository.updateById).toHaveBeenCalledWith(customerId, {
      addresses: ['321 New Main Street', '456 Second Avenue', '789 Third Road'],
    }, { new: true, runValidators: true });
    expect(result.data.customer.addresses).toEqual([
      '321 New Main Street',
      '456 Second Avenue',
      '789 Third Road',
    ]);
  });

  test('retrieves existing records with all addresses unchanged', async () => {
    const customer = new Customer({
      _id: customerId,
      name: 'Acme Corporation',
      email: 'billing@example.com',
      phone: '12345678',
      addresses: ['123 Main Street', '456 Second Avenue'],
      merchant: merchantId,
    });
    customerRepository.findById.mockResolvedValue(customer);

    const result = await CustomerService.getById(customerId, merchantId);

    expect(result.success).toBe(true);
    expect(result.data.customer.toJSON().addresses).toEqual([
      '123 Main Street',
      '456 Second Avenue',
    ]);
  });
});
