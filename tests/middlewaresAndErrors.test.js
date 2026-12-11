const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

const { hasRoleAccess, hasPermissions, ROLE_HIERARCHY, ROLE_DEFAULT_PERMISSIONS } = require('../src/auth/rbac');
const { authorizeRoles, authorizePermissions } = require('../src/middlewares/authorization');
const { errorHandler, notFoundHandler, asyncHandler } = require('../src/middlewares/errorHandler');
const { authenticate, optionalAuthenticate } = require('../src/middlewares/authenticate');
const { validateObjectIdParam } = require('../src/middlewares/objectId');
const requestContext = require('../src/middlewares/requestContext');
const {
  AppError,
  AuthError,
  NotFoundError,
  PaymentError,
  ValidationError,
} = require('../src/errors');
const { dateFilterSchema, reportQuerySchema } = require('../src/validations/commonValidations');
const { createSuccessResponse } = require('../src/helpers/responseHelper');
const { generateAccessToken } = require('../src/utils/authUtils');
const { User } = require('../models/user');
const Logger = require('../src/utils/logger');
const storage = require('../src/config/storage');
const { swaggerSpec } = require('../src/config/swagger');
const dtoSchemas = require('../src/contracts/dto.schemas');
const { startJobs } = require('../src/jobs/cleanupJobs');

