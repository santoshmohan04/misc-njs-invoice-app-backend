const BaseRepository = require('../src/repositories/baseRepository');
const userRepository = require('../src/repositories/userRepository');
const customerRepository = require('../src/repositories/customerRepository');
const itemRepository = require('../src/repositories/itemRepository');
const invoiceRepository = require('../src/repositories/invoiceRepository');
const paymentRepository = require('../src/repositories/paymentRepository');
const refreshTokenRepository = require('../src/repositories/refreshTokenRepository');

const { User } = require('../models/user');
const { Customer } = require('../models/customer');
const { Item } = require('../models/item');
const { Invoice } = require('../models/invoice');
const { Payment } = require('../models/payment');
const { RefreshToken } = require('../models/refreshToken');
const { InvoiceDelivery } = require('../models/invoiceDelivery');
const { generateAccessToken } = require('../src/utils/authUtils');

const MERCHANT_ID = '64a1b2c3d4e5f6a7b8c9d001';

const chainQuery = (result) => {
  const q = {
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    populate: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(result),
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return q;
};

describe('Repositories Unit Tests', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('BaseRepository CRUD, paginate, count, exists', async () => {
    const save = jest.fn().mockResolvedValue({ _id: '1' });
    const MockModel = jest.fn().mockImplementation(() => ({ save }));
    MockModel.findById = jest.fn().mockReturnValue(chainQuery({ _id: '1' }));
    MockModel.findOne = jest.fn().mockReturnValue(chainQuery({ _id: '1' }));
    MockModel.find = jest.fn().mockReturnValue(chainQuery([{ _id: '1' }]));
    MockModel.findByIdAndUpdate = jest.fn().mockReturnValue(chainQuery({ _id: '1' }));
    MockModel.findByIdAndDelete = jest.fn().mockReturnValue(chainQuery({ _id: '1' }));
    MockModel.countDocuments = jest.fn().mockReturnValue(Object.assign(Promise.resolve(1), { limit: jest.fn().mockResolvedValue(1) }));
    MockModel.exists = jest.fn().mockResolvedValue({ _id: '1' });
    MockModel.updateMany = jest.fn().mockResolvedValue({ modifiedCount: 1 });
    MockModel.deleteMany = jest.fn().mockResolvedValue({ deletedCount: 1 });

    const repo = new BaseRepository(MockModel);
    expect(await repo.create({ a: 1 })).toEqual({ _id: '1' });
    expect(await repo.findById('1')).toEqual({ _id: '1' });
    expect(await repo.findOne({ a: 1 })).toEqual({ _id: '1' });
    expect(await repo.find({ a: 1 }, { sort: '-createdAt', skip: 0, limit: 10 })).toEqual([{ _id: '1' }]);
    expect(await repo.updateById('1', { a: 2 })).toEqual({ _id: '1' });
    expect(await repo.updateMany({ a: 1 }, { a: 2 })).toEqual({ modifiedCount: 1 });
    expect(await repo.deleteById('1')).toEqual({ _id: '1' });
    expect(await repo.deleteMany({ a: 1 })).toEqual({ deletedCount: 1 });
    expect(await repo.count({ a: 1 })).toBe(1);
    expect(await repo.exists({ a: 1 })).toBe(true);
  });

  test('UserRepository methods', async () => {
    const userDoc = {
      _id: MERCHANT_ID,
      tokenVersion: 0,
      tokens: [{ access: 'auth', token: 't1' }],
      generateAuthToken: jest.fn().mockResolvedValue('t2'),
      removeToken: jest.fn().mockResolvedValue(true),
      save: jest.fn().mockResolvedValue(true),
    };
    jest.spyOn(User, 'findUserByCredentials').mockResolvedValueOnce(userDoc);
    expect(await userRepository.findByCredentials('a@b.com', 'pass')).toBe(userDoc);

    const token = generateAccessToken({ _id: MERCHANT_ID, tokenVersion: 0 });
    jest.spyOn(User, 'findOne').mockResolvedValueOnce(userDoc);
    expect(await userRepository.findByToken(token)).toBe(userDoc);
    await expect(userRepository.findByToken('bad.token')).rejects.toThrow('Invalid token');

    jest.spyOn(User, 'findById').mockResolvedValue(userDoc);
    jest.spyOn(refreshTokenRepository, 'revokeToken').mockResolvedValue({});
    jest.spyOn(refreshTokenRepository, 'revokeByUser').mockResolvedValue({ modifiedCount: 1 });
    await userRepository.addToken(MERCHANT_ID, 'auth', 't2');
    await userRepository.removeToken(MERCHANT_ID, 't1');
    await userRepository.removeAllTokens(MERCHANT_ID);

    jest.spyOn(User, 'findOneAndUpdate').mockResolvedValueOnce(userDoc);
    expect(await userRepository.changePassword(MERCHANT_ID, 'old', 'new')).toBe(userDoc);

    jest.spyOn(User, 'findByIdAndUpdate').mockResolvedValueOnce(userDoc);
    expect(await userRepository.updateProfile(MERCHANT_ID, { name: 'X' })).toBe(userDoc);
  });

  test('CustomerRepository & ItemRepository list, search, and statistics', async () => {
    jest.spyOn(Customer, 'find').mockReturnValue(chainQuery([]));
    jest.spyOn(Customer, 'countDocuments').mockResolvedValue(0);
    jest.spyOn(Customer, 'aggregate').mockResolvedValue([{ totalCustomers: 1 }]);
    await customerRepository.listForMerchant(MERCHANT_ID, { search: 'acme', sortBy: 'name', sortOrder: 'asc', skip: 0, limit: 10 });
    expect(await customerRepository.getStatistics(MERCHANT_ID)).toEqual({ totalCustomers: 1 });

    jest.spyOn(Item, 'find').mockReturnValue(chainQuery([]));
    jest.spyOn(Item, 'countDocuments').mockResolvedValue(0);
    await itemRepository.listForMerchant(MERCHANT_ID, { search: 'svc', category: 'it', sortBy: 'name', sortOrder: 'asc', skip: 0, limit: 10 });
    await itemRepository.findByMerchant(MERCHANT_ID, { skip: 0, limit: 10 });
    await itemRepository.findByCategory('it', MERCHANT_ID);
  });

  test('InvoiceRepository, PaymentRepository, and RefreshTokenRepository', async () => {
    jest.spyOn(Payment.collection, 'findOne').mockResolvedValue(null);
    jest.spyOn(Payment.collection, 'aggregate').mockReturnValue({ next: jest.fn().mockResolvedValue(null) });
    jest.spyOn(Invoice.collection, 'aggregate').mockReturnValue({ next: jest.fn().mockResolvedValue(null) });
    jest.spyOn(Invoice, 'findOne').mockReturnValue(chainQuery({ _id: 'inv1' }));
    jest.spyOn(Invoice, 'findOneAndUpdate').mockResolvedValue({ _id: 'inv1' });
    jest.spyOn(InvoiceDelivery, 'findOne').mockReturnValue(chainQuery(null));
    jest.spyOn(InvoiceDelivery, 'findOneAndUpdate').mockResolvedValue({ _id: 'd1' });
    jest.spyOn(InvoiceDelivery, 'create').mockResolvedValue({ _id: 'd1' });

    await invoiceRepository.findDetailForMerchant('inv1', MERCHANT_ID);
    await invoiceRepository.transitionStatus('inv1', MERCHANT_ID, 'draft', 'issued', MERCHANT_ID, 'ok');
    await invoiceRepository.markIssued('inv1', MERCHANT_ID, MERCHANT_ID);
    await invoiceRepository.markPaidFromPayment('inv1', MERCHANT_ID, MERCHANT_ID);
    await invoiceRepository.findDeliveryByKey(MERCHANT_ID, 'k1');
    await invoiceRepository.findActiveDelivery('inv1', MERCHANT_ID);
    await invoiceRepository.createDelivery({ invoiceId: 'inv1', paymentId: 'p1', merchantId: MERCHANT_ID, idempotencyKey: 'k1' });
    await invoiceRepository.claimDelivery('d1');
    await invoiceRepository.updateDelivery('d1', MERCHANT_ID, { status: 'sent' });

    jest.spyOn(Payment, 'find').mockReturnValue(chainQuery([]));
    jest.spyOn(Payment, 'findOne').mockReturnValue(chainQuery({ _id: 'p1' }));
    jest.spyOn(Payment, 'findByIdAndUpdate').mockResolvedValue({ _id: 'p1' });
    jest.spyOn(Payment, 'aggregate').mockResolvedValue([]);
    await paymentRepository.findByMerchant(MERCHANT_ID, { skip: 0, limit: 10 });
    await paymentRepository.findByInvoice('inv1');
    await paymentRepository.findByStatus('completed', MERCHANT_ID);
    await paymentRepository.findByDateRange(new Date('2026-01-01'), new Date('2026-06-01'), MERCHANT_ID);
    await paymentRepository.analyticsByDateRange(MERCHANT_ID, new Date('2026-01-01'), new Date('2026-06-01'));
    await paymentRepository.getStatistics(MERCHANT_ID);

    jest.spyOn(RefreshToken.prototype, 'save').mockResolvedValue({ _id: 'rt1' });
    jest.spyOn(RefreshToken, 'findOne').mockReturnValue(chainQuery({ _id: 'rt1' }));
    jest.spyOn(RefreshToken, 'findOneAndUpdate').mockResolvedValue({ _id: 'rt1' });
    jest.spyOn(RefreshToken, 'updateMany').mockResolvedValue({ modifiedCount: 1 });
    jest.spyOn(RefreshToken, 'deleteMany').mockResolvedValue({ deletedCount: 1 });

    await refreshTokenRepository.createToken({ userId: MERCHANT_ID, token: 'raw-tok', expiresAt: new Date() });
    await refreshTokenRepository.findActiveToken('raw-tok');
    await refreshTokenRepository.findTokenForReuseDetection('raw-tok');
    await refreshTokenRepository.revokeToken('raw-tok');
    await refreshTokenRepository.consumeForRotation('rt1', 'h2', 'fam1');
    await refreshTokenRepository.revokeFamily('fam1');
    await refreshTokenRepository.revokeFamilyForReuse('fam1');
    await refreshTokenRepository.revokeByUser(MERCHANT_ID);
    await refreshTokenRepository.removeExpiredRevoked();
  });
});
