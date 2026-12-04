const mongoose = require('mongoose');
const { Schema } = mongoose;

const InvoiceCounterSchema = new Schema({
  merchant: {
    type: Schema.Types.ObjectId,
    required: true,
    ref: 'User',
  },
  sequence: {
    type: Number,
    required: true,
    min: 0,
    default: 0,
  },
}, {
  timestamps: true,
});

InvoiceCounterSchema.index({ merchant: 1 }, { unique: true, name: 'merchant_1_unique' });

const InvoiceCounter = mongoose.model('InvoiceCounter', InvoiceCounterSchema, 'invoice_counters');

module.exports = { InvoiceCounter };
