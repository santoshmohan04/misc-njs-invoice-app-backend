const { User } = require("../../models/user");
const { extractToken } = require("../utils/authUtils");
const config = require('../config/config');
const Logger = require('../utils/logger');
const { sendError } = require('../helpers/responseHelper');

/**
 * Authentication middleware
 * Verifies JWT access token and attaches user to request
 */
const authenticate = async (req, res, next) => {
  try {
    const token = extractToken(req);

    if (!token) {
      return sendError(res, "Access denied. No token provided.", 401, { code: 'AUTHENTICATION_REQUIRED' });
    }

    const user = await User.findUserByToken(token);

    if (!user) {
      return sendError(res, "Invalid token.", 401, { code: 'INVALID_ACCESS_TOKEN' });
    }

    if (user.lastActivityAt) {
      const inactivityMs = Date.now() - new Date(user.lastActivityAt).getTime();
      if (inactivityMs > config.auth.inactivityTimeoutMs) {
        return sendError(res, 'Session expired due to inactivity.', 401, { code: 'SESSION_INACTIVE' });
      }
    }

    user.lastActivityAt = new Date();
    await user.save();

    // Attach user and token to request object
    req.user = user;
    req.token = token;

    next();
  } catch (error) {
    Logger.warn('authentication.request_rejected', { errorName: error.name });
    return sendError(res, "Invalid token.", 401, { code: 'INVALID_ACCESS_TOKEN' });
  }
};

/**
 * Optional authentication middleware
 * Attaches user to request if token is valid, but doesn't fail if no token
 */
const optionalAuthenticate = async (req, res, next) => {
  try {
    const token = extractToken(req);

    if (token) {
      const user = await User.findUserByToken(token);
      if (user) {
        req.user = user;
        req.token = token;
      }
    }

    next();
  } catch (error) {
    // Silently continue without authentication
    next();
  }
};

/**
 * Admin authentication middleware (placeholder for future admin roles)
 * Currently same as regular authenticate, but can be extended for role-based access
 */
const authenticateAdmin = authenticate;

module.exports = {
  authenticate,
  optionalAuthenticate,
  authenticateAdmin
};
