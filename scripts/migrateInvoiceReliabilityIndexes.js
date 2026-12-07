require('dotenv').config();
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');

const duplicateGroups = async (collection, groupFields, match = {}) => collection.aggregate([
  { $match: match },
  { $group: { _id: groupFields, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } },
  { $limit: 20 },
]).toArray();

const run = async () => {
  if (!process.env.MONGODB_URL) throw new Error('MONGODB_URL is required');
  await mongoose.connect(process.env.MONGODB_URL);
  const db = mongoose.connection.db;
  const invoices = db.collection('invoices');
  const idem = db.collection('idempotency_records');
  const deliveries = db.collection('invoice_deliveries');
  const collectionExists = async (name) => db.listCollections({ name }).hasNext();

  const duplicates = {
    invoiceCreateKeys: (await collectionExists('invoices'))
      ? await duplicateGroups(
          invoices,
          { merchant: '$merchant', key: '$createIdempotencyKey' },
          { createIdempotencyKey: { $type: 'string' } }
        )
      : [],
    idempotencyKeys: (await collectionExists('idempotency_records'))
      ? await duplicateGroups(idem, { tenantId: '$tenantId', operation: '$operation', key: '$key' })
      : [],
    deliveryKeys: (await collectionExists('invoice_deliveries'))
      ? await duplicateGroups(deliveries, { merchantId: '$merchantId', key: '$idempotencyKey' })
      : [],
    activeDeliveries: (await collectionExists('invoice_deliveries'))
      ? await duplicateGroups(deliveries, { merchantId: '$merchantId', activeInvoiceKey: '$activeInvoiceKey' }, { activeInvoiceKey: { $type: 'string' } })
      : [],
  };
  const conflicts = Object.values(duplicates).some((groups) => groups.length > 0);
  console.log(`Mode: ${APPLY ? 'APPLY' : 'DRY RUN'}`);
  console.log('Duplicate key groups:', JSON.stringify(duplicates));
  if (conflicts) throw new Error('Resolve duplicate idempotency keys before applying unique indexes');
  if (!APPLY) {
    console.log('No data or indexes changed. Re-run with --apply after reviewing the output and backing up the database.');
    return;
  }

  await invoices.createIndex(
    { merchant: 1, createIdempotencyKey: 1 },
    {
      unique: true,
      partialFilterExpression: { createIdempotencyKey: { $type: 'string' } },
      name: 'merchant_1_createIdempotencyKey_1',
    }
  );
  await invoices.createIndex({ merchant: 1, createdAt: -1, _id: -1 }, { name: 'merchant_createdAt_id_desc' });
  await invoices.createIndex({ merchant: 1, status: 1, issued: -1, _id: -1 }, { name: 'merchant_status_issued_id_desc' });
  await idem.createIndex(
    { tenantId: 1, operation: 1, key: 1 },
    { unique: true, name: 'tenant_operation_key_unique' }
  );
  await idem.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'idempotency_expiry_ttl' });
  await deliveries.createIndex(
    { merchantId: 1, idempotencyKey: 1 },
    { unique: true, name: 'merchant_idempotency_key_unique' }
  );
  await deliveries.createIndex({ merchantId: 1, invoiceId: 1, createdAt: -1 });
  await deliveries.createIndex(
    { merchantId: 1, activeInvoiceKey: 1 },
    {
      unique: true,
      partialFilterExpression: { activeInvoiceKey: { $type: 'string' } },
      name: 'merchant_active_invoice_delivery_unique',
    }
  );
  console.log('Invoice idempotency and delivery indexes are ready.');
};

run()
  .catch((error) => {
    console.error('Invoice reliability index migration failed:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => mongoose.disconnect());
