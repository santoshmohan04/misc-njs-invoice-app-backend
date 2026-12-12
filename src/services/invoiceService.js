/**
 * Invoice Service
 * Handles all business logic related to invoices
 */

const invoiceRepository = require('../repositories/invoiceRepository');
const customerRepository = require('../repositories/customerRepository');
const { Item } = require('../../models/item');
const { User } = require('../../models/user');
const { createSuccessResponse, createErrorResponse } = require('../helpers/responseHelper');
const Logger = require('../utils/logger');
const { createPaginationMetadata } = require('../validations/listValidations');
const { MAX_INVOICE_SKIP, MAX_INVOICE_PAGE } = require('../validations/invoiceValidations');
const storage = require('../config/storage');
const AuditService = require('./auditService');
const IdempotencyService = require('./idempotencyService');
const { invoiceReferencesAreAccessible } = require('../utils/invoiceSnapshot');
const {
  calculateInvoice,
  toDecimal128,
  formatCurrency,
  toMinorUnits,
  fromMinorUnits,
  getCurrencyPrecision,
} = require('../utils/money');

class InvoiceService {
  /**
   * Create or update invoice
   * @param {Object} invoiceData - Invoice data
   * @param {string} merchantId - Merchant ID
   * @returns {Promise<Object>} Invoice result
   */
  static async createOrUpdate(invoiceData, merchantId, invoiceId = null, idempotencyKey = null) {
    try {
      Logger.info('Invoice create/update attempt', { merchantId, invoiceId });

      if (!merchantId) {
        return createErrorResponse('Authenticated merchant is required', 401);
      }

      if (!invoiceId && idempotencyKey) {
        const existingByKey = await invoiceRepository.findByCreateIdempotencyKey(merchantId, idempotencyKey);
        if (existingByKey) {
          if (existingByKey.createRequestHash !== IdempotencyService.hashRequest(invoiceData)) {
            return createErrorResponse('Idempotency key was already used with a different invoice request', 409);
          }
          return createSuccessResponse({ invoice: existingByKey.toJSON() }, 'Invoice created successfully', 201);
        }
      }

      const existingInvoice = invoiceId
        ? await invoiceRepository.findByIdAndMerchant(invoiceId, merchantId)
        : null;
      if (invoiceId && !existingInvoice) return createErrorResponse('Invoice not found', 404);
      if (existingInvoice && (existingInvoice.status !== 'draft' || existingInvoice.issuedSnapshot)) {
        return createErrorResponse('Issued invoices cannot be edited', 409);
      }
      if (existingInvoice && String(existingInvoice.customer) !== String(invoiceData.customer)) {
        return createErrorResponse('Customer cannot be changed on an existing invoice', 400);
      }

      const [customer, merchant] = await Promise.all([
        customerRepository.findOne({ _id: invoiceData.customer, merchant: merchantId }),
        User.findById(merchantId).select('base_currency name company email phone address'),
      ]);
      if (!customer) {
        return createErrorResponse('Customer not found', 404);
      }
      if (!merchant) return createErrorResponse('Merchant not found', 404);

      const savedLines = existingInvoice?.items || [];
      const savedSnapshot = existingInvoice?.snapshot;
      if (existingInvoice && invoiceData.items.some((line) => {
        if (line.lineId || line.clientLineKey) return false;
        const savedCount = savedLines.filter((saved) => String(saved.item) === String(line.item)).length;
        const requestedCount = invoiceData.items.filter((requested) => String(requested.item) === String(line.item)).length;
        return savedCount > 1 || (savedCount > 0 && requestedCount > 1);
      })) {
        return createErrorResponse('Duplicate invoice items require line identifiers; reload the invoice and retry', 409, { code: 'AMBIGUOUS_INVOICE_LINES' });
      }
      const usedLines = new Set();
      const usedKeys = new Set();
      const requestedLines = invoiceData.items.map((line) => {
        if (line.clientLineKey && usedKeys.has(line.clientLineKey)) throw new Error('Duplicate invoice line key');
        if (line.clientLineKey) usedKeys.add(line.clientLineKey);
        let index = -1;
        if (line.lineId) {
          index = savedLines.findIndex((saved) => String(saved._id) === line.lineId);
          if (index < 0) throw new Error('Invoice line was not found');
        } else if (line.clientLineKey) {
          index = savedLines.findIndex((saved) => saved.clientLineKey === line.clientLineKey);
        } else if (existingInvoice) {
          index = savedLines.findIndex((saved, i) => !usedLines.has(i) && String(saved.item) === String(line.item));
        }
        if (index >= 0) {
          if (usedLines.has(index) || String(savedLines[index].item) !== String(line.item)) {
            throw new Error('Invoice line does not match the saved item');
          }
          if (line.lineId && line.clientLineKey && savedLines[index].clientLineKey !== line.clientLineKey) {
            throw new Error('Invoice line key does not match the saved line');
          }
          usedLines.add(index);
        }
        return { ...line, savedIndex: index };
      });
      if (!existingInvoice && requestedLines.some((line) => line.lineId)) {
        return createErrorResponse('Saved line IDs cannot be used when creating an invoice', 400);
      }
      const savedItemIds = [...new Set(requestedLines
        .filter((line) => line.savedIndex >= 0)
        .map((line) => String(line.item)))];
      const referencedItems = savedItemIds.length
        ? await Item.find({ _id: { $in: savedItemIds } }).select('_id merchant')
        : [];
      if (referencedItems.some((item) => String(item.merchant) !== String(merchantId))) {
        return createErrorResponse('One or more items were not found', 404);
      }
      const itemIds = [...new Set(requestedLines.filter((line) => line.savedIndex < 0).map((line) => String(line.item)))];
      const ownedItems = itemIds.length ? await Item.find({
        _id: { $in: itemIds },
        merchant: merchantId,
      }).select('_id name description price taxRateBps') : [];
      if (ownedItems.length !== itemIds.length) {
        return createErrorResponse('One or more items were not found', 404);
      }

      const itemsById = new Map(ownedItems.map((item) => [String(item._id), item]));
      const currency = existingInvoice ? existingInvoice.currency : String(merchant.base_currency || '').trim().toUpperCase();
      if (existingInvoice && itemIds.length && currency !== String(merchant.base_currency || '').trim().toUpperCase()) {
        return createErrorResponse('New items cannot be added when the business currency differs from the draft currency', 409, { code: 'DRAFT_CURRENCY_MISMATCH' });
      }
      if (existingInvoice && existingInvoice.currencyPrecision !== getCurrencyPrecision(currency)) {
        return createErrorResponse('Draft currency precision is no longer supported', 409, { code: 'DRAFT_PRECISION_MISMATCH' });
      }
      const lines = requestedLines.map((line) => {
        if (line.savedIndex < 0) return { item: itemsById.get(String(line.item)), quantity: line.quantity };
        const saved = savedLines[line.savedIndex];
        const historical = savedSnapshot?.items?.[line.savedIndex];
        if (historical && String(historical.itemId) !== String(saved.item)) {
          throw new Error('Saved invoice line snapshot does not match the item');
        }
        const price = historical?.unitPrice ?? saved.unitPrice;
        const taxRateBps = historical?.taxRateBps ?? saved.taxRateBps;
        if (price == null || taxRateBps == null) throw new Error('Saved invoice line amounts are incomplete');
        return {
          item: { _id: saved.item, name: historical?.name || 'Item', description: historical?.description ?? saved.descriptionSnapshot ?? '', price, taxRateBps },
          quantity: line.quantity,
        };
      });
      const accounting = calculateInvoice({ lines, discount: invoiceData.discount || '0', currency });
      const amounts = ['subtotal', 'discount', 'taxableAmount', 'taxAmount', 'total'];
      const totals = ['subtotal', 'discount', 'taxableSubtotal', 'tax', 'total'];
      if (savedSnapshot && savedSnapshot.currency === currency
        && savedSnapshot.currencyPrecision === accounting.currencyPrecision
        && Array.isArray(savedSnapshot.items) && savedSnapshot.items.length === requestedLines.length
        && requestedLines.every((line) => line.savedIndex >= 0
          && line.quantity === savedSnapshot.items[line.savedIndex]?.quantity
          && amounts.every((field) => typeof savedSnapshot.items[line.savedIndex][field] === 'string'))
        && savedSnapshot.totals && totals.every((field) => typeof savedSnapshot.totals[field] === 'string')
        && toMinorUnits(savedSnapshot.totals.discount, accounting.currencyPrecision) === accounting.discountMinor) {
        accounting.lines = requestedLines.map((line) => savedSnapshot.items[line.savedIndex]);
        accounting.totals = savedSnapshot.totals;
      }
      const snapshot = {
        version: 1,
        invoiceNumber: null,
        currency: accounting.currency,
        currencyPrecision: accounting.currencyPrecision,
        merchant: {
          name: merchant.name || '',
          company: merchant.company || '',
          email: merchant.email || '',
          phone: merchant.phone || '',
          address: merchant.address || '',
        },
        customer: {
          id: String(customer._id),
          name: customer.name,
          company: customer.company || '',
          email: customer.email,
          phone: customer.phone,
          addresses: [...(customer.addresses || [])],
        },
        items: accounting.lines,
        totals: accounting.totals,
      };
      const persistedItems = accounting.lines.map((line, index) => ({
        ...(requestedLines[index].savedIndex >= 0 ? { _id: savedLines[requestedLines[index].savedIndex]._id } : {}),
        clientLineKey: requestedLines[index].clientLineKey || (requestedLines[index].savedIndex >= 0 ? savedLines[requestedLines[index].savedIndex].clientLineKey : undefined),
        item: line.itemId,
        quantity: line.quantity,
        unitPrice: toDecimal128(line.unitPrice),
        subtotal: toDecimal128(line.subtotal),
        discount: toDecimal128(line.discount),
        taxableAmount: toDecimal128(line.taxableAmount),
        taxRateBps: line.taxRateBps,
        taxAmount: toDecimal128(line.taxAmount),
        descriptionSnapshot: line.description,
      }));
      const calculatedFields = {
        customer: customer._id,
        issued: invoiceData.issued,
        due: invoiceData.due,
        items: persistedItems,
        subtotal: toDecimal128(accounting.totals.subtotal),
        discount: toDecimal128(accounting.totals.discount),
        tax: toDecimal128(accounting.totals.tax),
        total: toDecimal128(accounting.totals.total),
        currency: accounting.currency,
        currencyPrecision: accounting.currencyPrecision,
        snapshot,
      };

      let invoice;
      let action;
      if (invoiceId) {
        snapshot.invoiceNumber = existingInvoice.number;
        invoice = await invoiceRepository.updateForMerchant(invoiceId, merchantId, {
          ...calculatedFields,
          snapshot: { ...snapshot },
        }, existingInvoice.snapshot);
        if (!invoice) {
          return createErrorResponse('Invoice changed; reload and retry', 409, { code: 'INVOICE_UPDATE_CONFLICT' });
        }
        action = 'invoice.update';
      } else {
        // The counter is atomic per merchant. Unique-index collisions with
        // legacy invoice numbers consume a sequence and retry; numbers are
        // never reused, so gaps are expected after failed inserts.
        for (let attempt = 0; attempt < 10; attempt += 1) {
          const number = await invoiceRepository.allocateNextNumber(merchantId);
          snapshot.invoiceNumber = number;
          try {
            invoice = await invoiceRepository.createForMerchant({
              ...calculatedFields,
              snapshot: { ...snapshot },
              merchant: merchantId,
              number,
              createIdempotencyKey: idempotencyKey || undefined,
              createRequestHash: idempotencyKey ? IdempotencyService.hashRequest(invoiceData) : undefined,
            });
            break;
          } catch (error) {
            if (error.code === 11000 && idempotencyKey) {
              const existingByKey = await invoiceRepository.findByCreateIdempotencyKey(merchantId, idempotencyKey);
              if (existingByKey) {
                if (existingByKey.createRequestHash !== IdempotencyService.hashRequest(invoiceData)) {
                  return createErrorResponse('Idempotency key was already used with a different invoice request', 409);
                }
                return createSuccessResponse({ invoice: existingByKey.toJSON() }, 'Invoice created successfully', 201);
              }
            }
            if (error.code !== 11000 || attempt === 9) {
              throw error;
            }
          }
        }
        if (!invoice) {
          throw new Error('Unable to create invoice after number allocation retries');
        }
        await customerRepository.incrementInvoiceCount(invoiceData.customer, Number(accounting.totals.total));
        action = 'invoice.create';
      }

      await AuditService.log({
        actorId: merchantId,
        action,
        entityType: 'invoice',
        entityId: invoice._id.toString(),
        metadata: { number: invoice.number, customer: invoiceData.customer },
      });

      const result = createSuccessResponse(
        { invoice: invoice.toJSON() },
        invoiceId ? 'Invoice updated successfully' : 'Invoice created successfully',
        invoiceId ? 200 : 201
      );
      return result;

    } catch (error) {
      Logger.error('Invoice create/update failed', {
        error: error.message,
        merchantId,
        invoiceId,
      });
      return createErrorResponse('Invoice save failed', 400);
    }
  }

