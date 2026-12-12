require('dotenv').config();
const { createHash } = require('crypto');
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');
const tokenHash = (token) => createHash('sha256').update(token).digest('hex');

const run = async () => {
  if (!process.env.MONGODB_URL) throw new Error('MONGODB_URL is required');
  await mongoose.connect(process.env.MONGODB_URL);
  const db = mongoose.connection.db;
  const refreshTokens = db.collection('refresh_tokens');
  const users = db.collection('users');
  const legacyTokenCount = await refreshTokens.countDocuments({ token: { $type: 'string' }, tokenHash: { $exists: false } });
  const legacyUserTokenCount = await users.countDocuments({ 'tokens.access': 'refresh' });
  const normalizedEmailDuplicates = await users.aggregate([
    { $match: { email: { $type: 'string' } } },
    { $group: { _id: { $toLower: { $trim: { input: '$email' } } }, count: { $sum: 1 }, userIds: { $push: '$_id' } } },
    { $match: { count: { $gt: 1 } } }, { $limit: 50 },
  ]).toArray();

  console.log(`Mode: ${APPLY ? 'APPLY' : 'DRY RUN'}`);
  console.log(JSON.stringify({ refreshTokenDocumentsToHash: legacyTokenCount, usersWithLegacyRefreshTokens: legacyUserTokenCount, normalizedEmailDuplicates }, null, 2));
  if (!APPLY) {
    console.log('No data changed. Back up the database, then rerun with --apply to hash stored refresh tokens and remove legacy user token entries.');
    return;
  }
  if (normalizedEmailDuplicates.length) throw new Error('Resolve duplicate case-insensitive email addresses before migration');

  await refreshTokens.createIndex(
    { tokenHash: 1 },
    { unique: true, partialFilterExpression: { tokenHash: { $type: 'string' } }, name: 'refresh_token_hash_unique' }
  );
  const tokenIndexes = await refreshTokens.indexes();
  if (tokenIndexes.some((index) => index.name === 'token_1')) await refreshTokens.dropIndex('token_1');

  const cursor = refreshTokens.find({ token: { $type: 'string' }, tokenHash: { $exists: false } }, { projection: { _id: 1, token: 1 } });
  for await (const document of cursor) {
    await refreshTokens.updateOne(
      { _id: document._id, tokenHash: { $exists: false } },
      { $set: { tokenHash: tokenHash(document.token) }, $unset: { token: '' } }
    );
  }
  await users.updateMany(
    { 'tokens.access': 'refresh' },
    { $pull: { tokens: { access: 'refresh' } } }
  );
  const userCursor = users.find({ email: { $type: 'string' } }, { projection: { _id: 1, email: 1 } });
  for await (const user of userCursor) {
    const normalized = user.email.trim().toLowerCase();
    if (normalized !== user.email) await users.updateOne({ _id: user._id }, { $set: { email: normalized } });
  }
  const actionTokenIndexes = await db.collection('auth_action_tokens').indexes().catch(() => []);
  const hasActionTokenHashIndex = actionTokenIndexes.some(
    (index) => index.unique && index.key && index.key.tokenHash === 1
  );
  if (!hasActionTokenHashIndex) {
    await db.collection('auth_action_tokens').createIndex({ tokenHash: 1 }, { unique: true, name: 'auth_action_token_hash_unique' });
  }
  console.log('Refresh-token storage migration completed.');
};

run()
  .catch((error) => {
    console.error('Auth token storage migration failed:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => mongoose.disconnect());
