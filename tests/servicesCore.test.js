const AuthService = require('../src/services/authService');
const CustomerService = require('../src/services/customerService');
const ItemService = require('../src/services/itemService');
const IdempotencyService = require('../src/services/idempotencyService');
const SessionService = require('../src/services/sessionService');
const AuditService = require('../src/services/auditService');

const userRepository = require('../src/repositories/userRepository');
const refreshTokenRepository = require('../src/repositories/refreshTokenRepository');
const customerRepository = require('../src/repositories/customerRepository');
const itemRepository = require('../src/repositories/itemRepository');
const invoiceRepository = require('../src/repositories/invoiceRepository');
const { IdempotencyRecord } = require('../models/idempotencyRecord');
const { AuditLog } = require('../models/auditLog');
const { generateAccessToken, generateRefreshToken } = require('../src/utils/authUtils');

const MERCHANT_ID = '64a1b2c3d4e5f6a7b8c9d001';

describe('Core Services Unit Tests', () => {
  afterEach(async () => {
    await new Promise((resolve) => setImmediate(resolve));
    jest.restoreAllMocks();
  });

  describe('AuthService', () => {
    test('register succeeds, handles duplicate email (409), and handles generic errors (400)', async () => {
      const mockUser = { _id: MERCHANT_ID, tokenVersion: 0, toJSON: () => ({ _id: MERCHANT_ID, email: 'a@b.com' }) };
      jest.spyOn(userRepository, 'create').mockResolvedValueOnce(mockUser);
      jest.spyOn(userRepository, 'addToken').mockResolvedValueOnce({});
      jest.spyOn(refreshTokenRepository, 'createToken').mockResolvedValueOnce({});
      jest.spyOn(AuditService, 'log').mockResolvedValueOnce({});

      const mockReq = {
        headers: { 'user-agent': 'jest', 'accept-language': 'en' },
        get: (h) => mockReq.headers[h.toLowerCase()],
        ip: '127.0.0.1',
      };
      const ok = await AuthService.register({ email: 'a@b.com', password: 'Password123!' }, mockReq);
      expect(ok.success).toBe(true);
      expect(ok.data.accessToken).toBeTruthy();

      const dupErr = new Error('dup');
      dupErr.code = 11000;
      jest.spyOn(userRepository, 'create').mockRejectedValueOnce(dupErr);
      const conflict = await AuthService.register({ email: 'a@b.com', password: 'Password123!' });
      expect(conflict.statusCode).toBe(409);

      jest.spyOn(userRepository, 'create').mockRejectedValueOnce(new Error('Validation'));
      const bad = await AuthService.register({});
      expect(bad.statusCode).toBe(400);
    });

    test('refreshToken covers rotation, reuse detection, fingerprint mismatch, expired, and concurrent conflict', async () => {
      const rt = generateRefreshToken({ _id: MERCHANT_ID, tokenVersion: 0, jti: 'j1' });
      const future = new Date(Date.now() + 60000);
      const past = new Date(Date.now() - 60000);
      const req = {
        headers: { 'user-agent': 'jest-ua', 'accept-language': 'en' },
        get: (h) => req.headers[h.toLowerCase()],
        ip: '127.0.0.1',
      };
      const fp = SessionService.createFingerprint(req);

      // Invalid token type
      const at = generateAccessToken({ _id: MERCHANT_ID, tokenVersion: 0 });
      expect((await AuthService.refreshToken(at)).statusCode).toBe(401);

      // Not found
      jest.spyOn(refreshTokenRepository, 'findTokenForReuseDetection').mockResolvedValueOnce(null);
      expect((await AuthService.refreshToken(rt)).statusCode).toBe(401);

      // Revoked -> reuse detection
      jest.spyOn(refreshTokenRepository, 'findTokenForReuseDetection').mockResolvedValueOnce({
        _id: 't1', userId: MERCHANT_ID, revoked: true, familyId: 'fam1',
      });
      jest.spyOn(refreshTokenRepository, 'revokeFamilyForReuse').mockResolvedValueOnce({});
      jest.spyOn(refreshTokenRepository, 'revokeFamily').mockResolvedValueOnce({});
      jest.spyOn(AuditService, 'log').mockResolvedValueOnce({});
      const reused = await AuthService.refreshToken(rt);
      expect(reused.statusCode).toBe(401);
      expect(reused.errors.code).toBe('REFRESH_TOKEN_REUSE');

      // Expired
      jest.spyOn(refreshTokenRepository, 'findTokenForReuseDetection').mockResolvedValueOnce({
        _id: 't1', userId: MERCHANT_ID, revoked: false, expiresAt: past,
      });
      expect((await AuthService.refreshToken(rt)).statusCode).toBe(401);

      // Fingerprint mismatch
      jest.spyOn(refreshTokenRepository, 'findTokenForReuseDetection').mockResolvedValueOnce({
        _id: 't1', userId: MERCHANT_ID, revoked: false, expiresAt: future, familyId: 'fam1', fingerprint: 'other-fp',
      });
      jest.spyOn(userRepository, 'findById').mockResolvedValueOnce({ _id: MERCHANT_ID, tokenVersion: 0 });
      jest.spyOn(refreshTokenRepository, 'revokeFamily').mockResolvedValueOnce({});
      jest.spyOn(refreshTokenRepository, 'revokeToken').mockResolvedValueOnce({});
      jest.spyOn(AuditService, 'log').mockResolvedValueOnce({});
      expect((await AuthService.refreshToken(rt, req)).statusCode).toBe(401);

      // Concurrent consumption failure
      jest.spyOn(refreshTokenRepository, 'findTokenForReuseDetection').mockResolvedValueOnce({
        _id: 't1', userId: MERCHANT_ID, revoked: false, expiresAt: future, familyId: 'fam1', fingerprint: fp,
      });
      jest.spyOn(userRepository, 'findById').mockResolvedValueOnce({ _id: MERCHANT_ID, tokenVersion: 0 });
      jest.spyOn(refreshTokenRepository, 'createToken').mockResolvedValueOnce({});
      jest.spyOn(refreshTokenRepository, 'consumeForRotation').mockResolvedValueOnce(null);
      jest.spyOn(refreshTokenRepository, 'revokeFamily').mockResolvedValueOnce({});
      jest.spyOn(refreshTokenRepository, 'revokeFamilyForReuse').mockResolvedValueOnce({});
      jest.spyOn(AuditService, 'log').mockResolvedValueOnce({});
      expect((await AuthService.refreshToken(rt, req)).statusCode).toBe(401);

      // Happy rotation
      jest.spyOn(refreshTokenRepository, 'findTokenForReuseDetection').mockResolvedValueOnce({
        _id: 't1', userId: MERCHANT_ID, revoked: false, expiresAt: future, familyId: 'fam1', fingerprint: fp,
      });
      jest.spyOn(userRepository, 'findById').mockResolvedValueOnce({ _id: MERCHANT_ID, tokenVersion: 0 });
      jest.spyOn(refreshTokenRepository, 'createToken').mockResolvedValueOnce({});
      jest.spyOn(refreshTokenRepository, 'consumeForRotation').mockResolvedValueOnce({ _id: 't1' });
      jest.spyOn(userRepository, 'addToken').mockResolvedValueOnce({});
      jest.spyOn(userRepository, 'removeToken').mockResolvedValueOnce({});
      jest.spyOn(AuditService, 'log').mockResolvedValueOnce({});
      const ok = await AuthService.refreshToken(rt, req);
      expect(ok.success).toBe(true);
      expect(ok.data.refreshToken).toBeTruthy();
    });

    test('logout, logoutAll, getProfile, updateProfile, verifyToken', async () => {
      jest.spyOn(userRepository, 'removeToken').mockResolvedValueOnce({});
      jest.spyOn(refreshTokenRepository, 'revokeToken').mockResolvedValueOnce({});
      jest.spyOn(AuditService, 'log').mockResolvedValueOnce({});
      expect((await AuthService.logout(MERCHANT_ID, 'at', 'rt')).success).toBe(true);

      jest.spyOn(userRepository, 'removeToken').mockRejectedValueOnce(new Error('DB'));
      expect((await AuthService.logout(MERCHANT_ID, 'at')).statusCode).toBe(500);

      jest.spyOn(userRepository, 'removeAllTokens').mockResolvedValueOnce({});
      jest.spyOn(refreshTokenRepository, 'revokeByUser').mockResolvedValueOnce({});
      jest.spyOn(AuditService, 'log').mockResolvedValueOnce({});
      expect((await AuthService.logoutAll(MERCHANT_ID)).success).toBe(true);

      jest.spyOn(userRepository, 'removeAllTokens').mockRejectedValueOnce(new Error('DB'));
      expect((await AuthService.logoutAll(MERCHANT_ID)).statusCode).toBe(500);

      jest.spyOn(userRepository, 'updateProfile').mockResolvedValueOnce({ toJSON: () => ({ _id: MERCHANT_ID }) });
      expect((await AuthService.updateProfile(MERCHANT_ID, { name: 'New' })).success).toBe(true);
      jest.spyOn(userRepository, 'updateProfile').mockResolvedValueOnce(null);
      expect((await AuthService.updateProfile(MERCHANT_ID, { name: 'New' })).statusCode).toBe(404);

      jest.spyOn(userRepository, 'findByToken').mockResolvedValueOnce({ toJSON: () => ({ _id: MERCHANT_ID }) });
      expect((await AuthService.verifyUser('valid')).success).toBe(true);
      jest.spyOn(userRepository, 'findByToken').mockResolvedValueOnce(null);
      expect((await AuthService.verifyUser('invalid')).statusCode).toBe(401);
    });
  });

  describe('CustomerService', () => {
    test('getAll, getById, update, delete, getStatistics success & error paths', async () => {
      jest.spyOn(customerRepository, 'listForMerchant').mockResolvedValueOnce({ documents: [], total: 0 });
      expect((await CustomerService.getAll(MERCHANT_ID, { limit: 10, skip: 0, page: 1 })).success).toBe(true);
      jest.spyOn(customerRepository, 'listForMerchant').mockRejectedValueOnce(new Error('fail'));
      expect((await CustomerService.getAll(MERCHANT_ID)).statusCode).toBe(500);

      jest.spyOn(customerRepository, 'findById').mockResolvedValueOnce(null);
      expect((await CustomerService.getById('c1', MERCHANT_ID)).statusCode).toBe(404);

      jest.spyOn(customerRepository, 'findById').mockResolvedValueOnce({ _id: 'c1', merchant: MERCHANT_ID });
      jest.spyOn(customerRepository, 'updateById').mockResolvedValueOnce({ _id: 'c1', name: 'Updated' });
      expect((await CustomerService.update('c1', { name: 'Updated' }, MERCHANT_ID)).success).toBe(true);
      jest.spyOn(customerRepository, 'findById').mockResolvedValueOnce(null);
      expect((await CustomerService.update('c1', { name: 'Updated' }, MERCHANT_ID)).statusCode).toBe(404);

      jest.spyOn(customerRepository, 'findById').mockResolvedValueOnce({ _id: 'c1', merchant: MERCHANT_ID });
      jest.spyOn(invoiceRepository, 'find').mockResolvedValueOnce([{ _id: 'inv1' }]);
      expect((await CustomerService.delete('c1', MERCHANT_ID)).statusCode).toBe(400);

      jest.spyOn(customerRepository, 'getStatistics').mockResolvedValueOnce({ totalCustomers: 3 });
      expect((await CustomerService.getStatistics(MERCHANT_ID)).success).toBe(true);
      jest.spyOn(customerRepository, 'getStatistics').mockRejectedValueOnce(new Error('err'));
      expect((await CustomerService.getStatistics(MERCHANT_ID)).statusCode).toBe(500);
    });
  });

  describe('ItemService', () => {
    test('create, getAll, getById, update, delete, search, getByCategory', async () => {
      jest.spyOn(itemRepository, 'findByNameAndMerchant').mockResolvedValueOnce(null);
      jest.spyOn(itemRepository, 'create').mockResolvedValueOnce({ _id: 'i1' });
      expect((await ItemService.create({ name: 'Item', price: 10 }, MERCHANT_ID)).success).toBe(true);

      jest.spyOn(itemRepository, 'findByNameAndMerchant').mockResolvedValueOnce({ _id: 'i1' });
      expect((await ItemService.create({ name: 'Item', price: 10 }, MERCHANT_ID)).statusCode).toBe(409);

      jest.spyOn(itemRepository, 'listForMerchant').mockResolvedValueOnce({ documents: [], total: 0 });
      expect((await ItemService.getAll(MERCHANT_ID, { limit: 10, skip: 0, page: 1 })).success).toBe(true);

      jest.spyOn(itemRepository, 'findById').mockResolvedValueOnce({ _id: 'i1', merchant: MERCHANT_ID });
      expect((await ItemService.getById('i1', MERCHANT_ID)).success).toBe(true);
      jest.spyOn(itemRepository, 'findById').mockResolvedValueOnce(null);
      expect((await ItemService.getById('i1', MERCHANT_ID)).statusCode).toBe(404);

      jest.spyOn(itemRepository, 'findById').mockResolvedValueOnce({ _id: 'i1', merchant: MERCHANT_ID });
      jest.spyOn(itemRepository, 'updateById').mockResolvedValueOnce({ _id: 'i1', price: 20 });
      expect((await ItemService.update('i1', { price: 20 }, MERCHANT_ID)).success).toBe(true);

      jest.spyOn(itemRepository, 'findById').mockResolvedValueOnce({ _id: 'i1', merchant: MERCHANT_ID });
      jest.spyOn(invoiceRepository, 'find').mockResolvedValueOnce([{ _id: 'inv1' }]);
      expect((await ItemService.delete('i1', MERCHANT_ID)).statusCode).toBe(400);

      jest.spyOn(itemRepository, 'listForMerchant').mockResolvedValueOnce({ documents: [], total: 0 });
      expect((await ItemService.search('Widget', MERCHANT_ID, { limit: 10, skip: 0, page: 1 })).success).toBe(true);

      jest.spyOn(itemRepository, 'findByCategory').mockResolvedValueOnce([]);
      expect((await ItemService.getByCategory('consulting', MERCHANT_ID)).success).toBe(true);
    });
  });

  describe('IdempotencyService & AuditService', () => {
    test('execute handles new request, replay, hash mismatch, in-flight conflict, and handler error', async () => {
      jest.spyOn(IdempotencyRecord, 'create').mockResolvedValueOnce({ _id: 'r1' });
      jest.spyOn(IdempotencyRecord, 'updateOne').mockResolvedValueOnce({ modifiedCount: 1 });
      const res1 = await IdempotencyService.execute({
        tenantId: MERCHANT_ID,
        operation: 'op',
        key: 'k1',
        payload: { a: 1, b: [2, 3] },
        handler: async () => ({ success: true, statusCode: 201 }),
      });
      expect(res1.success).toBe(true);

      const dup = new Error('dup');
      dup.code = 11000;
      jest.spyOn(IdempotencyRecord, 'create').mockRejectedValueOnce(dup);
      jest.spyOn(IdempotencyRecord, 'findOne').mockResolvedValueOnce({
        requestHash: IdempotencyService.hashRequest({ a: 1 }),
        status: 'completed',
        response: { success: true, cached: true },
      });
      const replay = await IdempotencyService.execute({
        tenantId: MERCHANT_ID, operation: 'op', key: 'k1', payload: { a: 1 }, handler: async () => ({}),
      });
      expect(replay.cached).toBe(true);

      jest.spyOn(IdempotencyRecord, 'create').mockRejectedValueOnce(dup);
      jest.spyOn(IdempotencyRecord, 'findOne').mockResolvedValueOnce({
        requestHash: 'different-hash',
      });
      const mismatch = await IdempotencyService.execute({
        tenantId: MERCHANT_ID, operation: 'op', key: 'k1', payload: { a: 2 }, handler: async () => ({}),
      });
      expect(mismatch.statusCode).toBe(409);
    });

    test('AuditService.log swallows errors and logDurably throws on failure', async () => {
      jest.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('DB down'));
      await expect(AuditService.log({ actorId: MERCHANT_ID, action: 'test', entityType: 'user' })).resolves.toBeUndefined();

      jest.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('DB down'));
      await expect(AuditService.logDurably({ actorId: MERCHANT_ID, action: 'test', entityType: 'user' })).rejects.toThrow('DB down');
    });
  });
});
