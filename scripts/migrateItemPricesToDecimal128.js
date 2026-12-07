require('dotenv').config();
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');

const run = async () => {
  if (!process.env.MONGODB_URL) throw new Error('MONGODB_URL is required');
  await mongoose.connect(process.env.MONGODB_URL);
  const items = mongoose.connection.db.collection('items');
  const numericTypes = ['double', 'int', 'long', 'string', 'decimal'];
  const conversion = { $convert: { input: '$price', to: 'decimal', onError: null, onNull: null } };
  const invalid = await items.aggregate([
    { $match: { price: { $exists: true } } },
    { $project: { _id: 1, merchant: 1, price: 1, bsonType: { $type: '$price' }, converted: conversion } },
    { $match: { $or: [{ converted: null }, { bsonType: { $nin: numericTypes } }] } },
    { $limit: 50 },
  ]).toArray();
  const counts = await items.aggregate([
    { $group: { _id: { $type: '$price' }, count: { $sum: 1 } } },
  ]).toArray();

  console.log(`Mode: ${APPLY ? 'APPLY' : 'DRY RUN'}`);
  console.log('Price BSON type counts:', JSON.stringify(counts));
  console.log('Invalid/unconvertible samples:', JSON.stringify(invalid));
  if (invalid.length) throw new Error('Resolve invalid item prices before conversion');
  if (!APPLY) {
    console.log('No data changed. Back up the database, then rerun with --apply to convert item prices to Decimal128.');
    return;
  }

  const result = await items.updateMany(
    { price: { $exists: true, $not: { $type: 'decimal' } } },
    [{ $set: { price: conversion } }]
  );
  console.log(`Converted ${result.modifiedCount} item prices to Decimal128.`);
};

run()
  .catch((error) => {
    console.error('Item price migration failed:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => mongoose.disconnect());
