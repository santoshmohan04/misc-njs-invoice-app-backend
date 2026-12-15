/**
 * Route Registration
 * Centralized route registration for the application
 */

const express = require('express');
const path = require('path');
const mongoose = require('mongoose');
const router = express.Router();

// Import controllers
const userController = require('../controllers/userController');
const customerController = require('../controllers/customerController');
const itemController = require('../controllers/itemController');
const invoiceController = require('../controllers/invoiceController');
const paymentController = require('../controllers/paymentController');
const stripeWebhookRoutes = require('./stripeWebhook.routes');
const reportingRoutes = require('./reporting.routes');

// Import middlewares
const { apiRateLimiter } = require('../middlewares/rateLimiter');

/**
 * @swagger
 * /health:
 *   get:
 *     tags:
 *       - Health
 *     summary: Health check
 *     description: Returns the current server status, environment, and version. No authentication required.
 *     security: []
 *     responses:
 *       200:
 *         description: Server is healthy
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: Server is healthy
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 *                 environment:
 *                   type: string
 *                   example: development
 *                 version:
 *                   type: string
 *                   example: 1.0.0
 */
const getHealthSnapshot = () => ({
    success: true,
    message: 'Server is healthy',
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development',
    version: require('../../package.json').version,
    uptimeSeconds: Math.floor(process.uptime()),
    memory: process.memoryUsage(),
    database: {
      status: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
      readyState: mongoose.connection.readyState,
    },
});

router.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../../views/developer.html'));
});

router.get('/health', (req, res) => {
  const health = getHealthSnapshot();
  // Keep the existing machine-readable contract for API clients. Browsers get
  // a human-readable dashboard with the same live values.
  if (req.query.format !== 'json' && (req.get('accept') || '').includes('text/html')) {
    return res.status(200).render(path.join(__dirname, '../../views/health.html'), health);
  }
  return res.status(200).json(health);
});

/**
 * API Routes
 * All API routes are prefixed with /api in the main app
 */

// Share the general limit across canonical and legacy routes.
router.use(['/api', '/user', '/customer', '/item', '/invoice', '/payment', '/webhooks', '/reports'], apiRateLimiter);

// User routes
router.use('/api/user', userController);

// Customer routes
router.use('/api/customer', customerController);

// Item routes
router.use('/api/item', itemController);

// Invoice routes
router.use('/api/invoice', invoiceController);

// Payment routes
router.use('/api/payment', paymentController);

// Stripe webhook routes
router.use('/api/webhooks', stripeWebhookRoutes);

// Reporting routes
router.use('/api/reports', reportingRoutes);

/**
 * Legacy route support (for backward compatibility)
 * These routes maintain the old URL structure
 */

// Legacy user routes (without /api prefix)
router.use('/user', userController);

// Legacy customer routes
router.use('/customer', customerController);

// Legacy item routes
router.use('/item', itemController);

// Legacy invoice routes
router.use('/invoice', invoiceController);

// Legacy payment routes
router.use('/payment', paymentController);

// Legacy webhook routes
router.use('/webhooks', stripeWebhookRoutes);

// Legacy reporting routes
router.use('/reports', reportingRoutes);

module.exports = router;
