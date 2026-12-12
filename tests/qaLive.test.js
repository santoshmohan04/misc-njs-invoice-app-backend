// Opt-in, non-mutating smoke checks against an already-running local server.
const request = require('supertest');

const enabled = process.env.QA_LIVE === '1';
const live = enabled ? describe : describe.skip;
const baseUrl = process.env.QA_BASE_URL || 'http://localhost:3333';
const id = '000000000000000000000001';

const protectedRoutes = [
  ['patch', '/user/change-password'],
  ['post', '/user/email-verification/request'],
  ['post', '/user/edit'],
  ['delete', '/user/logout'],
  ['delete', '/user/logout-all'],
  ['get', '/user/user'],
  ['post', '/customer/create'],
  ['get', '/customer/all'],
  ['get', `/customer/${id}`],
  ['put', `/customer/${id}`],
  ['delete', `/customer/${id}`],
  ['get', '/customer/statistics/overview'],
  ['post', '/item/create'],
  ['get', '/item/all'],
  ['get', '/item/search'],
  ['get', `/item/${id}`],
  ['put', `/item/${id}`],
  ['delete', `/item/${id}`],
  ['get', '/item/category/qa'],
  ['post', '/invoice/create'],
  ['put', `/invoice/${id}`],
  ['post', '/invoice/edit'],
  ['get', '/invoice/all'],
  ['get', `/invoice/${id}/delivery`],
  ['get', '/invoice/statistics'],
  ['get', `/invoice/${id}`],
  ['patch', `/invoice/${id}/status`],
  ['delete', `/invoice/${id}`],
  ['post', '/invoice/send'],
  ['post', '/payment/create'],
  ['get', '/payment/all'],
  ['get', `/payment/${id}`],
  ['put', `/payment/${id}/status`],
  ['post', `/payment/${id}/process`],
  ['get', '/payment/statistics/overview'],
  ['get', '/payment/status/pending'],
  ['get', '/reports/invoice-aging'],
  ['get', '/reports/revenue'],
  ['get', '/reports/payments'],
  ['get', '/reports/top-customers'],
  ['get', '/reports/monthly-trends'],
  ['get', '/reports/outstanding-balances'],
];

const invalidPublicRequests = [
  ['/user/register', {}],
  ['/user/login', { email: 'not-an-email', password: 'x' }],
  ['/user/refresh', {}],
  ['/user/verify', {}],
  ['/user/password-reset/request', { email: 'not-an-email' }],
  ['/user/password-reset/confirm', { token: 'short', password: 'short' }],
  ['/user/email-verification/confirm', { token: 'short' }],
];

live('safe live API checks', () => {
  test('GET /health returns a healthy JSON response', async () => {
    const response = await request(baseUrl).get('/health');
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.body).toMatchObject({ success: true, message: 'Server is healthy' });
  });

  test.each(protectedRoutes.flatMap(([method, path]) => [
    [method, `/api${path}`],
    [method, path],
  ]))('%s %s rejects a missing access token', async (method, path) => {
    const response = await request(baseUrl)[method](path);
    expect(response.status).toBe(401);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.body.success).toBe(false);
  });

  test.each(invalidPublicRequests)('POST /api%s rejects invalid input', async (path, body) => {
    const response = await request(baseUrl).post(`/api${path}`).send(body);
    expect(response.status).toBe(400);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.body.success).toBe(false);
  });

  test.each(['/api/webhooks/stripe', '/webhooks/stripe'])(
    'POST %s rejects a missing Stripe signature',
    async (path) => {
      const response = await request(baseUrl).post(path).send({});
      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
    }
  );

  test('GET /api/user/user rejects a malformed token', async () => {
    const response = await request(baseUrl).get('/api/user/user').set('x-auth', 'not-a-token');
    expect(response.status).toBe(401);
    expect(response.body.success).toBe(false);
  });

  test('POST /api/user/login rejects malformed JSON', async () => {
    const response = await request(baseUrl)
      .post('/api/user/login')
      .set('Content-Type', 'application/json')
      .send('{"email":');
    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });
});