  /**
   * Get all invoices for merchant
   * @param {string} merchantId - Merchant ID
   * @returns {Promise<Object>} Invoices result
   */
  static async getAll(merchantId, filters) {
    try {
      const result = await invoiceRepository.listForMerchant(merchantId, filters);
      const invoices = result.documents.map((invoice) => ({
        _id: invoice._id,
        number: invoice.number,
        status: invoice.status || 'draft',
        issued: invoice.issued,
        due: invoice.due,
        customer: invoice.customer ? {
          _id: invoice.customer._id,
          name: invoice.customer.name,
          company: invoice.customer.company || '',
          email: invoice.customer.email,
        } : null,
        total: invoice.total?.toString(),
        amount_paid: invoice.amount_paid?.toString() ?? null,
        amount_due: invoice.amount_due?.toString() ?? null,
        currency: invoice.currency || null,
        currencyPrecision: invoice.currencyPrecision ?? null,
        payment: invoice.payment ? { status: invoice.payment.status, amountDue: invoice.payment.amount_due?.toString(), amountPaid: invoice.payment.amount_paid?.toString(), currency: invoice.payment.currency } : null,
        delivery: result.deliveries.get(String(invoice._id)) || null,
        createdAt: invoice.createdAt,
      }));
      return createSuccessResponse({
        invoices,
        pagination: createPaginationMetadata({
          ...filters,
          total: result.total,
          maxNextSkip: filters.usesPage === false
            ? MAX_INVOICE_SKIP
            : Math.min(MAX_INVOICE_SKIP, (MAX_INVOICE_PAGE - 1) * filters.limit),
        }),
      }, 'Invoices retrieved successfully');

    } catch (error) {
      Logger.error('Get all invoices failed', { error: error.message, merchantId });
      return createErrorResponse('Failed to retrieve invoices', 500);
    }
  }

