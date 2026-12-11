const userRepository = require('../repositories/userRepository');
const refreshTokenRepository = require('../repositories/refreshTokenRepository');
const {
  generateAccessToken,
  generateRefreshToken,
  hashPassword,
  comparePassword,
  createErrorResponse,
  createSuccessResponse
} = require('../utils/authUtils');
const config = require('../config/config');
const Logger = require('../utils/logger');
const SessionService = require('./sessionService');
const AuditService = require('./auditService');
const { randomUUID, createHash } = require('crypto');
const { verifyRefreshToken } = require('../utils/authUtils');

const hashToken = (token) => createHash('sha256').update(token).digest('hex');

/**
 * Authentication Service
 * Handles all authentication-related business logic
 */
class AuthService {
  /**
   * Register a new user
   * @param {Object} userData - User registration data
   * @returns {Promise<Object>} Registration result with tokens
   */
  static async register(userData, req = null) {
    try {
      Logger.info('User registration attempt');

      // Password hashing is handled by the user model pre-save middleware
      const user = await userRepository.create(userData);

      // Generate tokens
      const accessToken = generateAccessToken({ _id: user._id, tokenVersion: user.tokenVersion || 0 });
      const refreshToken = generateRefreshToken({ _id: user._id, tokenVersion: user.tokenVersion || 0, jti: randomUUID() });
      const refreshExpiry = new Date(Date.now() + config.jwt.refreshExpirationMs);
      const sessionMeta = req
        ? {
            deviceInfo: SessionService.getDeviceInfo(req),
            ipAddress: SessionService.getIpAddress(req),
            fingerprint: SessionService.createFingerprint(req),
          }
        : {};

      // Keep access token persistence for backward-compatible auth middleware.
      await userRepository.addToken(user._id, 'auth', accessToken);

      // Persist refresh token in dedicated collection.
      await refreshTokenRepository.createToken({
        userId: user._id,
        token: refreshToken,
        familyId: randomUUID(),
        expiresAt: refreshExpiry,
        revoked: false,
        ...sessionMeta,
      });

      await AuditService.log({
        actorId: user._id,
        action: 'auth.register',
        entityType: 'user',
        entityId: user._id.toString(),
        metadata: {},
      });

      Logger.info('User registered successfully', { userId: user._id });

      return createSuccessResponse({
        user: user.toJSON(),
        accessToken,
        refreshToken
      }, 'User registered successfully');

    } catch (error) {
      Logger.error('User registration failed', { errorName: error.name, errorCode: error.code });

      if (error.code === 11000) { // Duplicate key error
        return createErrorResponse('Email already exists', 409);
      }
      return createErrorResponse('Registration failed', 400);
    }
  }

  /**
   * Authenticate user login
   * @param {string} email - User email
   * @param {string} password - User password
   * @returns {Promise<Object>} Login result with tokens
   */
  static async login(email, password, req = null) {
    try {
      Logger.info('User login attempt');

      let user;
      try {
        user = await userRepository.findByCredentials(email, password);
      } catch (authError) {
        Logger.error('User login failed', { errorName: authError.name, errorCode: authError.code });
        return createErrorResponse(authError.message, 401);
      }

      // Generate new tokens
      const accessToken = generateAccessToken({ _id: user._id, tokenVersion: user.tokenVersion || 0 });
      const refreshToken = generateRefreshToken({ _id: user._id, tokenVersion: user.tokenVersion || 0, jti: randomUUID() });
      const refreshExpiry = new Date(Date.now() + config.jwt.refreshExpirationMs);
      const sessionMeta = req
        ? {
            deviceInfo: SessionService.getDeviceInfo(req),
            ipAddress: SessionService.getIpAddress(req),
            fingerprint: SessionService.createFingerprint(req),
          }
        : {};

      // Remove old short-lived access token and issue a new one.
      await userRepository.addToken(user._id, 'auth', accessToken);

      await refreshTokenRepository.createToken({
        userId: user._id,
        token: refreshToken,
        familyId: randomUUID(),
        expiresAt: refreshExpiry,
        revoked: false,
        ...sessionMeta,
      });

      await AuditService.log({
        actorId: user._id,
        action: 'auth.login',
        entityType: 'user',
        entityId: user._id.toString(),
        metadata: {},
      });

      Logger.info('User logged in successfully', { userId: user._id });

      return createSuccessResponse({
        user: user.toJSON(),
        accessToken,
        refreshToken
      }, 'Login successful');

    } catch (error) {
      Logger.error('User login failed', { errorName: error.name, errorCode: error.code, error: error.message });
      return createErrorResponse('Login failed', 500);
    }
  }