describe('Middlewares, RBAC, Errors, Utils, and Config Unit Tests', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('RBAC role and permission checks', () => {
    expect(ROLE_HIERARCHY.owner).toBeGreaterThan(ROLE_HIERARCHY.viewer);
    expect(ROLE_DEFAULT_PERMISSIONS.owner).toContain('*');
    expect(hasRoleAccess('owner', ['owner', 'admin'])).toBe(true);
    expect(hasRoleAccess('owner', [])).toBe(true);
    expect(hasRoleAccess('viewer', ['owner'])).toBe(false);
    expect(hasPermissions({ role: 'owner' }, ['payment:write'])).toBe(true);
    expect(hasPermissions({ role: 'owner' }, [])).toBe(true);
    expect(hasPermissions({ role: 'viewer', permissions: [] }, ['payment:write'])).toBe(false);
  });

  test('authorizeRoles and authorizePermissions middlewares', () => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();

    authorizeRoles('owner')({}, res, next);
    expect(res.status).toHaveBeenCalledWith(401);

    authorizeRoles('owner')({ user: { role: 'viewer' } }, res, next);
    expect(res.status).toHaveBeenCalledWith(403);

    authorizeRoles('owner')({ user: { role: 'owner' } }, res, next);
    expect(next).toHaveBeenCalledTimes(1);

    authorizePermissions('invoice:read')({}, res, next);
    expect(res.status).toHaveBeenCalledWith(401);

    authorizePermissions('invoice:read')({ user: { role: 'viewer', permissions: [] } }, res, next);
    expect(res.status).toHaveBeenCalledWith(403);

    authorizePermissions('invoice:read')({ user: { role: 'owner', permissions: [] } }, res, next);
    expect(next).toHaveBeenCalledTimes(3);
  });

  test('authenticate middleware handles missing, invalid, valid, and inactive tokens', async () => {
    const app = express();
    app.get('/test', authenticate, (req, res) => res.json({ userId: req.user._id }));

    expect((await request(app).get('/test')).status).toBe(401);

    const token = generateAccessToken({ _id: '64a1b2c3d4e5f6a7b8c9d001', tokenVersion: 0 });
    jest.spyOn(User, 'findUserByToken').mockResolvedValueOnce(null);
    expect((await request(app).get('/test').set('Authorization', `Bearer ${token}`)).status).toBe(401);

    jest.spyOn(User, 'findUserByToken').mockResolvedValueOnce({
      _id: '64a1b2c3d4e5f6a7b8c9d001',
      lastActivityAt: new Date(0),
      save: jest.fn(),
    });
    expect((await request(app).get('/test').set('Authorization', `Bearer ${token}`)).status).toBe(401);

    const save = jest.fn().mockResolvedValue(true);
    jest.spyOn(User, 'findUserByToken').mockResolvedValueOnce({
      _id: '64a1b2c3d4e5f6a7b8c9d001',
      lastActivityAt: new Date(),
      save,
    });
    const ok = await request(app).get('/test').set('Authorization', `Bearer ${token}`);
    expect(ok.status).toBe(200);
    expect(save).toHaveBeenCalled();

    const optApp = express();
    optApp.get('/opt', optionalAuthenticate, (req, res) => res.json({ hasUser: Boolean(req.user) }));
    expect((await request(optApp).get('/opt')).body.hasUser).toBe(false);
    jest.spyOn(User, 'findUserByToken').mockResolvedValueOnce({ _id: '64a1b2c3d4e5f6a7b8c9d001' });
    expect((await request(optApp).get('/opt').set('Authorization', `Bearer ${token}`)).body.hasUser).toBe(true);
  });

  test('errorHandler, notFoundHandler, asyncHandler, and custom Error classes', async () => {
    const app = express();
    app.use(requestContext);
    app.get('/validation', (_req, _res, next) => next(new ValidationError('Bad input', ['f1'])));
    app.get('/auth', (_req, _res, next) => next(new AuthError('Denied')));
    app.get('/notfound', (_req, _res, next) => next(new NotFoundError('Missing')));
    app.get('/payment', (_req, _res, next) => next(new PaymentError('Card failed')));
    app.get('/jwt', (_req, _res, next) => next(Object.assign(new Error('bad'), { name: 'JsonWebTokenError' })));
    app.get('/expired', (_req, _res, next) => next(Object.assign(new Error('exp'), { name: 'TokenExpiredError' })));
    app.get('/dup', (_req, _res, next) => next(Object.assign(new Error('dup'), { code: 11000 })));
    app.get('/stripe', (_req, _res, next) => next(Object.assign(new Error('card'), { type: 'StripeCardError' })));
    app.get('/mongoose', (_req, _res, next) => next(Object.assign(new Error('val'), { name: 'ValidationError', errors: { a: { message: 'req' } } })));
    app.get('/joi', (_req, _res, next) => next(Object.assign(new Error('joi'), { isJoi: true, details: [{ message: 'invalid' }] })));
    app.get('/boom', asyncHandler(async () => { throw new Error('Crash'); }));
    app.use(notFoundHandler);
    app.use(errorHandler);

    expect((await request(app).get('/validation')).status).toBe(400);
    expect((await request(app).get('/auth')).status).toBe(401);
    expect((await request(app).get('/notfound')).status).toBe(404);
    expect((await request(app).get('/payment')).status).toBe(400);
    expect((await request(app).get('/jwt')).status).toBe(401);
    expect((await request(app).get('/expired')).status).toBe(401);
    expect((await request(app).get('/dup')).status).toBe(409);
    expect((await request(app).get('/stripe')).status).toBe(400);
    expect((await request(app).get('/mongoose')).status).toBe(400);
    expect((await request(app).get('/joi')).status).toBe(400);
    expect((await request(app).get('/boom')).status).toBe(500);
    expect((await request(app).get('/unknown-route')).status).toBe(404);
    expect(new AppError('test', 418).statusCode).toBe(418);
  });

  test('validateObjectId middleware, commonValidations, sendPaginated, Logger, swagger, storage, cleanupJobs', async () => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    validateObjectIdParam()({ params: { id: 'bad' } }, res, next);
    expect(res.status).toHaveBeenCalledWith(400);
    validateObjectIdParam()({ params: { id: new mongoose.Types.ObjectId().toString() } }, res, next);
    expect(next).toHaveBeenCalled();

    expect(dateFilterSchema.validate({ startDate: '2026-06-01', endDate: '2026-01-01' }).error).toBeTruthy();
    expect(reportQuerySchema.validate({ startDate: '2026-06-01', endDate: '2026-01-01' }).error).toBeTruthy();

    expect(createSuccessResponse([{ id: 1 }], 'OK', 200).statusCode).toBe(200);

    Logger.debug('dbg', { password: 'secret' });
    Logger.http('GET /health');
    expect(swaggerSpec.openapi).toBe('3.0.3');
    expect(dtoSchemas).toBeDefined();
    expect(typeof storage.createTempPdfPath).toBe('function');

    const cron = require('node-cron');
    const schedSpy = jest.spyOn(cron, 'schedule').mockReturnValue({ stop: jest.fn() });
    startJobs();
    expect(schedSpy).not.toHaveBeenCalled();

    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    startJobs();
    expect(schedSpy).toHaveBeenCalled();
    process.env.NODE_ENV = prevEnv;

    jest.spyOn(mongoose, 'connect').mockResolvedValueOnce({});
    Object.defineProperty(mongoose.connection, 'db', {
      configurable: true,
      value: {
        listCollections: () => ({ toArray: async () => [{ name: 'refresh_tokens' }] }),
        collection: () => ({
          indexes: async () => [{ name: 'token_1' }],
          dropIndex: jest.fn().mockResolvedValue(true),
        }),
      },
    });
    const initializeApp = require('../src/app');
    const expressApp = await initializeApp();
    expect(typeof expressApp).toBe('function');
  });
});
