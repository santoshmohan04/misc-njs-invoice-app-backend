const express = require('express');
const router = express.Router();

const ReportingService = require('../services/reportingService');
const { authenticate } = require('../middlewares/authenticate');
const { authorizePermissions } = require('../middlewares/authorization');
const validate = require('../middlewares/validate');
const asyncHandler = require('../helpers/asyncHandler');
const Logger = require('../utils/logger');
const { sendSuccess, sendError } = require('../helpers/responseHelper');
const { dateFilterSchema, reportQuerySchema } = require('../validations/commonValidations');

router.get('/invoice-aging', authenticate, authorizePermissions('invoice:read'), validate(dateFilterSchema, 'query'), asyncHandler(async (req, res) => {
  const data = await ReportingService.invoiceAging(req.user._id, req.query);
  return sendSuccess(res, { buckets: data }, 'Invoice aging analytics generated');
}));

router.get('/revenue', authenticate, authorizePermissions('payment:read'), validate(dateFilterSchema, 'query'), asyncHandler(async (req, res) => {
  const data = await ReportingService.revenueAnalytics(req.user._id, req.query);
  return sendSuccess(res, { revenueByCurrency: data }, 'Revenue analytics generated');
}));

router.get('/payments', authenticate, authorizePermissions('payment:read'), validate(dateFilterSchema, 'query'), asyncHandler(async (req, res) => {
  const data = await ReportingService.paymentAnalytics(req.user._id, req.query);
  return sendSuccess(res, { statuses: data }, 'Payment analytics generated');
}));

router.get('/top-customers', authenticate, authorizePermissions('customer:read'), validate(reportQuerySchema, 'query'), asyncHandler(async (req, res) => {
  const data = await ReportingService.topCustomers(req.user._id, req.query);
  return sendSuccess(res, { customers: data }, 'Top customers fetched');
}));

router.get('/monthly-trends', authenticate, authorizePermissions('payment:read'), validate(dateFilterSchema, 'query'), asyncHandler(async (req, res) => {
  const data = await ReportingService.monthlyTrends(req.user._id, req.query);
  return sendSuccess(res, { trends: data }, 'Monthly trends generated');
}));

router.get('/outstanding-balances', authenticate, authorizePermissions('invoice:read'), validate(dateFilterSchema, 'query'), asyncHandler(async (req, res) => {
  const data = await ReportingService.outstandingBalances(req.user._id, req.query);
  return sendSuccess(res, { outstandingByCurrency: data }, 'Outstanding balances generated');
}));

router.use((err, req, res, next) => {
  Logger.error('Reporting request failed', { errorName: err.name, errorCode: err.code, correlationId: req.context?.correlationId });
  return sendError(res, err.statusCode === 409 ? err.message : 'Reporting request failed', err.statusCode || 500, { code: err.code === 'ACCOUNTING_RECONCILIATION_REQUIRED' ? err.code : 'REPORTING_FAILED' });
});

module.exports = router;
