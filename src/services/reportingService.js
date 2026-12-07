const mongoose = require('mongoose');
const { Invoice } = require('../../models/invoice');
const { Payment } = require('../../models/payment');
const { Customer } = require('../../models/customer');

class ReportingService {
  static merchantId(id) {
    return new mongoose.Types.ObjectId(id);
  }

  static boundedRange(filters = {}) {
    const endDate = filters.endDate ? new Date(filters.endDate) : new Date();
    const startDate = filters.startDate ? new Date(filters.startDate) : new Date(endDate.getTime() - 366 * 24 * 60 * 60 * 1000);
    return { startDate, endDate };
  }

  static buildDateMatch(startDate, endDate, field = 'issued') {
    const range = {};
    if (startDate) range.$gte = new Date(startDate);
    if (endDate) range.$lte = new Date(endDate);
    return Object.keys(range).length ? { [field]: range } : {};
  }

  static paymentDatePipeline(startDate, endDate) {
    const pipeline = [{ $addFields: {
      reportingDate: { $ifNull: ['$paid_on', { $ifNull: ['$processedAt', '$createdAt'] }] },
    } }];
    const dateMatch = this.buildDateMatch(startDate, endDate, 'reportingDate');
    if (Object.keys(dateMatch).length) pipeline.push({ $match: dateMatch });
    return pipeline;
  }

  static paymentAmountExpr() {
    return {
      $cond: [
        { $gt: [{ $ifNull: ['$amount_paid', 0] }, 0] },
        '$amount_paid',
        { $ifNull: ['$amount', 0] },
      ],
    };
  }

  static async invoiceAging(merchantId, { startDate, endDate }) {
    ({ startDate, endDate } = this.boundedRange({ startDate, endDate }));
    return Invoice.aggregate([
      { $match: {
        merchant: this.merchantId(merchantId),
        status: { $in: ['issued'] },
        ...this.buildDateMatch(startDate, endDate),
      } },
      { $lookup: { from: 'payments', localField: '_id', foreignField: 'invoice', as: 'paymentRows' } },
      { $unwind: { path: '$paymentRows', preserveNullAndEmptyArrays: true } },
      { $addFields: {
        outstanding: {
          $cond: [
            { $gt: [{ $subtract: ['$total', { $ifNull: ['$paymentRows.amount_paid', 0] }] }, 0] },
            { $subtract: ['$total', { $ifNull: ['$paymentRows.amount_paid', 0] }] },
            0,
          ],
        },
        daysPastDue: { $floor: { $divide: [{ $subtract: [new Date(), '$due'] }, 86400000] } },
      } },
      { $project: {
        currency: 1,
        outstanding: 1,
        agingBucket: { $switch: { branches: [
          { case: { $gte: ['$daysPastDue', 90] }, then: '90_plus' },
          { case: { $gte: ['$daysPastDue', 61] }, then: '61_90' },
          { case: { $gte: ['$daysPastDue', 31] }, then: '31_60' },
          { case: { $gte: ['$daysPastDue', 1] }, then: '1_30' },
        ], default: 'current' } },
      } },
      { $group: { _id: { currency: '$currency', bucket: '$agingBucket' }, count: { $sum: 1 }, outstanding: { $sum: '$outstanding' } } },
      { $sort: { '_id.currency': 1, '_id.bucket': 1 } },
    ]);
  }

  static async revenueAnalytics(merchantId, { startDate, endDate }) {
    ({ startDate, endDate } = this.boundedRange({ startDate, endDate }));
    return Payment.aggregate([
      { $match: { merchant: this.merchantId(merchantId), status: 'completed' } },
      ...this.paymentDatePipeline(startDate, endDate),
      { $group: {
        _id: '$currency',
        currency: { $first: '$currency' },
        totalRevenue: { $sum: this.paymentAmountExpr() },
        count: { $sum: 1 },
        avgTicketSize: { $avg: this.paymentAmountExpr() },
      } },
      { $sort: { currency: 1 } },
    ]);
  }

  static async paymentAnalytics(merchantId, { startDate, endDate }) {
    ({ startDate, endDate } = this.boundedRange({ startDate, endDate }));
    return Payment.aggregate([
      { $match: { merchant: this.merchantId(merchantId) } },
      ...this.paymentDatePipeline(startDate, endDate),
      { $group: {
        _id: { currency: '$currency', status: '$status' },
        currency: { $first: '$currency' },
        status: { $first: '$status' },
        count: { $sum: 1 },
        amount: { $sum: this.paymentAmountExpr() },
      } },
      { $sort: { currency: 1, status: 1 } },
    ]);
  }

  static async topCustomers(merchantId, { limit = 10, skip = 0, startDate, endDate }) {
    ({ startDate, endDate } = this.boundedRange({ startDate, endDate }));
    return Invoice.aggregate([
      { $match: {
        merchant: this.merchantId(merchantId),
        status: { $nin: ['void', 'archived'] },
        ...this.buildDateMatch(startDate, endDate),
      } },
      { $group: {
        _id: { customer: '$customer', currency: '$currency' },
        currency: { $first: '$currency' },
        total: { $sum: '$total' },
        invoiceCount: { $sum: 1 },
      } },
      { $sort: { currency: 1, total: -1 } },
      { $skip: skip },
      { $limit: limit },
      { $lookup: { from: 'customers', localField: '_id.customer', foreignField: '_id', as: 'customer' } },
      { $unwind: '$customer' },
      { $match: { 'customer.merchant': this.merchantId(merchantId) } },
      { $project: { _id: '$_id.customer', name: '$customer.name', email: '$customer.email', currency: 1, total: 1, invoiceCount: 1 } },
    ]);
  }

  static async monthlyTrends(merchantId, { startDate, endDate }) {
    ({ startDate, endDate } = this.boundedRange({ startDate, endDate }));
    return Payment.aggregate([
      { $match: { merchant: this.merchantId(merchantId), status: 'completed' } },
      ...this.paymentDatePipeline(startDate, endDate),
      { $addFields: { monthParts: { $dateToParts: { date: '$reportingDate', timezone: 'UTC' } } } },
      { $group: {
        _id: { currency: '$currency', year: '$monthParts.year', month: '$monthParts.month' },
        currency: { $first: '$currency' },
        revenue: { $sum: this.paymentAmountExpr() },
        payments: { $sum: 1 },
      } },
      { $sort: { '_id.currency': 1, '_id.year': 1, '_id.month': 1 } },
    ]);
  }

  static async outstandingBalances(merchantId, { startDate, endDate } = {}) {
    ({ startDate, endDate } = this.boundedRange({ startDate, endDate }));
    return Invoice.aggregate([
      { $match: { merchant: this.merchantId(merchantId), status: 'issued', ...this.buildDateMatch(startDate, endDate) } },
      { $lookup: { from: 'payments', localField: '_id', foreignField: 'invoice', as: 'paymentRows' } },
      { $unwind: { path: '$paymentRows', preserveNullAndEmptyArrays: true } },
      { $group: {
        _id: '$currency',
        currency: { $first: '$currency' },
        outstandingTotal: { $sum: { $cond: [
          { $gt: [{ $subtract: ['$total', { $ifNull: ['$paymentRows.amount_paid', 0] }] }, 0] },
          { $subtract: ['$total', { $ifNull: ['$paymentRows.amount_paid', 0] }] },
          0,
        ] } },
        invoices: { $sum: 1 },
      } },
      { $sort: { currency: 1 } },
    ]);
  }
}

module.exports = ReportingService;
