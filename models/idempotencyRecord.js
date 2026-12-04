const mongoose = require('mongoose');
const { Schema } = mongoose;

const IdempotencyRecordSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, required: true, ref: 'User' },
  operation: { type: String, required: true, enum: ['invoice.create', 'invoice.send'] },
  key: { type: String, required: true, maxlength: 128 },
  requestHash: { type: String, required: true },
  status: { type: String, required: true, enum: ['processing', 'completed'], default: 'processing' },
  lockToken: { type: String, required: true },
  leaseUntil: { type: Date, required: true },
  response: { type: Schema.Types.Mixed, default: null },
  expiresAt: { type: Date, required: true },
}, { timestamps: true });

IdempotencyRecordSchema.index(
  { tenantId: 1, operation: 1, key: 1 },
  { unique: true, name: 'tenant_operation_key_unique' }
);
IdempotencyRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'idempotency_expiry_ttl' });

const IdempotencyRecord = mongoose.model('IdempotencyRecord', IdempotencyRecordSchema, 'idempotency_records');

module.exports = { IdempotencyRecord };
