process.env.BCRYPT_SALT_ROUNDS = '4';

const express = require('express');
const request = require('supertest');
const bcrypt = require('bcrypt');
const { createHash } = require('crypto');
const nodemailer = require('nodemailer');
const { User } = require('../models/user');
const { AuthActionToken } = require('../models/authActionToken');
const userRepository = require('../src/repositories/userRepository');
const refreshTokenRepository = require('../src/repositories/refreshTokenRepository');
const AuditService = require('../src/services/auditService');
const AuthService = require('../src/services/authService');
const { generateAccessToken, generateRefreshToken } = require('../src/utils/authUtils');
const router = require('../src/controllers/userController');

const app = express();
app.set('trust proxy', 'loopback');
app.use(express.json());
app.use('/api/user', router);

const id = '64a1b2c3d4e5f6a7b8c9d001';
const email = 'owner@example.com';
const newPassword = 'NewPassword456';
let user;
let actions;
let sendMail;

const post = (path, body, ip) => request(app).post(`/api/user/password-reset/${path}`)
  .set('X-Forwarded-For', ip)
  .send(body);

beforeEach(async () => {
  user = {
    _id: id,
    email,
    password: await bcrypt.hash('OldPassword123', 4),
    tokenVersion: 0,
    passwordChangedAt: null,
    updateLastLogin: jest.fn().mockResolvedValue(),
    incLoginAttempts: jest.fn().mockResolvedValue(),
  };
  actions = [];
  sendMail = jest.fn().mockResolvedValue({});
  jest.spyOn(nodemailer, 'createTransport').mockReturnValue({ sendMail });
  jest.spyOn(User, 'findOne').mockImplementation(async (filter) => (
    filter.email && filter.email !== email ? null : user
  ));
  jest.spyOn(User, 'findById').mockImplementation(async () => user);
  jest.spyOn(AuthActionToken, 'updateMany').mockImplementation(async (filter, update) => {
    actions.filter((action) => action.userId === filter.userId && action.purpose === filter.purpose && !action.usedAt)
      .forEach((action) => { action.usedAt = update.$set.usedAt; });
  });
  jest.spyOn(AuthActionToken, 'create').mockImplementation(async (data) => {
    const action = { ...data, createdAt: new Date(), usedAt: null };
    actions.push(action);
    return action;
  });
  jest.spyOn(AuthActionToken, 'findOneAndUpdate').mockImplementation(async (filter, update) => {
    const action = actions.find((entry) => entry.tokenHash === filter.tokenHash
      && entry.purpose === filter.purpose && !entry.usedAt && entry.expiresAt > filter.expiresAt.$gt);
    if (action) action.usedAt = update.$set.usedAt;
    return action || null;
  });
  jest.spyOn(userRepository, 'changePassword').mockImplementation(async (_id, oldHash, newHash) => {
    if (oldHash !== user.password) return null;
    user.password = newHash;
    user.tokenVersion += 1;
    user.passwordChangedAt = new Date();
    return user;
  });
  jest.spyOn(userRepository, 'findById').mockImplementation(async () => user);
  jest.spyOn(refreshTokenRepository, 'revokeByUser').mockResolvedValue({});
  jest.spyOn(AuditService, 'logDurably').mockResolvedValue({});
});

const requestLink = async (ip) => {
  await post('request', { email }, ip).expect(200);
  const link = sendMail.mock.calls[sendMail.mock.calls.length - 1][0].text.match(/https?:\/\/\S+/)[0];
  return new URL(link).searchParams.get('token');
};

