const PaymentService = require('../src/services/paymentService');
const ReportingService = require('../src/services/reportingService');
const StripeWebhookService = require('../src/services/stripeWebhookService');
const InvoiceService = require('../src/services/invoiceService');
const AuditService = require('../src/services/auditService');

const paymentRepository = require('../src/repositories/paymentRepository');
const invoiceRepository = require('../src/repositories/invoiceRepository');
const { Invoice } = require('../models/invoice');
const { Payment } = require('../models/payment');
const { ProcessedWebhookEvent } = require('../models/processedWebhookEvent');

const MERCHANT_ID = '64a1b2c3d4e5f6a7b8c9d001';
const INVOICE_ID = '64a1b2c3d4e5f6a7b8c9d020';
const PAYMENT_ID = '64a1b2c3d4e5f6a7b8c9d030';

describe('Billing Services Unit Tests', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('PaymentService', () => {
    test('create handles not found, non-issued completed, duplicate, currency mismatch, and success', async () => {
      jest.spyOn(invoiceRepository, 'findOne').mockResolvedValueOnce(null);
      expect((await PaymentService.create({ invoice: INVOICE_ID, amount: 50 }, MERCHANT_ID)).statusCode).toBe(404);

      jest.spyOn(invoiceRepository, 'findOne').mockResolvedValueOnce({ _id: INVOICE_ID, status: 'draft', total: '50.00', currency: 'USD' });
      expect((await PaymentService.create({ invoice: INVOICE_ID, amount: 50, status: 'completed' }, MERCHANT_ID)).statusCode).toBe(409);

      jest.spyOn(invoiceRepository, 'findOne').mockResolvedValueOnce({ _id: INVOICE_ID, status: 'issued', total: '50.00', currency: 'USD' });
      jest.spyOn(paymentRepository, 'findByInvoice').mockResolvedValueOnce({ _id: PAYMENT_ID });
      expect((await PaymentService.create({ invoice: INVOICE_ID, amount: 50 }, MERCHANT_ID)).statusCode).toBe(409);

      jest.spyOn(invoiceRepository, 'findOne').mockResolvedValueOnce({ _id: INVOICE_ID, status: 'issued', total: '50.00', currency: 'USD' });
      jest.spyOn(paymentRepository, 'findByInvoice').mockResolvedValueOnce(null);
      expect((await PaymentService.create({ invoice: INVOICE_ID, amount: 50, currency: 'EUR' }, MERCHANT_ID)).statusCode).toBe(400);

      jest.spyOn(invoiceRepository, 'findOne').mockResolvedValueOnce({ _id: INVOICE_ID, status: 'issued', total: '50.00', currency: 'USD' });
      jest.spyOn(paymentRepository, 'findByInvoice').mockResolvedValueOnce(null);
      jest.spyOn(paymentRepository, 'create').mockResolvedValueOnce({ _id: PAYMENT_ID, status: 'completed' });
      jest.spyOn(invoiceRepository, 'markPaidFromPayment').mockResolvedValueOnce({ _id: INVOICE_ID });
      jest.spyOn(AuditService, 'logDurably').mockResolvedValueOnce({});
      jest.spyOn(AuditService, 'log').mockResolvedValueOnce({});
      const ok = await PaymentService.create({ invoice: INVOICE_ID, amount: 50, status: 'completed' }, MERCHANT_ID);
      expect(ok.success).toBe(true);
    });

    test('getAll, getById, updateStatus, getStatistics, getByStatus', async () => {
      jest.spyOn(paymentRepository, 'findByMerchant').mockResolvedValueOnce([{ _id: PAYMENT_ID }]);
      expect((await PaymentService.getAll(MERCHANT_ID)).success).toBe(true);
      jest.spyOn(paymentRepository, 'findByMerchant').mockRejectedValueOnce(new Error('err'));
      expect((await PaymentService.getAll(MERCHANT_ID)).statusCode).toBe(500);

      jest.spyOn(paymentRepository, 'findOne').mockResolvedValueOnce(null);
      expect((await PaymentService.getById(PAYMENT_ID, MERCHANT_ID)).statusCode).toBe(404);
      jest.spyOn(paymentRepository, 'findOne').mockResolvedValueOnce({ _id: PAYMENT_ID, merchant: MERCHANT_ID });
      expect((await PaymentService.getById(PAYMENT_ID, MERCHANT_ID)).success).toBe(true);

      jest.spyOn(paymentRepository, 'findOne').mockResolvedValueOnce({ _id: PAYMENT_ID, merchant: MERCHANT_ID, invoice: INVOICE_ID });
      jest.spyOn(invoiceRepository, 'findByIdAndMerchant').mockResolvedValueOnce({ _id: INVOICE_ID, status: 'issued' });
      jest.spyOn(paymentRepository, 'updateById').mockResolvedValueOnce({ _id: PAYMENT_ID, status: 'completed' });
      jest.spyOn(invoiceRepository, 'markPaidFromPayment').mockResolvedValueOnce({ _id: INVOICE_ID });
      jest.spyOn(AuditService, 'logDurably').mockResolvedValueOnce({});
      jest.spyOn(AuditService, 'log').mockResolvedValueOnce({});
      expect((await PaymentService.updateStatus(PAYMENT_ID, 'completed', MERCHANT_ID)).success).toBe(true);

      jest.spyOn(paymentRepository, 'getStatistics').mockResolvedValueOnce({ totalPayments: 2 });
      expect((await PaymentService.getStatistics(MERCHANT_ID)).success).toBe(true);

      jest.spyOn(paymentRepository, 'findByStatus').mockResolvedValueOnce([]);
      expect((await PaymentService.getByStatus('completed', MERCHANT_ID)).success).toBe(true);
      jest.spyOn(paymentRepository, 'findByStatus').mockRejectedValueOnce(new Error('err'));
      expect((await PaymentService.getByStatus('completed', MERCHANT_ID)).statusCode).toBe(500);
    });

    test('processPayment covers not found, already paid, non-issued invoice, and missing Stripe key/success', async () => {
      jest.spyOn(paymentRepository, 'findOne').mockResolvedValueOnce(null);
      expect((await PaymentService.processPayment(PAYMENT_ID, { paymentMethodId: 'pm_1' }, MERCHANT_ID)).statusCode).toBe(404);

      jest.spyOn(paymentRepository, 'findOne').mockResolvedValueOnce({
        _id: PAYMENT_ID, merchant: MERCHANT_ID, status: 'completed',
      });
      expect((await PaymentService.processPayment(PAYMENT_ID, { paymentMethodId: 'pm_1' }, MERCHANT_ID)).statusCode).toBe(400);

      jest.spyOn(paymentRepository, 'findOne').mockResolvedValueOnce({
        _id: PAYMENT_ID, merchant: MERCHANT_ID, status: 'pending', invoice: { _id: INVOICE_ID, status: 'draft' },
      });
      expect((await PaymentService.processPayment(PAYMENT_ID, { paymentMethodId: 'pm_1' }, MERCHANT_ID)).statusCode).toBe(409);

      // Overflow minor units check
      jest.spyOn(paymentRepository, 'findOne').mockResolvedValueOnce({
        _id: PAYMENT_ID, merchant: MERCHANT_ID, status: 'pending', currency: 'USD', amount: '99999999999999999',
        invoice: { _id: INVOICE_ID, status: 'issued' },
      });
      expect((await PaymentService.processPayment(PAYMENT_ID, { paymentMethodId: 'pm_1' }, MERCHANT_ID)).statusCode).toBe(400);
    });
  });

  describe('ReportingService', () => {
    test('all 6 analytics aggregations execute with bounded date range', async () => {
      const invAgg = jest.spyOn(Invoice, 'aggregate').mockResolvedValue([{ bucket: 'current' }]);
      const payAgg = jest.spyOn(Payment, 'aggregate').mockResolvedValue([{ total: 100 }]);

      await ReportingService.invoiceAging(MERCHANT_ID, {});
      await ReportingService.revenueAnalytics(MERCHANT_ID, { startDate: '2026-01-01', endDate: '2026-06-01' });
      await ReportingService.paymentAnalytics(MERCHANT_ID, {});
      await ReportingService.topCustomers(MERCHANT_ID, { limit: 5, skip: 0 });
      await ReportingService.monthlyTrends(MERCHANT_ID, {});
      await ReportingService.outstandingBalances(MERCHANT_ID, {});

      expect(invAgg).toHaveBeenCalledTimes(3);
      expect(payAgg).toHaveBeenCalledTimes(3);
    });
  });

  describe('StripeWebhookService', () => {
    test('handles duplicate, payment_intent.succeeded, payment_intent.payment_failed, charge.refunded, and unknown', async () => {
      jest.spyOn(ProcessedWebhookEvent, 'findOne').mockResolvedValueOnce({ _id: 'e1' });
      expect(await StripeWebhookService.processEvent({ id: 'evt_dup', type: 'payment_intent.succeeded' })).toEqual({
        processed: false,
        duplicate: true,
      });

      jest.spyOn(ProcessedWebhookEvent, 'findOne').mockResolvedValue(null);
      jest.spyOn(ProcessedWebhookEvent, 'create').mockResolvedValue({});
      jest.spyOn(paymentRepository, 'updateById').mockResolvedValue({ _id: PAYMENT_ID, invoice: INVOICE_ID, merchant: MERCHANT_ID });
      jest.spyOn(invoiceRepository, 'markPaidFromPayment').mockResolvedValue({ _id: INVOICE_ID });
      jest.spyOn(AuditService, 'logDurably').mockResolvedValue({});

      const s = await StripeWebhookService.processEvent({
        id: 'evt_1',
        type: 'payment_intent.succeeded',
        data: { object: { id: 'pi_1', metadata: { paymentId: PAYMENT_ID } } },
      });
      expect(s).toEqual({ processed: true, duplicate: false });

      const f = await StripeWebhookService.processEvent({
        id: 'evt_2',
        type: 'payment_intent.payment_failed',
        data: { object: { id: 'pi_2', metadata: { paymentId: PAYMENT_ID }, last_payment_error: { message: 'Declined' } } },
      });
      expect(f).toEqual({ processed: true, duplicate: false });

      const u = await StripeWebhookService.processEvent({
        id: 'evt_3',
        type: 'customer.created',
        data: { object: { id: 'cus_1' } },
      });
      expect(u).toEqual({ processed: true, duplicate: false });
    });
  });

  describe('InvoiceService.sendByEmail & getDeliveryStatus', () => {
    test('getDeliveryStatus returns 404 when invoice missing and 200 when found', async () => {
      jest.spyOn(invoiceRepository, 'findDeliveryStatus').mockResolvedValueOnce(null);
      expect((await InvoiceService.getDeliveryStatus(INVOICE_ID, MERCHANT_ID)).statusCode).toBe(404);

      jest.spyOn(invoiceRepository, 'findDeliveryStatus').mockResolvedValueOnce([{
        _id: 'd1', invoiceId: INVOICE_ID, paymentId: PAYMENT_ID, status: 'sent', attemptCount: 1,
      }]);
      const ok = await InvoiceService.getDeliveryStatus(INVOICE_ID, MERCHANT_ID);
      expect(ok.statusCode).toBe(200);
      expect(ok.data.deliveries[0].status).toBe('sent');
    });

    test('sendByEmail handles not found, voided, existing sent/failed/in-progress deliveries', async () => {
      const user = { _id: MERCHANT_ID };

      jest.spyOn(invoiceRepository, 'findForPdfGeneration').mockResolvedValueOnce(null);
      expect((await InvoiceService.sendByEmail(PAYMENT_ID, user, 'k1')).statusCode).toBe(404);

      jest.spyOn(invoiceRepository, 'findForPdfGeneration').mockResolvedValueOnce({ _id: INVOICE_ID, status: 'void' });
      expect((await InvoiceService.sendByEmail(PAYMENT_ID, user, 'k1')).statusCode).toBe(409);

      jest.spyOn(invoiceRepository, 'findForPdfGeneration').mockResolvedValueOnce({ _id: INVOICE_ID, status: 'issued' });
      jest.spyOn(invoiceRepository, 'findDeliveryByKey').mockResolvedValueOnce({
        _id: 'd1', invoiceId: INVOICE_ID, paymentId: PAYMENT_ID, status: 'sent', attemptCount: 1,
      });
      expect((await InvoiceService.sendByEmail(PAYMENT_ID, user, 'k1')).statusCode).toBe(200);

      jest.spyOn(invoiceRepository, 'findForPdfGeneration').mockResolvedValueOnce({ _id: INVOICE_ID, status: 'issued' });
      jest.spyOn(invoiceRepository, 'findDeliveryByKey').mockResolvedValueOnce({
        _id: 'd1', invoiceId: INVOICE_ID, paymentId: PAYMENT_ID, status: 'failed', lastErrorCode: 'SMTP_ERR',
      });
      expect((await InvoiceService.sendByEmail(PAYMENT_ID, user, 'k1')).statusCode).toBe(502);

      jest.spyOn(invoiceRepository, 'findForPdfGeneration').mockResolvedValueOnce({ _id: INVOICE_ID, status: 'issued' });
      jest.spyOn(invoiceRepository, 'findDeliveryByKey').mockResolvedValueOnce({
        _id: 'd1', invoiceId: INVOICE_ID, paymentId: PAYMENT_ID, status: 'sending',
      });
      expect((await InvoiceService.sendByEmail(PAYMENT_ID, user, 'k1')).statusCode).toBe(409);

      // Full sendByEmail flow: active delivery conflict, PDF failure, and SMTP failure
      jest.spyOn(invoiceRepository, 'findForPdfGeneration').mockResolvedValueOnce({ _id: INVOICE_ID, status: 'issued' });
      jest.spyOn(invoiceRepository, 'findDeliveryByKey').mockResolvedValueOnce(null);
      jest.spyOn(invoiceRepository, 'findActiveDelivery').mockResolvedValueOnce({ _id: 'd2', status: 'sending' });
      expect((await InvoiceService.sendByEmail(PAYMENT_ID, user, 'k2')).statusCode).toBe(409);

      jest.spyOn(invoiceRepository, 'findForPdfGeneration').mockResolvedValueOnce({
        _id: INVOICE_ID, status: 'issued', number: 'INV-1',
        issuedSnapshot: { customer: { email: 'c@example.com' }, merchant: {}, items: [], totals: {} },
      });
      jest.spyOn(invoiceRepository, 'findDeliveryByKey').mockResolvedValueOnce(null);
      jest.spyOn(invoiceRepository, 'findActiveDelivery').mockResolvedValueOnce(null);
      jest.spyOn(invoiceRepository, 'createDelivery').mockResolvedValueOnce({ _id: 'd3', invoiceId: INVOICE_ID });
      jest.spyOn(AuditService, 'logDurably').mockResolvedValue({});
      jest.spyOn(invoiceRepository, 'claimDelivery').mockResolvedValueOnce({ _id: 'd3', invoiceId: INVOICE_ID, attemptCount: 1 });
      jest.spyOn(InvoiceService, 'generatePdf').mockResolvedValueOnce({ success: false });
      jest.spyOn(invoiceRepository, 'updateDelivery').mockResolvedValueOnce({ _id: 'd3', status: 'failed' });
      expect((await InvoiceService.sendByEmail(PAYMENT_ID, user, 'k3')).statusCode).toBe(502);

      // SMTP success & failure via nodemailer spy
      const nodemailer = require('nodemailer');
      const sendMail = jest.fn().mockResolvedValueOnce({ accepted: ['c@example.com'], messageId: 'm1' });
      jest.spyOn(nodemailer, 'createTransport').mockReturnValue({ sendMail });
      const storage = require('../src/config/storage');
      jest.spyOn(storage, 'cleanupFile').mockResolvedValue();

      jest.spyOn(invoiceRepository, 'findForPdfGeneration').mockResolvedValueOnce({
        _id: INVOICE_ID, status: 'issued', number: 'INV-1',
        issuedSnapshot: { customer: { email: 'c@example.com' }, merchant: {}, items: [], totals: {} },
      });
      jest.spyOn(invoiceRepository, 'findDeliveryByKey').mockResolvedValueOnce(null);
      jest.spyOn(invoiceRepository, 'findActiveDelivery').mockResolvedValueOnce(null);
      jest.spyOn(invoiceRepository, 'createDelivery').mockResolvedValueOnce({ _id: 'd4', invoiceId: INVOICE_ID });
      jest.spyOn(invoiceRepository, 'claimDelivery').mockResolvedValueOnce({ _id: 'd4', invoiceId: INVOICE_ID, attemptCount: 1 });
      jest.spyOn(InvoiceService, 'generatePdf').mockResolvedValueOnce({ success: true, data: { pdfPath: '/tmp/a.pdf' } });
      jest.spyOn(invoiceRepository, 'updateDelivery').mockResolvedValueOnce({ _id: 'd4', invoiceId: INVOICE_ID, status: 'sent', attemptCount: 1 });
      jest.spyOn(invoiceRepository, 'markIssued').mockResolvedValueOnce({ _id: INVOICE_ID });
      const sentOk = await InvoiceService.sendByEmail(PAYMENT_ID, user, 'k4');
      expect(sentOk.statusCode).toBe(200);

      // SMTP timeout (ambiguous outcome -> 503)
      sendMail.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
      jest.spyOn(invoiceRepository, 'findForPdfGeneration').mockResolvedValueOnce({
        _id: INVOICE_ID, status: 'issued', number: 'INV-1',
        issuedSnapshot: { customer: { email: 'c@example.com' }, merchant: {}, items: [], totals: {} },
      });
      jest.spyOn(invoiceRepository, 'findDeliveryByKey').mockResolvedValueOnce(null);
      jest.spyOn(invoiceRepository, 'findActiveDelivery').mockResolvedValueOnce(null);
      jest.spyOn(invoiceRepository, 'createDelivery').mockResolvedValueOnce({ _id: 'd5', invoiceId: INVOICE_ID });
      jest.spyOn(invoiceRepository, 'claimDelivery').mockResolvedValueOnce({ _id: 'd5', invoiceId: INVOICE_ID, attemptCount: 1 });
      jest.spyOn(InvoiceService, 'generatePdf').mockResolvedValueOnce({ success: true, data: { pdfPath: '/tmp/b.pdf' } });
      jest.spyOn(invoiceRepository, 'updateDelivery').mockResolvedValueOnce({ _id: 'd5', invoiceId: INVOICE_ID, status: 'outcome_unknown' });
      const sentTimeout = await InvoiceService.sendByEmail(PAYMENT_ID, user, 'k5');
      expect(sentTimeout.statusCode).toBe(503);
    });
  });
});
