/**
 * Invoice Repository
 * Handles all database operations related to invoices
 */

const { Invoice } = require('../../models/invoice');
const { InvoiceCounter } = require('../../models/invoiceCounter');
const { InvoiceDelivery } = require('../../models/invoiceDelivery');
const BaseRepository = require('./baseRepository');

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

  async updateForMerchant(invoiceId, merchantId, invoiceData) {
    const { number, merchant, payment, ...editableData } = invoiceData;
    return this.model.findOneAndUpdate(
      { _id: invoiceId, merchant: merchantId },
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

  async freezeIssuedSnapshot(invoiceId, merchantId, snapshot) {
    return this.model.findOneAndUpdate(
      { _id: invoiceId, merchant: merchantId, status: 'draft', issuedSnapshot: { $exists: false } },
      { $set: { issuedSnapshot: snapshot } },
      { new: true }
    );
  }

  async markIssued(invoiceId, merchantId) {
    return this.model.findOneAndUpdate(
      { _id: invoiceId, merchant: merchantId, status: 'draft', issuedSnapshot: { $exists: true } },
      { $set: { status: 'issued' } },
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

    if (!invoice || !invoice.customer || String(invoice.customer.merchant) !== String(merchantId)) {
      return null;
    }

    const itemsAreOwned = invoice.items.every((line) => (
      line.item && String(line.item.merchant) === String(merchantId)
    ));
    return itemsAreOwned ? invoice : null;
  }

  /**
   * Get invoice statistics for merchant
   * @param {string} merchantId - Merchant ID
   * @returns {Promise<Object>} Statistics object
   */
  async getStatistics(merchantId) {
    const mongoose = require('mongoose');
    const pipeline = [
      { $match: { merchant: new mongoose.Types.ObjectId(merchantId) } },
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
          _id: null,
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
                { $ne: ['$paymentRecord.status', 'completed'] },
                '$total',
                0
              ]
            }
          }
        }
      }
    ];

    const result = await this.model.aggregate(pipeline);
    return result[0] || {
      totalInvoices: 0,
      totalAmount: 0,
      paidAmount: 0,
      pendingAmount: 0
    };
  }
}

module.exports = new InvoiceRepository();