  static async getById(invoiceId, merchantId) {
    try {
      const invoice = await invoiceRepository.findDetailForMerchant(invoiceId, merchantId);
      if (!invoiceReferencesAreAccessible(invoice, merchantId)) {
        return createErrorResponse('Invoice not found', 404, { code: 'INVOICE_NOT_FOUND' });
      }
      return createSuccessResponse({ invoice: invoice.toJSON() }, 'Invoice retrieved successfully');
    } catch (error) {
      Logger.error('Invoice detail lookup failed', { invoiceId, merchantId, error: error.message });
      return createErrorResponse('Failed to retrieve invoice', 500);
    }
  }

  static async transitionStatus(invoiceId, merchantId, actorId, targetStatus, reason = '') {
    try {
      const invoice = await invoiceRepository.findByIdAndMerchant(invoiceId, merchantId);
      if (!invoice) return createErrorResponse('Invoice not found', 404, { code: 'INVOICE_NOT_FOUND' });
      const activeDelivery = await invoiceRepository.findActiveDelivery(invoiceId, merchantId);
      if (activeDelivery) {
        return createErrorResponse('Invoice has an active or unresolved delivery attempt', 409, {
          code: 'DELIVERY_ALREADY_ACTIVE', delivery: this.deliveryDto(activeDelivery),
        });
      }
      const allowed = {
        draft: ['issued', 'void', 'archived'],
        issued: ['void', 'archived'],
        paid: ['archived'],
        void: ['archived'],
        archived: [],
      };
      if (!(allowed[invoice.status] || []).includes(targetStatus)) {
        return createErrorResponse('Invoice status transition is not allowed', 409, {
          code: 'INVALID_INVOICE_TRANSITION', currentStatus: invoice.status, requestedStatus: targetStatus,
        });
      }
      if (targetStatus === 'issued' && !invoice.issuedSnapshot) {
        const snapshot = invoice.snapshot || this.createLegacySnapshot(invoice);
        const frozen = await invoiceRepository.freezeIssuedSnapshot(invoice._id, merchantId, snapshot, invoice.snapshot);
        if (!frozen) {
          return createErrorResponse('Invoice status changed; reload and retry', 409, { code: 'INVOICE_STATUS_CONFLICT' });
        }
      }
      const updated = await invoiceRepository.transitionStatus(
        invoiceId, merchantId, invoice.status, targetStatus, actorId, reason
      );
      if (!updated) return createErrorResponse('Invoice status changed; reload and retry', 409, { code: 'INVOICE_STATUS_CONFLICT' });
      await AuditService.logDurably({
        actorId,
        action: `invoice.${targetStatus}`,
        entityType: 'invoice',
        entityId: invoiceId,
        metadata: { from: invoice.status, to: targetStatus, reason },
      });
      return createSuccessResponse({ invoice: updated.toJSON() }, 'Invoice status updated successfully');
    } catch (error) {
      Logger.error('Invoice status transition failed', { invoiceId, merchantId, error: error.message });
      return createErrorResponse('Invoice status update failed', 500);
    }
  }

