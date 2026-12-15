/**
 * Payment Repository
 * Handles all database operations related to payments
 */

const { Payment } = require('../../models/payment');
const BaseRepository = require('./baseRepository');
const { assertReconciledPayments, completedPaymentAmount } = require('../utils/paymentAccounting');

class PaymentRepository extends BaseRepository {
  constructor() {
    super(Payment);
  }

  /**
   * Find payments by merchant
   * @param {string} merchantId - Merchant ID
   * @param {Object} options - Query options
   * @returns {Promise<Array>} Array of payments
   */
  async findByMerchant(merchantId, options = {}) {
    const query = { merchant: merchantId };
    return await this.find(query, {
      ...options,
      populate: options.populate || ['invoice']
    });
  }

  async findPage(query, options = {}) {
    const sortFields = ['createdAt', 'updatedAt', 'amount', 'paid_on', 'status'];
    const sortBy = sortFields.includes(options.sortBy) ? options.sortBy : 'createdAt';
    const direction = options.sortOrder === 'asc' ? 1 : -1;
    const sort = { [sortBy]: direction, _id: direction };
    const limit = Number.isInteger(options.limit) && options.limit > 0
      ? Math.min(options.limit, 200)
      : 50;
    const skip = Number.isInteger(options.skip) && options.skip >= 0
      ? Math.min(options.skip, 10000)
      : 0;
    const [payments, totalItems] = await Promise.all([
      this.model.find(query).populate('invoice').sort(sort).skip(skip).limit(limit),
      this.model.countDocuments(query),
    ]);

    return { payments, totalItems };
  }

  async findPageByMerchant(merchantId, options = {}) {
    const query = { merchant: merchantId };
    if (options.status) query.status = options.status;
    return this.findPage(query, options);
  }

  /**
   * Find payment by invoice
   * @param {string} invoiceId - Invoice ID
   * @returns {Promise<Object>} Payment document
   */
  async findByInvoice(invoiceId) {
    return await this.findOne({ invoice: invoiceId });
  }

  /**
   * Get payment statistics for merchant
   * @param {string} merchantId - Merchant ID
   * @returns {Promise<Object>} Statistics object
   */
  async getStatistics(merchantId) {
    await assertReconciledPayments(merchantId);
    const pipeline = [
      { $match: { merchant: new (require('mongoose').Types.ObjectId)(merchantId) } },
      { $addFields: { currency: { $toUpper: '$currency' } } },
      {
        $group: {
          _id: '$currency',
          currency: { $first: '$currency' },
          totalPayments: { $sum: 1 },
          totalAmount: { $sum: completedPaymentAmount('$') },
          successfulPayments: {
            $sum: {
              $cond: [
                { $eq: ['$status', 'completed'] },
                1,
                0
              ]
            }
          },
          failedPayments: {
            $sum: {
              $cond: [
                { $eq: ['$status', 'failed'] },
                1,
                0
              ]
            }
          },
          refundedPayments: {
            $sum: {
              $cond: [
                { $eq: ['$status', 'refunded'] },
                1,
                0
              ]
            }
          }
        }
      }
    ];

    pipeline.push({ $addFields: { totalAmount: { $toString: '$totalAmount' } } });
    const result = await this.model.aggregate(pipeline);
    return {
      totalPayments: result.reduce((sum, row) => sum + row.totalPayments, 0),
      successfulPayments: result.reduce((sum, row) => sum + row.successfulPayments, 0),
      failedPayments: result.reduce((sum, row) => sum + row.failedPayments, 0),
      refundedPayments: result.reduce((sum, row) => sum + row.refundedPayments, 0),
      totalAmount: result.length === 1 ? result[0].totalAmount : null,
      byCurrency: result,
    };
  }

  async analyticsByDateRange(merchantId, startDate, endDate) {
    const match = {
      merchant: new (require('mongoose').Types.ObjectId)(merchantId),
    };

    if (startDate || endDate) {
      match.createdAt = {};
      if (startDate) {
        match.createdAt.$gte = startDate;
      }
      if (endDate) {
        match.createdAt.$lte = endDate;
      }
    }

    return this.model.aggregate([
      { $match: match },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
          amount: { $sum: { $ifNull: ['$amount', '$amount_paid'] } },
        },
      },
    ]);
  }

  /**
   * Find payments by status
   * @param {string} status - Payment status
   * @param {string} merchantId - Merchant ID
   * @param {Object} options - Query options
   * @returns {Promise<Array>} Array of payments
   */
  async findByStatus(status, merchantId, options = {}) {
    const query = { status, merchant: merchantId };
    return await this.find(query, options);
  }

  async findPageByStatus(status, merchantId, options = {}) {
    return this.findPage({ status, merchant: merchantId }, options);
  }

  async findPageByInvoice(invoiceId, merchantId, options = {}) {
    const query = { invoice: invoiceId, merchant: merchantId };
    if (options.status) query.status = options.status;
    return this.findPage(query, options);
  }

  /**
   * Find payments within date range
   * @param {Date} startDate - Start date
   * @param {Date} endDate - End date
   * @param {string} merchantId - Merchant ID
   * @param {Object} options - Query options
   * @returns {Promise<Array>} Array of payments
   */
  async findByDateRange(startDate, endDate, merchantId, options = {}) {
    const query = {
      merchant: merchantId,
      createdAt: {
        $gte: startDate,
        $lte: endDate
      }
    };
    return await this.find(query, options);
  }
}

module.exports = new PaymentRepository();
