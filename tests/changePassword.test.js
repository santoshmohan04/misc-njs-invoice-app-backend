jest.mock('../src/middlewares/rateLimiter', () => {
  const pass = (_req, _res, next) => next();
  return {
    loginRateLimiter: pass, registrationRateLimiter: pass,
    refreshRateLimiter: pass, recoveryRateLimiter: pass,
  };
});

const express = require('express');
const request = require('supertest');
const bcrypt = require('bcrypt');
const { User } = require('../models/user');
const { AuthActionToken } = require('../models/authActionToken');
const userRepository = require('../src/repositories/userRepository');
const refreshTokenRepository = require('../src/repositories/refreshTokenRepository');
const AuditService = require('../src/services/auditService');
const AuthService = require('../src/services/authService');
const AuthActionService = require('../src/services/authActionService');
const { generateAccessToken, generateRefreshToken } = require('../src/utils/authUtils');
const router = require('../src/controllers/userController');

const app = express();
app.use(express.json());
app.use('/api/user', router);

const id = '64a1b2c3d4e5f6a7b8c9d001';
const payload = {
  email: 'owner@example.com',
  currentPassword: 'OldPassword123',
  newPassword: 'NewPassword456',
  confirmPassword: 'NewPassword456',
};
let user;
let token;

beforeEach(async () => {
  user = {
    _id: id,
    email: payload.email,
    password: await bcrypt.hash(payload.currentPassword, 4),
    tokenVersion: 0,
    lastActivityAt: null,
    save: jest.fn().mockResolvedValue(),
    updateLastLogin: jest.fn().mockResolvedValue(),
    incLoginAttempts: jest.fn().mockResolvedValue(),
  };
  token = generateAccessToken({ _id: id });
  jest.spyOn(User, 'findOne').mockImplementation(async () => user);
  jest.spyOn(userRepository, 'changePassword').mockImplementation(async (_id, oldHash, newHash) => {
    if (user.password !== oldHash) return null;
    user.password = newHash;
    user.tokenVersion += 1;
    return user;
  });
  jest.spyOn(refreshTokenRepository, 'revokeByUser').mockResolvedValue({});
  jest.spyOn(AuditService, 'log').mockResolvedValue();
});

const change = (body = payload, accessToken = token) => request(app)
  .patch('/api/user/change-password')
  .set('Authorization', `Bearer ${accessToken}`)
  .send(body);

test('requires authentication and validates the email, confirmation and bcrypt length', async () => {
  await request(app).patch('/api/user/change-password').send(payload).expect(401);
  await change({ ...payload, email: 'other@example.com' }).expect(400);
  await change({ ...payload, confirmPassword: 'different' }).expect(400);
  await change({ ...payload, newPassword: 'short', confirmPassword: 'short' }).expect(400);
  const longPassword = 'é'.repeat(37);
  await change({ ...payload, newPassword: longPassword, confirmPassword: longPassword }).expect(400);
  expect(userRepository.changePassword).not.toHaveBeenCalled();
});

test('rejects an incorrect current password and reuse, without changing credentials', async () => {
  await change({ ...payload, currentPassword: 'incorrect' }).expect(400);
  await change({ ...payload, newPassword: payload.currentPassword, confirmPassword: payload.currentPassword }).expect(400);
  expect(userRepository.changePassword).not.toHaveBeenCalled();
  expect(refreshTokenRepository.revokeByUser).not.toHaveBeenCalled();
});

test('changes an existing user password and invalidates access and refresh tokens', async () => {
  const oldRefresh = generateRefreshToken({ _id: id });
  await expect(User.findUserByToken(token)).resolves.toBe(user);
  const result = await change({ ...payload, email: ' OWNER@EXAMPLE.COM ' }).expect(200);
  expect(result.body).toMatchObject({ success: true, message: 'Password changed successfully' });
  expect(result.headers['set-cookie']).toEqual(expect.arrayContaining([
    expect.stringContaining('accessToken=;'),
    expect.stringContaining('refreshToken=;'),
  ]));
  expect(JSON.stringify(result.body)).not.toContain(user.password);
  expect(await bcrypt.compare(payload.newPassword, user.password)).toBe(true);
  expect(await bcrypt.compare(payload.currentPassword, user.password)).toBe(false);
  await expect(User.findUserByCredentials(payload.email, payload.newPassword)).resolves.toBe(user);
  await expect(User.findUserByCredentials(payload.email, payload.currentPassword)).rejects.toThrow('Invalid email or password');
  expect(refreshTokenRepository.revokeByUser).toHaveBeenCalledWith(id, { reason: 'password-change' });
  await expect(User.findUserByToken(token)).rejects.toThrow('Invalid token');
  await expect(User.findUserByToken(generateAccessToken({ _id: id, tokenVersion: 1 }))).resolves.toBe(user);

  jest.spyOn(refreshTokenRepository, 'findTokenForReuseDetection').mockResolvedValue({
    userId: id, revoked: false, expiresAt: new Date(Date.now() + 60000),
  });
  jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
  expect((await AuthService.refreshToken(oldRefresh)).statusCode).toBe(401);
});

test('updates the stored password and session version atomically with a compare-and-set', async () => {
  userRepository.changePassword.mockRestore();
  const update = jest.spyOn(User, 'findOneAndUpdate').mockResolvedValue(user);
  await userRepository.changePassword(id, 'old-hash', 'new-hash');
  expect(update).toHaveBeenCalledWith(
    { _id: id, password: 'old-hash' },
    { $set: { password: 'new-hash', tokens: [], passwordChangedAt: expect.any(Date) }, $inc: { tokenVersion: 1 } },
    { new: true },
  );
});

test('password reset also invalidates old token versions', async () => {
  jest.spyOn(AuthActionToken, 'findOneAndUpdate').mockResolvedValue({ userId: id });
  jest.spyOn(User, 'findById').mockResolvedValue(user);
  jest.spyOn(AuditService, 'logDurably').mockResolvedValue();
  const result = await AuthActionService.confirmPasswordReset('reset-token', payload.newPassword);
  expect(result.success).toBe(true);
  expect(await bcrypt.compare(payload.newPassword, user.password)).toBe(true);
  expect(user.tokenVersion).toBe(1);
  expect(refreshTokenRepository.revokeByUser).toHaveBeenCalledWith(id, { reason: 'password-reset' });
  await expect(User.findUserByToken(token)).rejects.toThrow('Invalid token');
});

test('does not overwrite a password changed by a concurrent request', async () => {
  userRepository.changePassword.mockResolvedValue(null);
  await change().expect(401);
  expect(refreshTokenRepository.revokeByUser).not.toHaveBeenCalled();
});

test('reports revocation failures rather than returning success', async () => {
  refreshTokenRepository.revokeByUser.mockRejectedValue(new Error('database unavailable'));
  app.use((err, _req, res, _next) => res.status(500).json({ success: false }));
  await change().expect(500);
  expect(user.tokenVersion).toBe(1);
});