  /**
   * Get invoice statistics for merchant
   * @param {string} merchantId - Merchant ID
   * @returns {Promise<Object>} Statistics result
   */
  static async getStatistics(merchantId) {
    try {
      Logger.info('Get invoice statistics attempt', { merchantId });

      const stats = await invoiceRepository.getStatistics(merchantId);

      Logger.info('Invoice statistics retrieved', { merchantId, stats });

      return createSuccessResponse(stats, 'Invoice statistics retrieved successfully');

    } catch (error) {
      Logger.error('Get invoice statistics failed', { error: error.message, merchantId });
      if (error.code === 'ACCOUNTING_RECONCILIATION_REQUIRED') {
        return createErrorResponse(error.message, 409, { code: error.code });
      }
      return createErrorResponse('Failed to retrieve statistics', 500);
    }
  }

  /**
   * Generate PDF invoice
   * @param {string} paymentId - Payment ID
   * @param {Object} user - Merchant user object
   * @returns {Promise<Object>} PDF generation result
   */
  static async generatePdf(paymentId, user) {
    try {
      Logger.info('PDF generation attempt', { paymentId, userId: user._id });

      const invoice = await invoiceRepository.findForPdfGeneration(paymentId, user._id);

      if (!invoice) {
        return createErrorResponse('Payment not found', 404);
      }

      const snapshot = invoice.issuedSnapshot || invoice.snapshot || this.createLegacySnapshot(invoice);

      // Generate exports from the frozen invoice snapshot rather than live catalogue data.
      const PDFDocument = require('pdfkit');
      const fs = require('fs');
      const outputPath = await storage.createTempPdfPath('invoice');
      const writeStream = fs.createWriteStream(outputPath);
      const document = new PDFDocument({ size: 'A4', margin: 48 });
      document.pipe(writeStream);

      const precision = snapshot.currencyPrecision;
      const money = (value) => formatCurrency(value, snapshot.currency, precision);
      const merchant = snapshot.merchant;
      document.fontSize(20).text(merchant?.company || merchant?.name || 'Business details unavailable (legacy invoice)', { continued: false });
      document.fontSize(10).text(merchant?.address || '').text(merchant?.phone || '').text(merchant?.email || '');
      document.moveDown();
      document.fontSize(18).text(`Invoice ${snapshot.invoiceNumber || invoice.number}`);
      document.fontSize(10)
        .text(`Issued: ${new Date(invoice.issued).toISOString().slice(0, 10)}`)
        .text(`Due: ${new Date(invoice.due).toISOString().slice(0, 10)}`)
        .text(`Currency: ${snapshot.currency}`);
      document.moveDown();
      document.fontSize(12).text('Bill to');
      document.fontSize(10)
        .text(snapshot.customer.name)
        .text(snapshot.customer.company || '')
        .text(snapshot.customer.email || '')
        .text((snapshot.customer.addresses || []).join(', '));
      document.moveDown();
      document.fontSize(10).text('Item', 48, document.y, { width: 175, continued: false });
      const headingY = document.y - 12;
      document.text('Qty', 225, headingY, { width: 30, align: 'right' });
      document.text('Unit price', 258, headingY, { width: 65, align: 'right' });
      document.text('Discount', 326, headingY, { width: 65, align: 'right' });
      document.text('Tax', 394, headingY, { width: 65, align: 'right' });
      document.text('Total', 462, headingY, { width: 83, align: 'right' });
      document.moveDown(0.5);
      for (const line of snapshot.items) {
        if (document.y > 700) document.addPage();
        const rowY = document.y;
        document.text(`${line.name}${line.description ? ` - ${line.description}` : ''}`, 48, rowY, { width: 172 });
        document.text(String(line.quantity), 225, rowY, { width: 30, align: 'right' });
        document.text(money(line.unitPrice), 258, rowY, { width: 65, align: 'right' });
        document.text(money(line.discount), 326, rowY, { width: 65, align: 'right' });
        document.text(money(line.taxAmount), 394, rowY, { width: 65, align: 'right' });
        document.text(money(line.total), 462, rowY, { width: 83, align: 'right' });
        document.moveDown(0.8);
      }
      document.moveDown();
      document.text(`Subtotal: ${money(snapshot.totals.subtotal)}`, { align: 'right' });
      document.text(`Discount: ${money(snapshot.totals.discount)}`, { align: 'right' });
      document.text(`Tax: ${money(snapshot.totals.tax)}`, { align: 'right' });
      document.fontSize(13).text(`Total: ${money(snapshot.totals.total)}`, { align: 'right' });

      await new Promise((resolve, reject) => {
        writeStream.on('finish', resolve);
        writeStream.on('error', reject);
        document.end();
      });

      Logger.info('PDF generated successfully', { paymentId, outputPath });

      return createSuccessResponse({ pdfPath: outputPath }, 'PDF generated successfully');

    } catch (error) {
      Logger.error('PDF generation failed', { error: error.message, paymentId });
      return createErrorResponse('PDF generation failed', 500);
    }
  }

