// Verify canonical and legacy routes share the general rate limit.
process.env.API_RATE_LIMIT_MAX_REQUESTS = '2';
const express = require('express');
const request = require('supertest');
const routes = require('../src/routes');

const app = express();
app.use(express.json());
app.use('/', routes);

test('legacy and canonical customer routes both apply the general API limit', async () => {
  const canonical = await request(app).get('/api/customer/all');
  const legacy = await request(app).get('/customer/all');

  expect(canonical.status).toBe(401);
  expect(legacy.status).toBe(401);
  expect(canonical.headers['ratelimit-policy']).toBeDefined();
  expect(legacy.headers['ratelimit-policy']).toBe(canonical.headers['ratelimit-policy']);
  const limited = await request(app).get('/api/customer/all');
  expect(limited.status).toBe(429);
  expect(limited.body.code).toBe('RATE_LIMITED');
  const limitedLegacy = await request(app).get('/customer/all');
  expect(limitedLegacy.status).toBe(429);
  expect(limitedLegacy.body.code).toBe('RATE_LIMITED');
});
