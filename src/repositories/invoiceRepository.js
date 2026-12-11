/**
 * Invoice Repository
 * Handles all database operations related to invoices
 */

const { Invoice } = require('../../models/invoice');
const { InvoiceCounter } = require('../../models/invoiceCounter');
const { InvoiceDelivery } = require('../../models/invoiceDelivery');
const { Customer } = require('../../models/customer');
const mongoose = require('mongoose');
const BaseRepository = require('./baseRepository');
const { invoiceReferencesAreAccessible } = require('../utils/invoiceSnapshot');

class InvoiceRepository extends BaseRepository {
  constructor() {
    super(Invoice);
  }

  /**
   * Find invoices by merchant
   * @param {string} merchantId - Merchant ID
   * @param {Object} options - Query options
   * @returns {Promise<Array>} Array of invoices
   */
  async findByMerchant(merchantId, options = {}) {
    const query = { merchant: merchantId };
    return await this.find(query, {
      ...options,
      populate: options.populate || ['payment']
    });
  }

  async listForMerchant(merchantId, filters) {
    const { limit, skip, search, status, startDate, endDate, sortBy, sortOrder } = filters;
    const match = { merchant: merchantId };
    if (status && status !== 'draft') match.status = status;
    if (status === 'draft') match.$and = [{ $or: [{ status: 'draft' }, { status: { $exists: false } }] }];
    if (startDate || endDate) {
      const boundedEnd = endDate || new Date();
      const boundedStart = startDate || new Date(boundedEnd.getTime() - 366 * 24 * 60 * 60 * 1000);
      match.issued = {};
      match.issued.$gte = boundedStart;
      match.issued.$lte = boundedEnd;
    }
    const sort = { [sortBy]: sortOrder === 'asc' ? 1 : -1, _id: sortOrder === 'asc' ? 1 : -1 };
    const projection = 'number customer issued due subtotal discount tax total currency currencyPrecision status createdAt updatedAt';
    let documents;
    let total;

    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const customerSearch = {
        $or: [
          { name: { $regex: escaped, $options: 'i' } },
          { company: { $regex: escaped, $options: 'i' } },
          { email: { $regex: escaped, $options: 'i' } },
        ],
      };
      const lookup = {
        $lookup: {
          from: Customer.collection.name,
          let: { invoiceCustomerId: '$customer' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$_id', '$$invoiceCustomerId'] },
                merchant: new mongoose.Types.ObjectId(merchantId),
                ...customerSearch,
              },
            },
            { $project: { _id: 1 } },
          ],
          as: 'matchingCustomer',
        },
      };
      const searchMatch = {
        $match: {
          $or: [
            { number: { $regex: escaped, $options: 'i' } },
            { matchingCustomer: { $ne: [] } },
          ],
        },
      };
      const [aggregated] = await this.model.aggregate([
        { $match: match },
        lookup,
        searchMatch,
        {
          $facet: {
            rows: [
              { $sort: sort },
              { $skip: skip },
              { $limit: limit },
              { $project: { _id: 1 } },
            ],
            total: [{ $count: 'total' }],
          },
        },
      ]);
      total = aggregated?.total?.[0]?.total ?? 0;
      const ids = (aggregated?.rows ?? []).map((row) => row._id);
      documents = ids.length
        ? await this.model.find({ _id: { $in: ids }, merchant: merchantId })
          .select(projection)
          .populate({ path: 'customer', select: 'name company email' })
          .populate({ path: 'payment', select: 'status amount amount_paid amount_due currency' })
          .sort(sort)
        : [];
    } else {
      [documents, total] = await Promise.all([
        this.model.find(match)
          .select(projection)
          .populate({ path: 'customer', select: 'name company email' })
          .populate({ path: 'payment', select: 'status amount amount_paid amount_due currency' })
          .sort(sort).skip(skip).limit(limit),
        this.model.countDocuments(match),
      ]);
    }
    const ids = documents.map((invoice) => invoice._id);
    const deliveryRows = ids.length
      ? await InvoiceDelivery.aggregate([
          { $match: { merchantId: new (require('mongoose').Types.ObjectId)(merchantId), invoiceId: { $in: ids } } },
          { $sort: { createdAt: -1 } },
          { $group: { _id: '$invoiceId', status: { $first: '$status' }, createdAt: { $first: '$createdAt' } } },
        ])
      : [];
    const deliveries = new Map(deliveryRows.map((row) => [String(row._id), { status: row.status, updatedAt: row.createdAt }]));
    return {
      documents,
      total,
      deliveries,
      hasMore: skip + documents.length < total,
    };
  }

  async findDetailForMerchant(invoiceId, merchantId) {
    return this.model.findOne({ _id: invoiceId, merchant: merchantId })
      .populate({ path: 'customer', select: 'name company email phone addresses merchant' })
      .populate({ path: 'items.item', select: 'name description merchant' })
      .populate({ path: 'payment' });
  }

  async transitionStatus(invoiceId, merchantId, fromStatus, toStatus, actorId, reason) {
    const now = new Date();
    const updates = {
      $set: { status: toStatus },
      $push: { statusHistory: { from: fromStatus, to: toStatus, actorId, reason, changedAt: now } },
    };
    if (toStatus === 'archived') updates.$set.archivedAt = now;
    if (toStatus === 'void') updates.$set.voidedAt = now;
    return this.model.findOneAndUpdate(
      { _id: invoiceId, merchant: merchantId, ...(fromStatus === 'draft' ? { status: { $in: ['draft', null] } } : { status: fromStatus }) },
      updates,
      { new: true, runValidators: true }
    );
  }

  async allocateNextNumber(merchantId) {
    // The counter increment is atomic per merchant. The bounded retry handles
    // two requests racing to create the first counter document for an account.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const counter = await InvoiceCounter.findOneAndUpdate(
          { merchant: merchantId },
          { $inc: { sequence: 1 } },
          { upsert: true, new: true, setDefaultsOnInsert: false }
        );

        if (!counter || !Number.isSafeInteger(counter.sequence) || counter.sequence < 1) {
          throw new Error('Invoice number sequence is outside the supported range');
        }

        return `INV-${String(counter.sequence).padStart(6, '0')}`;
      } catch (error) {
        if (error.code !== 11000 || attempt === 4) {
          throw error;
        }
      }
    }

    throw new Error('Unable to allocate invoice number');
  }

  async createForMerchant(invoiceData) {
    return this.model.create(invoiceData);
  }

  async updateForMerchant(invoiceId, merchantId, invoiceData, expectedSnapshot) {
    const { number, merchant, payment, ...editableData } = invoiceData;
    return this.model.findOneAndUpdate(
      { _id: invoiceId, merchant: merchantId, status: { $in: ['draft', null] }, issuedSnapshot: { $exists: false }, snapshot: expectedSnapshot ?? null },
      { $set: editableData },
      { new: true, runValidators: true }
    );
  }

  async findByIdAndMerchant(invoiceId, merchantId) {
    return this.model.findOne({ _id: invoiceId, merchant: merchantId });
  }

  async findByCreateIdempotencyKey(merchantId, key) {
    return this.model.findOne({ merchant: merchantId, createIdempotencyKey: key }).select('+createRequestHash');
  }

  async freezeIssuedSnapshot(invoiceId, merchantId, snapshot, expectedSnapshot) {
    return this.model.findOneAndUpdate(
      { _id: invoiceId, merchant: merchantId, status: { $in: ['draft', null] }, issuedSnapshot: { $exists: false }, snapshot: expectedSnapshot ?? null },
      { $set: { issuedSnapshot: snapshot } },
      { new: true }
    );
  }

  async markIssued(invoiceId, merchantId, actorId) {
    const now = new Date();
    return this.model.findOneAndUpdate(
      { _id: invoiceId, merchant: merchantId, status: { $in: ['draft', null] }, issuedSnapshot: { $exists: true } },
      {
        $set: { status: 'issued' },
        $push: { statusHistory: { from: 'draft', to: 'issued', actorId, reason: 'Accepted for delivery', changedAt: now } },
      },
      { new: true }
    );
  }

  async markPaidFromPayment(invoiceId, merchantId, actorId) {
    const now = new Date();
    return this.model.findOneAndUpdate(
      { _id: invoiceId, merchant: merchantId, status: 'issued' },
      {
        $set: { status: 'paid' },
        $push: { statusHistory: { from: 'issued', to: 'paid', actorId, reason: 'Payment completed', changedAt: now } },
      },
      { new: true }
    );
  }

  async createDelivery(data) {
    return InvoiceDelivery.create(data);
  }

  async findDeliveryByKey(merchantId, key) {
    return InvoiceDelivery.findOne({ merchantId, idempotencyKey: key });
  }

  async findActiveDelivery(invoiceId, merchantId) {
    return InvoiceDelivery.findOne({
      invoiceId,
      merchantId,
      status: { $in: ['queued', 'sending', 'outcome_unknown'] },
    }).sort({ createdAt: -1 });
  }

  async claimDelivery(deliveryId) {
    return InvoiceDelivery.findOneAndUpdate(
      { _id: deliveryId, status: 'queued' },
      { $set: { status: 'sending' }, $inc: { attemptCount: 1 } },
      { new: true }
    );
  }

  async updateDelivery(deliveryId, merchantId, updates) {
    const update = { $set: updates };
    if (['sent', 'failed'].includes(updates.status)) update.$unset = { activeInvoiceKey: 1 };
    return InvoiceDelivery.findOneAndUpdate(
      { _id: deliveryId, merchantId },
      update,
      { new: true, runValidators: true }
    );
  }

  async findDeliveryStatus(invoiceId, merchantId) {
    const invoice = await this.findByIdAndMerchant(invoiceId, merchantId);
    if (!invoice) return null;
    return InvoiceDelivery.find({ invoiceId, merchantId }).sort({ createdAt: -1 }).limit(20);
  }

  /**
   * Find invoice with populated data for PDF generation
   * @param {string} paymentId - Payment ID
   * @returns {Promise<Object>} Invoice with populated customer and items
   */
  async findForPdfGeneration(paymentId, merchantId) {
    const { Payment } = require('../../models/payment');

    const payment = await Payment.findOne({ _id: paymentId, merchant: merchantId }).select('invoice');
    if (!payment || !payment.invoice) {
      return null;
    }

    const invoice = await this.model.findOne({
      _id: payment.invoice,
      merchant: merchantId,
    }).populate([
      { path: 'customer', model: 'Customer' },
      { path: 'items.item', model: 'Item' },
    ]);

    return invoiceReferencesAreAccessible(invoice, merchantId) ? invoice : null;
  }

  /**
   * Get invoice statistics for merchant
   * @param {string} merchantId - Merchant ID
   * @returns {Promise<Object>} Statistics object
   */
  async getStatistics(merchantId) {
    const mongoose = require('mongoose');
    const pipeline = [
      { $match: { merchant: new mongoose.Types.ObjectId(merchantId), status: { $nin: ['void', 'archived'] } } },
      {
        $lookup: {
          from: 'payments',
          localField: '_id',
          foreignField: 'invoice',
          as: 'paymentRecord',
        },
      },
      { $unwind: { path: '$paymentRecord', preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: '$currency',
          currency: { $first: '$currency' },
          totalInvoices: { $sum: 1 },
          totalAmount: { $sum: '$total' },
          paidAmount: {
            $sum: {
              $cond: [
                { $eq: ['$paymentRecord.status', 'completed'] },
                {
                  $ifNull: [
                    {
                      $cond: [
                        { $gt: [{ $ifNull: ['$paymentRecord.amount_paid', 0] }, 0] },
                        '$paymentRecord.amount_paid',
                        '$paymentRecord.amount',
                      ],
                    },
                    '$total',
                  ],
                },
                0
              ]
            }
          },
          pendingAmount: {
            $sum: {
              $cond: [
                { $and: [{ $eq: ['$status', 'issued'] }, { $ne: ['$paymentRecord.status', 'completed'] }] },
                '$total',
                0
              ]
            }
          }
        }
      }
    ];

    const result = await this.model.aggregate(pipeline);
    return result;
  }
}

module.exports = new InvoiceRepository();