  static createLegacySnapshot(invoice) {
    const currency = invoice.currency || 'USD';
    const precision = Number.isInteger(invoice.currencyPrecision)
      ? invoice.currencyPrecision
      : getCurrencyPrecision(currency);
    const amountString = (value) => (value == null ? '0' : String(value));
    const subtotalMinor = toMinorUnits(amountString(invoice.subtotal), precision, 'subtotal');
    const discountMinor = toMinorUnits(amountString(invoice.discount), precision, 'discount');
    const taxableSubtotalMinor = subtotalMinor > discountMinor ? subtotalMinor - discountMinor : 0n;
    const items = (invoice.items || []).map((line) => {
      const quantity = Number(line.quantity || 0);
      const subtotalMinorForLine = line.subtotal == null
        ? 0n
        : toMinorUnits(amountString(line.subtotal), precision, 'line subtotal');
      const unitPriceMinor = line.unitPrice != null
        ? toMinorUnits(amountString(line.unitPrice), precision, 'unit price')
        : (quantity > 0 ? subtotalMinorForLine / BigInt(quantity) : 0n);
      const grossMinor = line.subtotal == null ? unitPriceMinor * BigInt(quantity) : subtotalMinorForLine;
      const discountMinorForLine = line.discount == null
        ? 0n
        : toMinorUnits(amountString(line.discount), precision, 'line discount');
      const taxableMinor = line.taxableAmount == null
        ? (grossMinor > discountMinorForLine ? grossMinor - discountMinorForLine : 0n)
        : toMinorUnits(amountString(line.taxableAmount), precision, 'taxable amount');
      const taxMinor = line.taxAmount == null
        ? 0n
        : toMinorUnits(amountString(line.taxAmount), precision, 'line tax');
      return {
        itemId: line.item?._id ? String(line.item._id) : '',
        name: line.descriptionSnapshot || 'Item',
        description: line.descriptionSnapshot || '',
        quantity,
        unitPrice: fromMinorUnits(unitPriceMinor, precision),
        subtotal: fromMinorUnits(grossMinor, precision),
        discount: fromMinorUnits(discountMinorForLine, precision),
        taxableAmount: fromMinorUnits(taxableMinor, precision),
        taxRateBps: line.taxRateBps || 0,
        taxAmount: fromMinorUnits(taxMinor, precision),
        total: fromMinorUnits(taxableMinor + taxMinor, precision),
      };
    });
    const taxMinor = invoice.tax == null
      ? items.reduce((sum, line) => sum + toMinorUnits(line.taxAmount, precision, 'tax'), 0n)
      : toMinorUnits(amountString(invoice.tax), precision, 'tax');
    const totalMinor = invoice.total == null ? taxableSubtotalMinor + taxMinor : toMinorUnits(amountString(invoice.total), precision, 'total');

    return {
      version: 1,
      invoiceNumber: invoice.number,
      currency,
      currencyPrecision: precision,
      customer: {
        id: invoice.customer?._id ? String(invoice.customer._id) : '',
        name: 'Customer details unavailable (legacy invoice)',
        company: '',
        email: '',
        phone: '',
        addresses: [],
      },
      items,
      totals: {
        subtotal: fromMinorUnits(subtotalMinor, precision),
        discount: fromMinorUnits(discountMinor, precision),
        taxableSubtotal: fromMinorUnits(taxableSubtotalMinor, precision),
        tax: fromMinorUnits(taxMinor, precision),
        total: fromMinorUnits(totalMinor, precision),
      },
    };
  }

