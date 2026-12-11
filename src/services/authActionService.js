const { randomBytes, createHash } = require('crypto');
const { AuthActionToken } = require('../../models/authActionToken');
const { User } = require('../../models/user');
const userRepository = require('../repositories/userRepository');
const refreshTokenRepository = require('../repositories/refreshTokenRepository');
const { hashPassword } = require('../utils/authUtils');
const config = require('../config/config');
const AuditService = require('./auditService');
const Logger = require('../utils/logger');

const hash = (token) => createHash('sha256').update(token).digest('hex');
const safeMessage = 'If the account is eligible, instructions will be sent to its email address.';

class AuthActionService {
  static async issue(user, purpose, req) {
    await AuthActionToken.updateMany({ userId: user._id, purpose, usedAt: null }, { $set: { usedAt: new Date() } });
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + (purpose === 'password_reset' ? 30 : 24 * 60) * 60 * 1000);
    await AuthActionToken.create({
      userId: user._id,
      purpose,
      tokenHash: hash(token),
      expiresAt,
      ...(purpose === 'password_reset' ? { tokenVersion: user.tokenVersion || 0 } : {}),
    });
    const origin = String(config.security.frontendUrl).replace(/\/$/, '');
    const route = purpose === 'password_reset' ? 'password-reset' : 'verify-email';
    const link = `${origin}/${route}?token=${encodeURIComponent(token)}`;
    const nodemailer = require('nodemailer');
    const transporter = nodemailer.createTransport({
      service: config.email.service,
      auth: { user: config.email.user, pass: config.email.pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
    await transporter.sendMail({
      from: config.email.from,
      to: user.email,
      subject: purpose === 'password_reset' ? 'Reset your password' : 'Verify your email address',
      text: `Use this one-time link before it expires: ${link}`,
    });
    await AuditService.logDurably({
      actorId: user._id,
      action: `auth.${purpose}.requested`,
      entityType: 'user',
      entityId: user._id.toString(),
      metadata: { expiresAt },
    });
  }

  static async requestPasswordReset(email, req) {
    try {
      const user = await User.findOne({ email: String(email).trim().toLowerCase() });
      if (user) await this.issue(user, 'password_reset', req);
      return { success: true, message: safeMessage, data: null };
    } catch (error) {
      Logger.warn('auth.password_reset.delivery_failed', { errorName: error.name });
      return { success: true, message: safeMessage, data: null };
    }
  }

  static async confirmPasswordReset(token, password, req) {
    const action = await AuthActionToken.findOneAndUpdate(
      { tokenHash: hash(token), purpose: 'password_reset', usedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { usedAt: new Date() } },
      { new: true }
    );
    if (!action) return { success: false, message: 'Reset token is invalid or expired', statusCode: 400, errors: { code: 'AUTH_ACTION_TOKEN_INVALID' } };
    const user = await User.findById(action.userId);
    if (!user) return { success: false, message: 'Reset token is invalid or expired', statusCode: 400, errors: { code: 'AUTH_ACTION_TOKEN_INVALID' } };
    const staleToken = action.tokenVersion != null
      ? action.tokenVersion !== (user.tokenVersion || 0)
      : user.passwordChangedAt && (!action.createdAt || action.createdAt <= user.passwordChangedAt);
    if (staleToken) return { success: false, message: 'Reset token is invalid or expired', statusCode: 400, errors: { code: 'AUTH_ACTION_TOKEN_INVALID' } };
    const updated = await userRepository.changePassword(user._id, user.password, await hashPassword(password));
    if (!updated) return { success: false, message: 'Password has changed; request a new reset link', statusCode: 400 };
    await refreshTokenRepository.revokeByUser(user._id, { reason: 'password-reset' });
    await AuditService.logDurably({ actorId: user._id, action: 'auth.password_reset.completed', entityType: 'user', entityId: user._id.toString(), metadata: {} });
    return { success: true, message: 'Password reset successfully', data: null };
  }

  static async requestEmailVerification(userId, req) {
    try {
      const user = await User.findById(userId);
      if (!user) return { success: false, message: 'User not found', statusCode: 404 };
      if (user.emailVerified) return { success: true, message: 'Email address is already verified', data: null };
      await this.issue(user, 'email_verification', req);
      return { success: true, message: safeMessage, data: null };
    } catch (error) {
      Logger.warn('auth.email_verification.delivery_failed', { userId, errorName: error.name });
      return { success: false, message: 'Could not send verification instructions', statusCode: 503, errors: { code: 'AUTH_EMAIL_UNAVAILABLE' } };
    }
  }

  static async confirmEmailVerification(token, req) {
    const action = await AuthActionToken.findOneAndUpdate(
      { tokenHash: hash(token), purpose: 'email_verification', usedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { usedAt: new Date() } },
      { new: true }
    );
    if (!action) return { success: false, message: 'Verification token is invalid or expired', statusCode: 400, errors: { code: 'AUTH_ACTION_TOKEN_INVALID' } };
    const user = await User.findByIdAndUpdate(action.userId, { $set: { emailVerified: true } }, { new: true });
    if (!user) return { success: false, message: 'Verification token is invalid or expired', statusCode: 400, errors: { code: 'AUTH_ACTION_TOKEN_INVALID' } };
    await AuditService.logDurably({ actorId: user._id, action: 'auth.email_verification.completed', entityType: 'user', entityId: user._id.toString(), metadata: {} });
    return { success: true, message: 'Email address verified successfully', data: { emailVerified: true } };
  }
}

module.exports = AuthActionService;
