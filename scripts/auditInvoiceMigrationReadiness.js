require('dotenv').config();
const mongoose = require('mongoose');

const run = async () => {
  if (!process.env.MONGODB_URL) throw new Error('MONGODB_URL is required');
  await mongoose.connect(process.env.MONGODB_URL);
  const db = mongoose.connection.db;
  const invoices = db.collection('invoices');
  const duplicateNumbers = await invoices.aggregate([
    { $group: { _id: { merchant: '$merchant', number: '$number' }, count: { $sum: 1 }, invoiceIds: { $push: '$_id' } } },
    { $match: { count: { $gt: 1 } } }, { $limit: 100 },
  ]).toArray();
  const totals = await invoices.aggregate([
    { $group: { _id: { $type: '$total' }, count: { $sum: 1 } } },
  ]).toArray();
  const invalidTotals = await invoices.aggregate([
    { $project: { convertedTotal: { $convert: { input: '$total', to: 'decimal', onError: null, onNull: null } } } },
    { $match: { $expr: { $or: [{ $eq: ['$convertedTotal', null] }, { $lt: ['$convertedTotal', 0] }] } } },
    { $count: 'count' },
  ]).toArray();
  const missingOwnership = await invoices.countDocuments({ $or: [
    { merchant: { $exists: false } }, { customer: { $exists: false } }, { items: { $exists: false } },
  ] });
  const withoutSnapshots = await invoices.countDocuments({ issuedSnapshot: { $exists: false }, snapshot: { $exists: false } });
  const statuslessInvoices = await invoices.countDocuments({ status: { $exists: false } });
  const customerOwnershipMismatches = await invoices.aggregate([
    { $lookup: { from: 'customers', localField: 'customer', foreignField: '_id', as: 'customerRecord' } },
    { $unwind: { path: '$customerRecord', preserveNullAndEmptyArrays: true } },
    { $match: { $expr: { $or: [ { $eq: [{ $ifNull: ['$customerRecord._id', null] }, null] }, { $ne: ['$merchant', '$customerRecord.merchant'] } ] } } },
    { $count: 'count' },
  ]).toArray();
  const itemOwnershipMismatches = await invoices.aggregate([
    { $unwind: { path: '$items', preserveNullAndEmptyArrays: true } },
    { $lookup: { from: 'items', localField: 'items.item', foreignField: '_id', as: 'itemRecord' } },
    { $unwind: { path: '$itemRecord', preserveNullAndEmptyArrays: true } },
    { $match: { $expr: { $or: [ { $eq: [{ $ifNull: ['$itemRecord._id', null] }, null] }, { $ne: ['$merchant', '$itemRecord.merchant'] } ] } } },
    { $group: { _id: '$_id' } }, { $count: 'count' },
  ]).toArray();
  console.log(JSON.stringify({
    duplicateMerchantNumbers: duplicateNumbers,
    totalBsonTypes: totals,
    invalidOrMissingTotals: invalidTotals[0]?.count || 0,
    missingOwnershipFields: missingOwnership,
    customerOwnershipMismatches: customerOwnershipMismatches[0]?.count || 0,
    itemOwnershipMismatches: itemOwnershipMismatches[0]?.count || 0,
    invoicesWithoutSnapshots: withoutSnapshots,
    invoicesWithoutStatus: statuslessInvoices,
  }, null, 2));
  console.log('Read-only inventory complete; resolve anomalies and back up before applying migrations.');
};

run()
  .catch((error) => { console.error('Invoice readiness audit failed:', error.message); process.exitCode = 1; })
  .finally(async () => mongoose.disconnect());
