/**
 * Item Repository
 * Handles all database operations related to items
 */

const { Item } = require('../../models/item');
const BaseRepository = require('./baseRepository');

class ItemRepository extends BaseRepository {
  constructor() {
    super(Item);
  }

  /**
   * Find items by merchant
   * @param {string} merchantId - Merchant ID
   * @param {Object} options - Query options
   * @returns {Promise<Array>} Array of items
   */
  async findByMerchant(merchantId, options = {}) {
    const query = { merchant: merchantId };
    return await this.find(query, options);
  }

  async listForMerchant(merchantId, filters) {
    const { limit, skip, search, sortBy, sortOrder } = filters;
    const query = { merchant: merchantId };
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { description: { $regex: escaped, $options: 'i' } },
      ];
    }

    const sortField = sortBy === 'createdAt' ? '_id' : sortBy;
    const direction = sortOrder === 'desc' ? -1 : 1;
    const sort = { [sortField]: direction, _id: direction };
    const [documents, total] = await Promise.all([
      this.model.find(query)
        .select('_id name price taxRateBps description')
        .sort(sort).skip(skip).limit(limit),
      this.model.countDocuments(query),
    ]);

    return { documents, total };
  }

  /**
   * Find item by name and merchant
   * @param {string} name - Item name
   * @param {string} merchantId - Merchant ID
   * @returns {Promise<Object>} Item document
   */
  async findByNameAndMerchant(name, merchantId) {
    return await this.findOne({
      name,
      merchant: merchantId
    });
  }

  /**
   * Get items by category
   * @param {string} category - Item category
   * @param {string} merchantId - Merchant ID
   * @param {Object} options - Query options
   * @returns {Promise<Array>} Array of items in category
   */
  async findByCategory(category, merchantId, options = {}) {
    const query = { category, merchant: merchantId };
    return await this.find(query, options);
  }
}

module.exports = new ItemRepository();