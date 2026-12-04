require('dotenv').config();
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');
const FINALIZE_LEGACY_INDEXES = process.argv.includes('--finalize-legacy-indexes');
const INVOICE_INDEX = 'merchant_1_number_1';
const COUNTER_INDEX = 'merchant_1_unique';

const run = async () => {
  if (!process.env.MONGODB_URL) {
    throw new Error('MONGODB_URL is required');
  }

  await mongoose.connect(process.env.MONGODB_URL);
  const db = mongoose.connection.db;
  const invoicesExists = await db.listCollections({ name: 'invoices' }).hasNext();
  const invoices = db.collection('invoices');

  if (!invoicesExists && !APPLY) {
    console.log('No invoices collection exists. Apply mode will create its tenant-scoped index.');
  }

  const duplicateTenants = invoicesExists
    ? await invoices.aggregate([
        { $group: { _id: { merchant: '$merchant', number: '$number' }, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $limit: 20 },
      ]).toArray()
    : [];

  const invoicesWithoutMerchant = invoicesExists
    ? await invoices.countDocuments({
        $or: [{ merchant: { $exists: false } }, { merchant: null }],
      })
    : 0;

  if (duplicateTenants.length || invoicesWithoutMerchant > 0) {
    if (duplicateTenants.length) {
      console.error('Migration stopped: duplicate invoice numbers exist within a merchant. Resolve these rows before applying indexes.');
    }
    if (invoicesWithoutMerchant > 0) {
      console.error(`Migration stopped: ${invoicesWithoutMerchant} invoice records have no merchant. Resolve ownership before applying indexes.`);
    }
    console.error(JSON.stringify(duplicateTenants, null, 2));
    process.exitCode = 1;
    return;
  }

  const legacySequences = invoicesExists
    ? await invoices.aggregate([
        { $match: { number: /^INV-\d+$/ } },
        {
          $project: {
            merchant: 1,
            sequence: {
              $convert: {
                input: {
                  $substrBytes: [
                    '$number',
                    4,
                    { $subtract: [{ $strLenBytes: '$number' }, 4] },
                  ],
                },
                to: 'long',
                onError: 0,
                onNull: 0,
              },
            },
          },
        },
        { $group: { _id: '$merchant', sequence: { $max: '$sequence' } } },
      ]).toArray()
    : [];

  const indexes = invoicesExists ? await invoices.indexes() : [];
  console.log(`Mode: ${FINALIZE_LEGACY_INDEXES ? 'FINALIZE LEGACY INDEXES' : (APPLY ? 'APPLY ADDITIVE INDEXES' : 'DRY RUN')}`);
  console.log(`Scoped duplicate groups: ${duplicateTenants.length}`);
  console.log(`Invoice indexes present: ${indexes.map((index) => index.name).join(', ') || '(none)'}`);
  console.log(`Existing INV-numeric counters to seed: ${legacySequences.length}`);

  if (!APPLY && !FINALIZE_LEGACY_INDEXES) {
    console.log('No data or indexes changed. Re-run with --apply after reviewing the output and backing up the database.');
    return;
  }

  if (!invoicesExists && APPLY) {
    await db.createCollection('invoices');
  }

  if (APPLY) {
    await invoices.createIndex({ merchant: 1, number: 1 }, { unique: true, name: INVOICE_INDEX });
    const counters = db.collection('invoice_counters');
    await counters.createIndex({ merchant: 1 }, { unique: true, name: COUNTER_INDEX });

    for (const entry of legacySequences) {
      if (entry._id) {
        await counters.updateOne(
          { merchant: entry._id },
          { $max: { sequence: Number(entry.sequence) || 0 } },
          { upsert: true }
        );
      }
    }
    console.log('Additive invoice number indexes and counters are ready. Legacy indexes are retained.');
    console.log('After the new application version is live, rerun with -- --finalize-legacy-indexes.');
    return;
  }

  const currentIndexes = await invoices.indexes();
  if (!currentIndexes.some((index) => index.name === INVOICE_INDEX)) {
    throw new Error('The tenant-scoped unique index must exist before legacy indexes can be dropped');
  }
  for (const oldName of ['number_1', 'number_1_customer_1']) {
    if (indexes.some((index) => index.name === oldName)) {
      await invoices.dropIndex(oldName);
      console.log(`Dropped legacy index ${oldName}`);
    }
  }

  console.log('Legacy invoice number indexes were removed after explicit finalization.');
};

run()
  .catch((error) => {
    console.error('Invoice number index migration failed:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
