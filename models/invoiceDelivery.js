const mongoose = require('mongoose');
const { Schema } = mongoose;

const InvoiceDeliverySchema = new Schema({
  invoiceId: { type: Schema.Types.ObjectId, required: true, ref: 'Invoice', index: true },
  paymentId: { type: Schema.Types.ObjectId, required: true, ref: 'Payment' },
  merchantId: { type: Schema.Types.ObjectId, required: true, ref: 'User' },
  idempotencyKey: { type: String, required: true, maxlength: 128 },
  status: { type: String, enum: ['queued', 'sending', 'sent', 'failed', 'outcome_unknown'], required: true, default: 'queued' },
  activeInvoiceKey: { type: String, default: null, select: false },
  attemptCount: { type: Number, min: 0, default: 0 },
  providerMessageId: { type: String, default: null },
  acceptedAt: { type: Date, default: null },
  lastErrorCode: { type: String, default: null },
  lastErrorMessage: { type: String, default: null, maxlength: 500 },
}, { timestamps: true });

InvoiceDeliverySchema.index(
  { merchantId: 1, idempotencyKey: 1 },
  { unique: true, name: 'merchant_idempotency_key_unique' }
);
InvoiceDeliverySchema.index({ merchantId: 1, invoiceId: 1, createdAt: -1 });
InvoiceDeliverySchema.index(
  { merchantId: 1, activeInvoiceKey: 1 },
  { unique: true, partialFilterExpression: { activeInvoiceKey: { $type: 'string' } }, name: 'merchant_active_invoice_delivery_unique' }
);

const InvoiceDelivery = mongoose.model('InvoiceDelivery', InvoiceDeliverySchema, 'invoice_deliveries');

module.exports = { InvoiceDelivery };