  static deliveryDto(delivery) {
    if (!delivery) return null;
    return {
      id: String(delivery._id),
      invoiceId: String(delivery.invoiceId),
      status: delivery.status,
      attemptCount: delivery.attemptCount,
      providerMessageId: delivery.providerMessageId || null,
      acceptedAt: delivery.acceptedAt || null,
      errorCode: delivery.lastErrorCode || null,
      createdAt: delivery.createdAt,
      updatedAt: delivery.updatedAt,
    };
  }

  static async getDeliveryStatus(invoiceId, merchantId) {
    try {
      const deliveries = await invoiceRepository.findDeliveryStatus(invoiceId, merchantId);
      if (deliveries === null) return createErrorResponse('Invoice not found', 404);
      return createSuccessResponse({ deliveries: deliveries.map((delivery) => this.deliveryDto(delivery)) });
    } catch (error) {
      Logger.error('Invoice delivery status lookup failed', { error: error.message, invoiceId, merchantId });
      return createErrorResponse('Failed to retrieve invoice delivery status', 500);
    }
  }

  static async sendByEmail(paymentId, user, idempotencyKey) {
    let pdfPath = null;
    let delivery = null;
    let providerAccepted = false;
    try {
      const merchantId = user._id;
      const invoice = await invoiceRepository.findForPdfGeneration(paymentId, merchantId);
      if (!invoice) return createErrorResponse('Payment not found', 404);
      if (['void', 'archived'].includes(invoice.status)) {
        return createErrorResponse('Voided or archived invoices cannot be sent', 409, { code: 'INVOICE_NOT_SENDABLE' });
      }

      delivery = await invoiceRepository.findDeliveryByKey(merchantId, idempotencyKey);
      if (delivery) {
        if (String(delivery.invoiceId) !== String(invoice._id) || String(delivery.paymentId) !== String(paymentId)) {
          return createErrorResponse('Idempotency key was already used for another delivery', 409);
        }
        if (delivery.status === 'sent') {
          return createSuccessResponse({ delivery: this.deliveryDto(delivery) }, 'Invoice email accepted by provider');
        }
        if (delivery.status === 'failed') {
          return createErrorResponse('This delivery attempt failed; use a new idempotency key for an intentional retry', 502, {
            code: delivery.lastErrorCode || 'DELIVERY_FAILED',
            retryableWithSameKey: false,
          });
        }
        return createErrorResponse('Delivery is already in progress; check its status before retrying', 409, {
          code: 'DELIVERY_IN_PROGRESS',
          delivery: this.deliveryDto(delivery),
        });
      }

      const activeDelivery = await invoiceRepository.findActiveDelivery(invoice._id, merchantId);
      if (activeDelivery) {
        return createErrorResponse('Another delivery attempt is still unresolved for this invoice', 409, {
          code: 'DELIVERY_ALREADY_ACTIVE',
          delivery: this.deliveryDto(activeDelivery),
        });
      }

      try {
        delivery = await invoiceRepository.createDelivery({
          invoiceId: invoice._id,
          paymentId,
          merchantId,
          idempotencyKey,
          status: 'queued',
          activeInvoiceKey: String(invoice._id),
        });
      } catch (error) {
        if (error.code !== 11000) throw error;
        delivery = await invoiceRepository.findDeliveryByKey(merchantId, idempotencyKey);
        if (!delivery) delivery = await invoiceRepository.findActiveDelivery(invoice._id, merchantId);
        return createErrorResponse('Delivery is already in progress; check its status before retrying', 409, {
          code: 'DELIVERY_ALREADY_ACTIVE',
          delivery: this.deliveryDto(delivery),
        });
      }

      try {
        await AuditService.logDurably({
          actorId: merchantId,
          action: 'invoice.delivery.queued',
          entityType: 'invoice_delivery',
          entityId: delivery._id.toString(),
          metadata: { invoiceId: invoice._id.toString(), status: 'queued' },
        });
      } catch (auditError) {
        await invoiceRepository.updateDelivery(delivery._id, merchantId, {
          status: 'failed', lastErrorCode: 'AUDIT_PERSISTENCE_FAILED', lastErrorMessage: 'Could not record delivery audit',
        });
        return createErrorResponse('Delivery could not be safely started', 503, { code: 'AUDIT_PERSISTENCE_FAILED' });
      }

      delivery = await invoiceRepository.claimDelivery(delivery._id);
      if (!delivery) return createErrorResponse('Delivery is already in progress', 409, { code: 'DELIVERY_IN_PROGRESS' });

      await AuditService.logDurably({
        actorId: merchantId,
        action: 'invoice.delivery.attempted',
        entityType: 'invoice_delivery',
        entityId: delivery._id.toString(),
        metadata: { invoiceId: invoice._id.toString(), status: 'sending', attemptCount: delivery.attemptCount },
      });

      const snapshot = invoice.issuedSnapshot || invoice.snapshot || this.createLegacySnapshot(invoice);
      const frozenInvoice = invoice.issuedSnapshot
        ? invoice
        : await invoiceRepository.freezeIssuedSnapshot(invoice._id, merchantId, snapshot, invoice.snapshot);
      if (!frozenInvoice) {
        delivery = await invoiceRepository.updateDelivery(delivery._id, merchantId, {
          status: 'failed',
          lastErrorCode: 'INVOICE_SNAPSHOT_CONFLICT',
          lastErrorMessage: 'Invoice snapshot could not be frozen for delivery',
        });
        return createErrorResponse('Invoice could not be frozen for delivery', 409, { code: 'INVOICE_SNAPSHOT_CONFLICT' });
      }

      const pdfResult = await this.generatePdf(paymentId, user);
      if (!pdfResult.success) {
        delivery = await invoiceRepository.updateDelivery(delivery._id, merchantId, {
          status: 'failed', lastErrorCode: 'PDF_GENERATION_FAILED', lastErrorMessage: 'Invoice PDF generation failed',
        });
        await AuditService.logDurably({
          actorId: merchantId,
          action: 'invoice.delivery.failed',
          entityType: 'invoice_delivery',
          entityId: delivery._id.toString(),
          metadata: { invoiceId: invoice._id.toString(), status: 'failed', errorCode: 'PDF_GENERATION_FAILED' },
        });
        return createErrorResponse('Invoice PDF generation failed', 502, { code: 'PDF_GENERATION_FAILED', retryableWithSameKey: false });
      }
      pdfPath = pdfResult.data.pdfPath;

      const nodemailer = require('nodemailer');
      const config = require('../config/config');
      const transporter = nodemailer.createTransport({
        service: config.email.service,
        auth: { user: config.email.user, pass: config.email.pass },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
      });
      const baseUrl = String(config.security.frontendUrl).replace(/\/$/, '');
      const recipient = snapshot.customer.email;
      const mailResult = await transporter.sendMail({
        from: config.email.from,
        to: recipient,
        subject: `Invoice number ${invoice.number}`,
        text: `Pay your invoice here ${baseUrl}/payment/id/${paymentId}`,
        attachments: [{ filename: 'invoice.pdf', path: pdfPath, contentType: 'application/pdf' }],
      });
      const acceptedRecipients = (mailResult.accepted || []).map((address) => String(address).toLowerCase());
      if (!acceptedRecipients.includes(String(recipient).toLowerCase())) {
        const rejection = new Error('Provider did not accept the invoice recipient');
        rejection.code = 'PROVIDER_REJECTED_RECIPIENT';
        throw rejection;
      }
      providerAccepted = true;

      delivery = await invoiceRepository.updateDelivery(delivery._id, merchantId, {
        status: 'sent', providerMessageId: mailResult.messageId || null, acceptedAt: new Date(),
        lastErrorCode: null, lastErrorMessage: null,
      });
      await invoiceRepository.markIssued(invoice._id, merchantId, merchantId);
      try {
        await AuditService.logDurably({
          actorId: merchantId,
          action: 'invoice.delivery.accepted',
          entityType: 'invoice_delivery',
          entityId: delivery._id.toString(),
          metadata: { invoiceId: invoice._id.toString(), status: 'sent', providerMessageId: mailResult.messageId || null },
        });
      } catch (auditError) {
        Logger.error('Invoice delivery acceptance audit failed', { deliveryId: delivery._id, error: auditError.message });
      }
      return createSuccessResponse({ delivery: this.deliveryDto(delivery) }, 'Invoice email accepted by provider');
    } catch (error) {
      if (providerAccepted) {
        Logger.error('Provider accepted invoice email but final state update failed', {
          paymentId, deliveryId: delivery ? delivery._id : null, error: error.message,
        });
        return createErrorResponse('Provider accepted the email; delivery confirmation is pending', 503, {
          code: 'DELIVERY_CONFIRMATION_PENDING', delivery: delivery ? this.deliveryDto(delivery) : null,
        });
      }

      Logger.error('Invoice email sending failed', { error: error.message, paymentId, deliveryId: delivery ? delivery._id : null });
      const errorCode = String(error.code || 'EMAIL_PROVIDER_ERROR').slice(0, 80);
      if (delivery) {
        const ambiguousCodes = new Set(['ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'ECONNRESET', 'EPIPE', 'ECONNABORTED']);
        const outcomeUnknown = ambiguousCodes.has(errorCode);
        const deliveryStatus = outcomeUnknown ? 'outcome_unknown' : 'failed';
        delivery = await invoiceRepository.updateDelivery(delivery._id, user._id, {
          status: deliveryStatus,
          lastErrorCode: outcomeUnknown ? 'DELIVERY_OUTCOME_UNKNOWN' : errorCode,
          lastErrorMessage: outcomeUnknown
            ? 'Provider outcome is unknown; verify provider logs before retrying'
            : 'Email provider failed to accept the invoice',
        });
        try {
        if (delivery) {
          await AuditService.logDurably({
            actorId: user._id,
            action: 'invoice.delivery.failed',
            entityType: 'invoice_delivery',
            entityId: delivery._id.toString(),
            metadata: { invoiceId: delivery.invoiceId.toString(), status: deliveryStatus, errorCode },
          });
        }
        } catch (auditError) {
          Logger.error('Invoice delivery failure audit failed', { deliveryId: delivery._id, error: auditError.message });
        }
      }
      if (['ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'ECONNRESET', 'EPIPE', 'ECONNABORTED'].includes(errorCode)) {
        return createErrorResponse('Provider outcome is unknown; check delivery status before retrying', 503, {
          code: 'DELIVERY_OUTCOME_UNKNOWN', retryableWithSameKey: false, manualConfirmationRequired: true,
        });
      }
      return createErrorResponse('Invoice delivery failed', 502, { code: errorCode, retryableWithSameKey: false });
    } finally {
      if (pdfPath) {
        try {
          await storage.cleanupFile(pdfPath);
        } catch (cleanupError) {
          Logger.warn('Temporary invoice PDF cleanup failed', { error: cleanupError.message });
        }
      }
    }
  }
}

module.exports = InvoiceService;