test('emails a hashed, expiring token and resets without the old password', async () => {
  const ip = '192.0.2.1';
  const accessToken = generateAccessToken({ _id: id });
  const refreshToken = generateRefreshToken({ _id: id });
  const token = await requestLink(ip);
  expect(actions[0].tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
  expect(JSON.stringify(actions)).not.toContain(token);
  expect(actions[0].expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 60 * 1000);
  expect(actions[0].expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(30 * 60 * 1000);

  await post('confirm', { token, password: newPassword, confirmPassword: 'different' }, ip).expect(400);
  expect(actions[0].usedAt).toBeNull();
  const response = await post('confirm', { token, password: newPassword, confirmPassword: newPassword }, ip).expect(200);
  expect(response.body).toMatchObject({ success: true, message: 'Password reset successfully' });
  expect(JSON.stringify(response.body)).not.toContain(token);
  await expect(User.findUserByCredentials(email, newPassword)).resolves.toBe(user);
  await expect(User.findUserByCredentials(email, 'OldPassword123')).rejects.toThrow('Invalid email or password');
  await expect(User.findUserByToken(accessToken)).rejects.toThrow('Invalid token');
  jest.spyOn(refreshTokenRepository, 'findTokenForReuseDetection').mockResolvedValue({
    userId: id, revoked: false, expiresAt: new Date(Date.now() + 60000),
  });
  expect((await AuthService.refreshToken(refreshToken)).statusCode).toBe(401);
  expect(refreshTokenRepository.revokeByUser).toHaveBeenCalledWith(id, { reason: 'password-reset' });
  await post('confirm', { token, password: newPassword }, ip).expect(400);
});

test('returns the same response for unknown accounts and delivery errors', async () => {
  const ip = '192.0.2.2';
  const unknown = await post('request', { email: 'unknown@example.com' }, ip).expect(200);
  sendMail.mockRejectedValue(new Error('delivery unavailable'));
  const failure = await post('request', { email }, ip).expect(200);
  expect(failure.body.message).toBe(unknown.body.message);
  expect(failure.body.success).toBe(true);
});

test('rejects invalid, expired and superseded tokens', async () => {
  const ip = '192.0.2.3';
  const expired = await requestLink(ip);
  actions[0].expiresAt = new Date(Date.now() - 1);
  await post('confirm', { token: expired, password: newPassword }, ip).expect(400);
  const superseded = await requestLink(ip);
  const latest = await requestLink(ip);
  await post('confirm', { token: superseded, password: newPassword }, ip).expect(400);
  expect(actions[2].usedAt).toBeNull();
  expect(latest).not.toBe(superseded);
  expect(userRepository.changePassword).not.toHaveBeenCalled();
});

test('rejects an outstanding reset link after a password change', async () => {
  const ip = '192.0.2.4';
  const token = await requestLink(ip);
  user.tokenVersion = 1;
  user.passwordChangedAt = new Date();
  await post('confirm', { token, password: newPassword }, ip).expect(400);
  expect(userRepository.changePassword).not.toHaveBeenCalled();
});

test('rejects a legacy reset link issued before a password change', async () => {
  const ip = '192.0.2.5';
  const token = await requestLink(ip);
  delete actions[0].tokenVersion;
  user.passwordChangedAt = new Date(actions[0].createdAt.getTime() + 1);
  await post('confirm', { token, password: newPassword }, ip).expect(400);
  expect(userRepository.changePassword).not.toHaveBeenCalled();
});

test('rejects invalid token input and passwords exceeding bcrypt limits', async () => {
  const ip = '192.0.2.6';
  await post('confirm', { token: 'bad', password: newPassword }, ip).expect(400);
  await post('confirm', { token: 'x'.repeat(43), password: newPassword }, ip).expect(400);
  const longPassword = 'é'.repeat(37);
  await post('confirm', { token: 'x'.repeat(43), password: longPassword }, ip).expect(400);
  await post('confirm', { token: 'x'.repeat(43), password: 'short' }, ip).expect(400);
  expect(userRepository.changePassword).not.toHaveBeenCalled();
});

test('allows an unexpired legacy link if the password has not changed', async () => {
  const ip = '192.0.2.8';
  const token = await requestLink(ip);
  delete actions[0].tokenVersion;
  await post('confirm', { token, password: newPassword }, ip).expect(200);
  expect(await bcrypt.compare(newPassword, user.password)).toBe(true);
});

test('allows only one of two concurrent uses of the same link', async () => {
  const ip = '192.0.2.9';
  const token = await requestLink(ip);
  const responses = await Promise.all([
    post('confirm', { token, password: newPassword }, ip),
    post('confirm', { token, password: newPassword }, ip),
  ]);
  expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
  expect(userRepository.changePassword).toHaveBeenCalledTimes(1);
});

test('rate limits recovery requests and confirmations', async () => {
  const ip = '192.0.2.7';
  for (let i = 0; i < 5; i += 1) {
    await post('request', { email: 'unknown@example.com' }, ip).expect(200);
  }
  const response = await post('confirm', { token: 'x'.repeat(43), password: newPassword }, ip).expect(429);
  expect(response.headers['retry-after']).toBeTruthy();
});
