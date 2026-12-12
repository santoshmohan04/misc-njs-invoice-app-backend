const mongoose = require('mongoose');

async function migratePaymentInvoiceIndex(db) {
  if (!(await db.listCollections({ name: 'payments' }).hasNext())) {
    return 'payments collection absent; indexes will be created on startup';
  }
  const collection = db.collection('payments');
  const indexes = await collection.indexes();
  const invoiceIndex = indexes.find((index) => index.name === 'invoice_1');
  if (indexes.some((index) => index.unique && index.name !== 'invoice_1'
      && Object.keys(index.key).length === 1 && index.key.invoice === 1)) {
    throw new Error('Unexpected unique invoice index name; manual inspection is required');
  }
  if (invoiceIndex && (Object.keys(invoiceIndex.key).length !== 1 || invoiceIndex.key.invoice !== 1
      || invoiceIndex.sparse || invoiceIndex.partialFilterExpression)) {
    throw new Error('Unexpected invoice_1 index; manual inspection is required');
  }
  await collection.createIndex(
    { merchant: 1, idempotencyKey: 1 },
    { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
  );
  await collection.createIndex(
    { stripePaymentIntentId: 1 },
    { name: 'unique_stripe_payment_intent', unique: true, partialFilterExpression: { stripePaymentIntentId: { $type: 'string' } } }
  );
  if (invoiceIndex?.unique) await collection.dropIndex('invoice_1');
  await collection.createIndex({ invoice: 1 }, { name: 'invoice_1' });
  return 'payment invoice index is non-unique; existing payment records were not modified';
}

if (require.main === module) {
  if (!process.argv.includes('--apply') || !process.argv.includes('--confirm-maintenance') || !process.env.MONGODB_URL) {
    console.error('No changes made. Set MONGODB_URL and pass --apply --confirm-maintenance after stopping application writers.');
    process.exitCode = 1;
  } else {
    mongoose.connect(process.env.MONGODB_URL)
      .then(async () => console.log(await migratePaymentInvoiceIndex(mongoose.connection.db)))
      .catch((error) => { console.error('Payment index migration failed:', error.message); process.exitCode = 1; })
      .finally(() => mongoose.disconnect());
  }
}

module.exports = { migratePaymentInvoiceIndex };
