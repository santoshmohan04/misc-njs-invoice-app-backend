const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { migrateProcessedAtIndex } = require('../scripts/migrateWebhookProcessedAtIndex');

const integration = process.env.QA_INTERNAL === '1' ? describe : describe.skip;

integration('index regression on disposable MongoDB', () => {
  let mongo;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
    mongoose.set('autoIndex', false);
    await mongoose.connect(mongo.getUri('qa_indexes'));
  }, 120000);

  afterAll(async () => {
    if (mongoose.connection.readyState) await mongoose.disconnect();
    if (mongo) await mongo.stop();
  });

  test('fresh schemas build indexes and enforce unique email', async () => {
    const { User } = require('../models/user');
    const { ProcessedWebhookEvent } = require('../models/processedWebhookEvent');
    await User.createIndexes();
    await ProcessedWebhookEvent.createIndexes();
    const indexes = await User.collection.indexes();
    expect(indexes.find((index) => index.name === 'email_1').unique).toBe(true);
    const ttl = (await ProcessedWebhookEvent.collection.indexes()).find((index) => index.name === 'processedAt_1');
    expect(ttl.expireAfterSeconds).toBe(2592000);
    const doc = { name: 'Test Owner', email: 'unique@example.com', password: 'SyntheticPass123', phone: '12345678', address: 'Test address', base_currency: 'USD' };
    await User.create(doc);
    await expect(User.create(doc)).rejects.toMatchObject({ code: 11000 });
    await User.createIndexes();
  });

  test('an existing non-unique email index requires manual migration', async () => {
    const { User } = require('../models/user');
    const legacyDb = mongoose.connection.useDb('qa_legacy_indexes', { useCache: true });
    const LegacyUser = legacyDb.model('LegacyUser', User.schema, 'users');
    await LegacyUser.collection.createIndex({ email: 1 });
    await LegacyUser.collection.insertMany([{ email: 'duplicate@example.com' }, { email: 'duplicate@example.com' }]);

    await expect(LegacyUser.createIndexes()).rejects.toMatchObject({ code: 86 });
    expect(await LegacyUser.collection.countDocuments({ email: 'duplicate@example.com' })).toBe(2);
    const emailIndex = (await LegacyUser.collection.indexes()).find((index) => index.name === 'email_1');
    expect(emailIndex.unique).not.toBe(true);
  });

  test('converts an existing non-TTL index without dropping it or unique indexes', async () => {
    const db = mongoose.connection.db;
    const collection = db.collection('processed_webhook_events');
    await collection.dropIndex('processedAt_1');
    await collection.createIndex({ processedAt: 1 });
    await collection.insertOne({ eventId: 'qa-existing-event', type: 'test', processedAt: new Date(0) });
    await expect(migrateProcessedAtIndex(db)).rejects.toThrow('Existing events would expire immediately');
    await collection.updateOne({ eventId: 'qa-existing-event' }, { $set: { processedAt: new Date() } });
    const result = await migrateProcessedAtIndex(db);
    expect(result).toMatch(/converted/);
    const indexes = await collection.indexes();
    expect(indexes.find((index) => index.name === 'processedAt_1').expireAfterSeconds).toBe(2592000);
    expect(indexes.find((index) => index.name === 'eventId_1').unique).toBe(true);
    expect(await migrateProcessedAtIndex(db)).toMatch(/already/);
  });
});
