const mongoose = require("mongoose");
const Schema = mongoose.Schema
const _ = require("lodash")
const { Payment } = require("./payment");

const InvoiceSchema = new Schema({
    number: {
        type: String,
        trim: true,
        required: true,
        minlength: 8
    },
    merchant: {
        type: Schema.ObjectId,
        required: true,
        ref: 'User'
    },
    customer: {
        type: Schema.ObjectId,
        required: true,
        ref: 'Customer'
    },
    issued: {
        type: Date,
        required: true,
        default: Date.now
    },
    due: {
        type: Date,
        required: true,
        default: Date.now
    },
    items: [{
        clientLineKey: { type: String, maxlength: 128 },
        item: {
            type: Schema.ObjectId,
            required: true,
            ref: 'Item'
        },
        quantity: {
            type: Number,
            min: 0,
            required: true,
            validate: {
                validator: Number.isInteger,
                message: '{VALUE} is not an integer value'
            }
        },
        unitPrice: {
            type: Schema.Types.Decimal128,
            required: true,
            min: 0,
        },
        subtotal: {
            type: Schema.Types.Decimal128,
            required: true,
        },
        discount: { type: Schema.Types.Decimal128, required: true, default: '0' },
        taxableAmount: { type: Schema.Types.Decimal128, required: true, default: '0' },
        taxRateBps: { type: Number, required: true, min: 0, max: 10000, default: 0 },
        taxAmount: { type: Schema.Types.Decimal128, required: true, default: '0' },
        descriptionSnapshot: { type: String, trim: true, maxlength: 500, default: '' },
    }],
    subtotal: {
        type: Schema.Types.Decimal128,
        required: true,
    },
    discount: {
        type: Schema.Types.Decimal128,
        required: true,
    },
    tax: { type: Schema.Types.Decimal128, required: true, default: '0' },
    total: {
        type: Schema.Types.Decimal128,
        required: true,
    },
    amount_paid: { type: Schema.Types.Decimal128, default: '0' },
    amount_due: { type: Schema.Types.Decimal128 },
    currency: { type: String, required: true, uppercase: true, minlength: 3, maxlength: 3, default: 'USD' },
    currencyPrecision: { type: Number, required: true, min: 0, max: 4, default: 2 },
    status: {
        type: String,
        enum: ['draft', 'issued', 'paid', 'void', 'archived'],
        required: true,
        default: 'draft',
        index: true,
    },
    snapshot: { type: Schema.Types.Mixed, default: undefined },
    issuedSnapshot: { type: Schema.Types.Mixed, default: undefined },
    statusHistory: [{
        from: { type: String, required: true },
        to: { type: String, required: true },
        actorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        reason: { type: String, trim: true, maxlength: 500, default: '' },
        changedAt: { type: Date, required: true, default: Date.now },
    }],
    archivedAt: { type: Date, default: null },
    archivedReversalOutstanding: { type: Boolean, default: false },
    voidedAt: { type: Date, default: null },
    createIdempotencyKey: { type: String, select: false },
    createRequestHash: { type: String, select: false },
})

InvoiceSchema.pre('validate', function (next) {
    if (this.isNew && this.amount_due == null && this.total != null) this.amount_due = this.total;
    next();
});

InvoiceSchema.index({ merchant: 1, number: 1 }, { unique: true, name: 'merchant_1_number_1' });
InvoiceSchema.index({ merchant: 1, createdAt: -1, _id: -1 }, { name: 'merchant_createdAt_id_desc' });
InvoiceSchema.index({ merchant: 1, status: 1, issued: -1, _id: -1 }, { name: 'merchant_status_issued_id_desc' });
InvoiceSchema.index(
    { merchant: 1, createIdempotencyKey: 1 },
    { unique: true, partialFilterExpression: { createIdempotencyKey: { $type: 'string' } }, name: 'merchant_1_createIdempotencyKey_1' }
);

InvoiceSchema.virtual('payment', {
    ref: Payment,
    localField: '_id',
    foreignField: 'invoice',
    justOne: true,
});

InvoiceSchema.virtual('payments', {
    ref: Payment,
    localField: '_id',
    foreignField: 'invoice',
    justOne: false,
});

InvoiceSchema.methods.toJSON = function () {
    const invoiceObject = this.toObject({ virtuals: true });
    const decimalToString = (value) => (value == null ? null : value.toString());
    for (const field of ['subtotal', 'discount', 'tax', 'total', 'amount_paid', 'amount_due']) {
        invoiceObject[field] = decimalToString(invoiceObject[field]);
    }
    invoiceObject.items = (invoiceObject.items || []).map((line) => ({
        ...line,
        unitPrice: decimalToString(line.unitPrice),
        subtotal: decimalToString(line.subtotal),
        discount: decimalToString(line.discount),
        taxableAmount: decimalToString(line.taxableAmount),
        taxAmount: decimalToString(line.taxAmount),
    }));
    return _.pick(invoiceObject, [
        '_id', 'number', 'customer', 'issued', 'due', 'items', 'subtotal', 'discount', 'tax', 'total',
        'currency', 'currencyPrecision', 'status', 'amount_paid', 'amount_due', 'snapshot', 'issuedSnapshot', 'payment', 'payments', 'createdAt', 'updatedAt',
        'statusHistory', 'archivedAt', 'archivedReversalOutstanding', 'voidedAt',
    ]);
}

const Invoice = mongoose.model('Invoice', InvoiceSchema, 'invoices')

module.exports = {Invoice};
