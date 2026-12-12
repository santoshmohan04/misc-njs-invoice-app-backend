const mongoose = require('mongoose');

const retentionSeconds = 60 * 60 * 24 * 30;

async function migrateProcessedAtIndex(db) {
  const collections = await db.listCollections({ name: 'processed_webhook_events' }).toArray();
  if (!collections.length) return 'collection absent; index will be created on startup';

  const collection = db.collection('processed_webhook_events');
  const indexes = await collection.indexes();
  const index = indexes.find((entry) => entry.name === 'processedAt_1');
  if (index && (Object.keys(index.key).length !== 1 || index.key.processedAt !== 1 || index.unique)) {
    throw new Error('processedAt_1 has unexpected options; manual inspection is required');
  }
  if (index && index.expireAfterSeconds === retentionSeconds) return 'TTL index already configured';
  if (index && index.expireAfterSeconds !== undefined) {
    throw new Error('processedAt_1 has a different TTL; manual inspection is required');
  }

  const cutoff = new Date(Date.now() - retentionSeconds * 1000 + 60000);
  if (await collection.countDocuments({ processedAt: { $lte: cutoff } }, { limit: 1 })) {
    throw new Error('Existing events would expire immediately; archive or resolve them before enabling TTL');
  }
  if (!index) return 'index absent; it will be created on startup';

  await db.command({
    collMod: 'processed_webhook_events',
    index: { name: index.name, expireAfterSeconds: retentionSeconds },
  });
  return 'converted existing index to TTL without dropping it';
}

if (require.main === module) {
  if (!process.argv.includes('--apply')) {
    console.error('No changes made. Set MONGODB_URL and pass --apply to modify the selected database.');
    process.exitCode = 1;
  } else {
    require('dotenv').config();
    if (!process.env.MONGODB_URL) {
      console.error('MONGODB_URL is required');
      process.exitCode = 1;
    } else {
      mongoose.connect(process.env.MONGODB_URL)
        .then(async () => console.log(await migrateProcessedAtIndex(mongoose.connection.db)))
        .catch((error) => {
          console.error('Index migration failed:', error.message);
          process.exitCode = 1;
        })
        .finally(() => mongoose.disconnect());
    }
  }
}

module.exports = { migrateProcessedAtIndex };