  /**
   * Refresh access token using refresh token
   * @param {string} refreshToken - Refresh token
   * @returns {Promise<Object>} New access token result
   */
  static async refreshToken(refreshToken, req = null) {
    try {
      const decoded = verifyRefreshToken(refreshToken);
      if (decoded.type !== 'refresh') return createErrorResponse('Invalid refresh token', 401);
      const tokenDoc = await refreshTokenRepository.findTokenForReuseDetection(refreshToken);
      if (!tokenDoc || String(tokenDoc.userId) !== String(decoded._id)) return createErrorResponse('Invalid refresh token', 401);
      if (tokenDoc.revoked) {
        if (tokenDoc.familyId) {
          await refreshTokenRepository.revokeFamilyForReuse(tokenDoc.familyId);
          await refreshTokenRepository.revokeFamily(tokenDoc.familyId, 'refresh-token-reuse');
        }
        await AuditService.log({ actorId: tokenDoc.userId, action: 'auth.refresh_reuse', entityType: 'refresh_token', entityId: tokenDoc._id.toString(), metadata: {} });
        return createErrorResponse('Refresh token reuse detected; sign in again', 401, { code: 'REFRESH_TOKEN_REUSE' });
      }
      if (tokenDoc.expiresAt <= new Date()) return createErrorResponse('Invalid refresh token', 401);
      const user = await userRepository.findById(decoded._id);
      if (!user || (decoded.tokenVersion || 0) !== (user.tokenVersion || 0)) return createErrorResponse('Invalid refresh token', 401);

      const incomingFingerprint = req ? SessionService.createFingerprint(req) : null;
      if (incomingFingerprint && tokenDoc.fingerprint && incomingFingerprint !== tokenDoc.fingerprint) {
        Logger.warn('Suspicious refresh token usage detected', {
          userId: user._id,
          tokenId: tokenDoc._id,
          ipAddress: req.ip,
        });
        await refreshTokenRepository.revokeFamily(tokenDoc.familyId, 'fingerprint-mismatch');
        await refreshTokenRepository.revokeToken(refreshToken, { reason: 'fingerprint-mismatch' });
        await AuditService.log({ actorId: user._id, action: 'auth.refresh_fingerprint_mismatch', entityType: 'refresh_token', entityId: tokenDoc._id.toString(), metadata: {} });
        return createErrorResponse('Invalid refresh token', 401);
      }

      const nextRefreshToken = generateRefreshToken({ _id: user._id, tokenVersion: user.tokenVersion || 0, jti: randomUUID() });
      const nextTokenHash = hashToken(nextRefreshToken);
      const familyId = tokenDoc.familyId || randomUUID();
      const refreshExpiry = new Date(Date.now() + config.jwt.refreshExpirationMs);
      await refreshTokenRepository.createToken({
        userId: user._id,
        token: nextRefreshToken,
        tokenHash: nextTokenHash,
        familyId,
        parentTokenHash: tokenDoc.tokenHash || hashToken(refreshToken),
        expiresAt: refreshExpiry,
        revoked: false,
        deviceInfo: req ? SessionService.getDeviceInfo(req) : tokenDoc.deviceInfo,
        ipAddress: req ? SessionService.getIpAddress(req) : tokenDoc.ipAddress,
        fingerprint: tokenDoc.fingerprint,
      });
      const consumed = await refreshTokenRepository.consumeForRotation(tokenDoc._id, nextTokenHash, familyId);
      if (!consumed) {
        await refreshTokenRepository.revokeFamily(familyId, 'refresh-token-reuse');
        await refreshTokenRepository.revokeFamilyForReuse(familyId);
        await AuditService.log({ actorId: user._id, action: 'auth.refresh_reuse', entityType: 'refresh_token', entityId: tokenDoc._id.toString(), metadata: { concurrent: true } });
        return createErrorResponse('Refresh token reuse detected; sign in again', 401, { code: 'REFRESH_TOKEN_REUSE' });
      }

      const newAccessToken = generateAccessToken({ _id: user._id, tokenVersion: user.tokenVersion || 0 });
      await userRepository.addToken(user._id, 'auth', newAccessToken);
      await userRepository.removeToken(user._id, refreshToken);

      Logger.info('Token refreshed successfully', { userId: user._id });

      await AuditService.log({
        actorId: user._id,
        action: 'auth.refresh',
        entityType: 'refresh_token',
        entityId: tokenDoc._id.toString(),
        metadata: { rotated: true },
      });

      return createSuccessResponse({
        accessToken: newAccessToken,
        refreshToken: nextRefreshToken,
        tokenType: 'Bearer',
        expiresIn: config.jwt.accessExpirationMs / 1000,
      }, 'Token refreshed successfully');

    } catch (error) {
      Logger.error('Token refresh failed', { error: error.message });
      return createErrorResponse('Invalid refresh token', 401);
    }
  }

