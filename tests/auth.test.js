jest.mock('../src/repositories/userRepository', () => ({
  create: jest.fn(),
  findByCredentials: jest.fn(),
  addToken: jest.fn(),
  findByRefreshToken: jest.fn(),
  removeToken: jest.fn(),
  removeAllTokens: jest.fn(),
  findByToken: jest.fn(),
  updateProfile: jest.fn(),
}));

jest.mock('../src/repositories/refreshTokenRepository', () => ({
  createToken: jest.fn(),
  findActiveToken: jest.fn(),
  updateById: jest.fn(),
  revokeToken: jest.fn(),
  revokeByUser: jest.fn(),
}));

const AuthService = require('../src/services/authService');
const userRepository = require('../src/repositories/userRepository');
const refreshTokenRepository = require('../src/repositories/refreshTokenRepository');
const { AuditLog } = require('../models/auditLog');
const { createMockUser } = require('./utils/mockAuth');

describe('AuthService', () => {
  test('login returns success envelope with access and refresh tokens', async () => {
    const auditWrite = jest.spyOn(AuditLog, 'create').mockResolvedValue({});
    userRepository.findByCredentials.mockResolvedValue(createMockUser());
    const result = await AuthService.login('owner@example.com', 'Secure123!');

    await new Promise((resolve) => setImmediate(resolve));
    expect(auditWrite).toHaveBeenCalledWith(expect.objectContaining({
      action: 'auth.login',
      entityType: 'user',
    }));
    await Promise.all(auditWrite.mock.results.map(({ value }) => value));
    expect(result.success).toBe(true);
    expect(result.data.accessToken).toBeTruthy();
    expect(result.data.refreshToken).toBeTruthy();
    expect(userRepository.addToken).toHaveBeenCalled();
    expect(refreshTokenRepository.createToken).toHaveBeenCalled();
  });

  test('login returns 401 when credentials are invalid', async () => {
    userRepository.findByCredentials.mockRejectedValue(new Error('Invalid email or password'));

    const result = await AuthService.login('owner@example.com', 'wrong-password');

    expect(result.success).toBe(false);
    expect(result.statusCode).toBe(401);
    expect(result.message).toBe('Invalid email or password');
  });

  test('login returns 500 without leaking database errors when token persistence fails', async () => {
    userRepository.findByCredentials.mockResolvedValue(createMockUser());
    userRepository.addToken.mockResolvedValue({});
    refreshTokenRepository.createToken.mockRejectedValue(
      new Error('E11000 duplicate key error collection: invoice-app.refresh_tokens index: token_1 dup key: { token: null }')
    );

    const result = await AuthService.login('owner@example.com', 'Secure123!');

    expect(result.success).toBe(false);
    expect(result.statusCode).toBe(500);
    expect(result.message).toBe('Login failed');
  });
});
