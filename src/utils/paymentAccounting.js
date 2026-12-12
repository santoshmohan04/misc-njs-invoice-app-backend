const mongoose = require('mongoose');
const { Payment } = require('../../models/payment');
const { Invoice } = require('../../models/invoice');

async function assertReconciledPayments(merchantId) {
  const merchant = new mongoose.Types.ObjectId(merchantId);
  const ambiguous = await Payment.collection.findOne({
    merchant,
    $or: [
      { status: { $nin: ['pending', 'completed', 'failed', 'cancelled'] } },
      {
        status: 'completed',
        $or: [
          { amount_paid: { $not: { $type: 'decimal' } } },
          { amount_paid: { $lte: mongoose.Types.Decimal128.fromString('0') } },
        ],
      },
    ],
  }, { projection: { _id: 1 } });
  if (ambiguous) {
    const error = new Error(`Payment ${ambiguous._id} requires manual accounting reconciliation`);
    error.statusCode = 409;
    error.code = 'ACCOUNTING_RECONCILIATION_REQUIRED';
    throw error;
  }
  const mismatched = await Payment.collection.aggregate([
    { $match: { merchant, status: 'completed' } },
    { $lookup: { from: 'invoices', localField: 'invoice', foreignField: '_id', as: 'invoiceRows' } },
    { $match: { $expr: { $or: [
      { $ne: [{ $size: '$invoiceRows' }, 1] },
      { $ne: [{ $arrayElemAt: ['$invoiceRows.merchant', 0] }, '$merchant'] },
      { $ne: [
        { $toUpper: { $ifNull: [{ $arrayElemAt: ['$invoiceRows.currency', 0] }, ''] } },
        { $toUpper: { $ifNull: ['$currency', ''] } },
      ] },
    ] } } },
    { $project: { _id: 1 } },
    { $limit: 1 },
  ]).next();
  if (mismatched) {
    const error = new Error(`Payment ${mismatched._id} requires manual accounting reconciliation`);
    error.statusCode = 409;
    error.code = 'ACCOUNTING_RECONCILIATION_REQUIRED';
    throw error;
  }
  const inconsistentInvoice = await Invoice.collection.aggregate([
    { $match: { merchant, status: { $in: ['issued', 'paid', 'archived'] } } },
    { $lookup: { from: 'payments', localField: '_id', foreignField: 'invoice', as: 'paymentRows' } },
    { $addFields: { collected: invoicePaymentTotal() } },
    { $match: { $expr: { $or: [
      { $ne: [{ $type: '$total' }, 'decimal'] },
      { $ne: [{ $type: '$amount_paid' }, 'decimal'] },
      { $ne: [{ $type: '$amount_due' }, 'decimal'] },
      { $ne: ['$amount_paid', '$collected'] },
      { $ne: ['$amount_due', { $subtract: [
        { $convert: { input: '$total', to: 'decimal', onError: null, onNull: null } },
        '$collected',
      ] }] },
      { $and: [{ $eq: ['$status', 'paid'] }, { $ne: ['$amount_due', mongoose.Types.Decimal128.fromString('0')] }] },
    ] } } },
    { $project: { _id: 1 } },
    { $limit: 1 },
  ]).next();
  if (inconsistentInvoice) {
    const error = new Error(`Invoice ${inconsistentInvoice._id} requires manual accounting reconciliation`);
    error.statusCode = 409;
    error.code = 'ACCOUNTING_RECONCILIATION_REQUIRED';
    throw error;
  }
}

const completedPaymentAmount = (row) => {
  const field = (name) => row === '$' ? `$${name}` : `${row}.${name}`;
  return ({
  $cond: [
    { $eq: [field('status'), 'completed'] },
    { $toDecimal: field('amount_paid') },
    { $toDecimal: '0' },
  ],
  });
};

const invoicePaymentTotal = () => ({
  $sum: { $map: {
    input: { $filter: { input: '$paymentRows', as: 'row', cond: { $eq: ['$$row.merchant', '$merchant'] } } },
    as: 'payment',
    in: completedPaymentAmount('$$payment'),
  } },
});

const outstanding = () => ({ $max: [{ $subtract: ['$total', '$collected'] }, { $toDecimal: '0' }] });

module.exports = { assertReconciledPayments, completedPaymentAmount, invoicePaymentTotal, outstanding };