  static async changePassword(user, email, currentPassword, newPassword) {
    if (user.email !== email || !(await comparePassword(currentPassword, user.password))) {
      return createErrorResponse('Invalid email or current password', 400);
    }
    if (await comparePassword(newPassword, user.password)) {
      return createErrorResponse('New password must differ from the current password', 400);
    }

    const newHash = await hashPassword(newPassword);
    const updated = await userRepository.changePassword(user._id, user.password, newHash);
    if (!updated) {
      return createErrorResponse('Password has changed; sign in again', 401);
    }
    await refreshTokenRepository.revokeByUser(user._id, { reason: 'password-change' });
    await AuditService.log({
      actorId: user._id,
      action: 'auth.password_change',
      entityType: 'user',
      entityId: user._id.toString(),
      metadata: {},
    });
    return createSuccessResponse(null, 'Password changed successfully');
  }

  /**
   * Logout user by removing specific token
   * @param {string} userId - User ID
   * @param {string} token - Token to remove
   * @returns {Promise<Object>} Logout result
   */
  static async logout(userId, token, refreshToken = null, req = null) {
    try {
      Logger.info('User logout attempt', { userId });

      const user = await userRepository.removeToken(userId, token);

      if (refreshToken) {
        await refreshTokenRepository.revokeToken(refreshToken, { reason: 'logout-current-session' });
      }

      if (!user) {
        return createErrorResponse('User not found', 404);
      }

      Logger.info('User logged out successfully', { userId });

      await AuditService.log({
        actorId: userId,
        action: 'auth.logout',
        entityType: 'user',
        entityId: userId.toString(),
        metadata: {},
      });

      return createSuccessResponse(null, 'Logged out successfully');

    } catch (error) {
      Logger.error('User logout failed', { error: error.message, userId });
      return createErrorResponse('Logout failed', 500);
    }
  }

  /**
   * Logout user from all devices by clearing all tokens
   * @param {string} userId - User ID
   * @returns {Promise<Object>} Logout all result
   */
  static async logoutAll(userId, req = null) {
    try {
      Logger.info('User logout all attempt', { userId });

      const user = await userRepository.removeAllTokens(userId);

      if (!user) {
        return createErrorResponse('User not found', 404);
      }

      Logger.info('User logged out from all devices', { userId });

      await AuditService.log({
        actorId: userId,
        action: 'auth.logout_all',
        entityType: 'user',
        entityId: userId.toString(),
        metadata: {},
      });

      return createSuccessResponse(null, 'Logged out from all devices successfully');

    } catch (error) {
      Logger.error('User logout all failed', { error: error.message, userId });
      return createErrorResponse('Logout failed', 500);
    }
  }

  /**
   * Verify user by token and return user data
   * @param {string} token - Access token
   * @returns {Promise<Object>} User verification result
   */
  static async verifyUser(token) {
    try {
      Logger.debug('Token verification attempt');

      const user = await userRepository.findByToken(token);

      Logger.debug('Token verified successfully', { userId: user._id });

      return createSuccessResponse({
        user: user.toJSON(),
        token
      });

    } catch (error) {
      Logger.error('Token verification failed', { error: error.message });
      return createErrorResponse('Invalid token', 401);
    }
  }

  /**
   * Update user profile
   * @param {string} userId - User ID
   * @param {Object} updateData - Data to update
   * @returns {Promise<Object>} Update result
   */
  static async updateProfile(userId, updateData) {
    try {
      Logger.info('Profile update attempt', { userId });

      const user = await userRepository.updateProfile(userId, updateData);

      if (!user) {
        return createErrorResponse('User not found', 404);
      }

      Logger.info('Profile updated successfully', { userId });

      await AuditService.log({
        actorId: userId,
        action: 'profile.update',
        entityType: 'user',
        entityId: userId.toString(),
        metadata: { fields: Object.keys(updateData || {}) },
      });

      return createSuccessResponse({
        user: user.toJSON()
      }, 'Profile updated successfully');

    } catch (error) {
      Logger.error('Profile update failed', { error: error.message, userId });
      return createErrorResponse('Profile update failed', 400);
    }
  }
}

module.exports = AuthService;
