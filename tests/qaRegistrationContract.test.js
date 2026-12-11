// Verify the registration response contract without a database.
jest.mock('../src/repositories/userRepository', () => ({
  create: jest.fn(),
  addToken: jest.fn(),
}));
jest.mock('../src/repositories/refreshTokenRepository', () => ({
  createToken: jest.fn(),
}));
jest.mock('../src/services/auditService', () => ({
  log: jest.fn().mockResolvedValue(),
}));

const express = require('express');
const request = require('supertest');
const userRepository = require('../src/repositories/userRepository');
const refreshTokenRepository = require('../src/repositories/refreshTokenRepository');
const { createMockUser } = require('./utils/mockAuth');
const userRouter = require('../src/controllers/userController');

const app = express();
app.use(express.json());
app.use('/api/user', userRouter);

test('registration returns the documented 201 status', async () => {
  userRepository.create.mockResolvedValue(createMockUser());
  userRepository.addToken.mockResolvedValue({});
  refreshTokenRepository.createToken.mockResolvedValue({});

  const response = await request(app).post('/api/user/register').send({
    name: 'Test User',
    email: 'qa@example.com',
    password: 'ExamplePassword123',
    phone: '1234567890',
    address: 'Example test address',
    base_currency: 'USD',
  });

  expect(response.status).toBe(201);
  expect(response.body).toMatchObject({ success: true, statusCode: 201 });
  expect(response.body.data.user).toMatchObject({ email: 'owner@example.com' });
  expect(response.body.data.accessToken).toBeTruthy();
  expect(response.body.data.refreshToken).toBeTruthy();
});
