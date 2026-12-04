const { randomUUID, createHash } = require('crypto');
const { IdempotencyRecord } = require('../../models/idempotencyRecord');
const { createErrorResponse } = require('../helpers/responseHelper');

const sortObject = (value) => {
  if (Array.isArray(value)) return value.map(sortObject);
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  return Object.keys(value).sort().reduce((result, key) => {
    result[key] = sortObject(value[key]);
    return result;
  }, {});
};

const hashRequest = (payload) => createHash('sha256')
  .update(JSON.stringify(sortObject(payload)))
  .digest('hex');

class IdempotencyService {
  static hashRequest(payload) {
    return hashRequest(payload);
  }

  static async execute({ tenantId, operation, key, payload, handler }) {
    const requestHash = hashRequest(payload);
    const lockToken = randomUUID();
    const now = new Date();
    const leaseUntil = new Date(now.getTime() + 5 * 60 * 1000);
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    let record;

    try {
      record = await IdempotencyRecord.create({
        tenantId,
        operation,
        key,
        requestHash,
        status: 'processing',
        lockToken,
        leaseUntil,
        expiresAt,
      });
    } catch (error) {
      if (error.code !== 11000) throw error;
      record = await IdempotencyRecord.findOne({ tenantId, operation, key });
      if (!record) {
        return createErrorResponse('Idempotent request is being initialized; retry shortly', 409, { code: 'IDEMPOTENCY_IN_PROGRESS' });
      }
      if (record.requestHash !== requestHash) {
        return createErrorResponse('Idempotency key was already used with a different request', 409, { code: 'IDEMPOTENCY_KEY_REUSED' });
      }
      if (record.status === 'completed') return record.response;
      if (record.leaseUntil > now) {
        return createErrorResponse('An operation with this idempotency key is in progress', 409, { code: 'IDEMPOTENCY_IN_PROGRESS' });
      }

      record = await IdempotencyRecord.findOneAndUpdate(
        { _id: record._id, status: 'processing', requestHash, leaseUntil: { $lte: now } },
        { $set: { lockToken, leaseUntil, expiresAt } },
        { new: true }
      );
      if (!record) return createErrorResponse('An operation with this idempotency key is in progress', 409, { code: 'IDEMPOTENCY_IN_PROGRESS' });
    }

    let response;
    try {
      response = await handler();
    } catch (error) {
      response = createErrorResponse('Operation failed; retry with the same idempotency key', 500, { code: 'IDEMPOTENT_OPERATION_FAILED' });
    }

    const saved = await IdempotencyRecord.updateOne(
      { _id: record._id, lockToken, status: 'processing' },
      { $set: { status: 'completed', response, leaseUntil: new Date(0) } }
    );
    if (saved.modifiedCount !== 1) {
      return createErrorResponse('Operation result could not be recorded; retry with the same idempotency key', 503, { code: 'IDEMPOTENCY_RESULT_NOT_RECORDED' });
    }
    return response;
  }
}

module.exports = IdempotencyService;
