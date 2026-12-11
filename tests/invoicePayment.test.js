const mongoose = require('mongoose');
const { Invoice } = require('../models/invoice');
const { Payment } = require('../models/payment');
const invoiceRepository = require('../src/repositories/invoiceRepository');
const InvoiceService = require('../src/services/invoiceService');

describe('Invoice payment population', () => {
  test('returns the linked payment and null when no payment exists', async () => {
    const invoiceId = new mongoose.Types.ObjectId();
    const invoices = [
      Invoice.hydrate({ _id: invoiceId, number: 'INV-0001' }),
      Invoice.hydrate({ _id: new mongoose.Types.ObjectId(), number: 'INV-0002' }),
    ];
    const payment = Payment.hydrate({
      _id: new mongoose.Types.ObjectId(),
      invoice: invoiceId,
      status: 'pending',
      amount_paid: 0,
      amount_due: 10,
    });

    const find = Payment.find.bind(Payment);
    jest.spyOn(Payment, 'find').mockImplementation((...args) => {
      const query = find(...args);
      jest.spyOn(query, 'exec').mockResolvedValue([payment]);
      return query;
    });

    await Invoice.populate(invoices, { path: 'payment' });

    expect(invoices[0].toJSON().payment._id).toEqual(payment._id);
    expect(invoices[0].toJSON().payment.status).toBe('pending');
    expect(invoices[1].toJSON().payment).toBeNull();
  });
});

test('freezing requires the draft snapshot read by the sender and no prior issued snapshot', async () => {
  const snapshot = { totals: { total: '20.90' } };
  const findOneAndUpdate = jest.spyOn(Invoice, 'findOneAndUpdate').mockResolvedValue(null);
  await invoiceRepository.freezeIssuedSnapshot('invoice-id', 'merchant-id', snapshot, snapshot);
  expect(findOneAndUpdate).toHaveBeenCalledWith(
    expect.objectContaining({ snapshot, issuedSnapshot: { $exists: false } }),
    { $set: { issuedSnapshot: snapshot } },
    { new: true },
  );
});

describe('historical invoice retrieval', () => {
  const merchant = new mongoose.Types.ObjectId();
  const otherMerchant = new mongoose.Types.ObjectId();
  const invoiceId = new mongoose.Types.ObjectId();
  const paymentId = new mongoose.Types.ObjectId();
  const snapshot = {
    currency: 'USD', currencyPrecision: 2,
    customer: { name: 'Historical customer', email: 'old@example.test', addresses: [] },
    items: [{
      name: 'Historical item', description: 'Old description', quantity: 2, unitPrice: '10.00',
      subtotal: '20.00', discount: '1.00', taxableAmount: '19.00',
      taxRateBps: 1000, taxAmount: '1.90', total: '20.90',
    }],
    totals: { subtotal: '20.00', discount: '1.00', taxableSubtotal: '19.00', tax: '1.90', total: '20.90' },
  };
  const invoice = (customer, item, issuedSnapshot = snapshot) => ({
    _id: invoiceId, number: 'INV-000001', issued: new Date('2026-01-01'), due: new Date('2026-02-01'),
    customer, items: [{ item }], issuedSnapshot,
    toJSON() { return { _id: invoiceId, customer, items: this.items, issuedSnapshot: this.issuedSnapshot }; },
  });

  test('detail returns the historical snapshot when item and customer are deleted', async () => {
    const saved = invoice(null, null);
    const find = jest.spyOn(invoiceRepository, 'findDetailForMerchant').mockResolvedValue(saved);
    const result = await InvoiceService.getById(invoiceId, merchant);
    expect(find).toHaveBeenCalledWith(invoiceId, merchant);
    expect(result.success).toBe(true);
    expect(result.data.invoice.issuedSnapshot).toEqual(snapshot);
  });

  test('PDF lookup remains merchant scoped and tolerates deleted references with a complete snapshot', async () => {
    const saved = invoice(null, null);
    jest.spyOn(Payment, 'findOne').mockReturnValue({ select: jest.fn().mockResolvedValue({ invoice: invoiceId }) });
    const find = jest.spyOn(Invoice, 'findOne').mockReturnValue({ populate: jest.fn().mockResolvedValue(saved) });
    expect(await invoiceRepository.findForPdfGeneration(paymentId, merchant)).toBe(saved);
    expect(Payment.findOne).toHaveBeenCalledWith({ _id: paymentId, merchant });
    expect(find).toHaveBeenCalledWith({ _id: invoiceId, merchant });
  });

  test('generates the historical PDF after both references are deleted', async () => {
    const { EventEmitter } = require('events');
    const fs = require('fs');
    const storage = require('../src/config/storage');
    const stream = new EventEmitter();
    const texts = [];
    jest.spyOn(Payment, 'findOne').mockReturnValue({ select: jest.fn().mockResolvedValue({ invoice: invoiceId }) });
    jest.spyOn(Invoice, 'findOne').mockReturnValue({ populate: jest.fn().mockResolvedValue(invoice(null, null)) });
    jest.spyOn(storage, 'createTempPdfPath').mockResolvedValue('test.pdf');
    jest.spyOn(fs, 'createWriteStream').mockReturnValue(stream);
    jest.doMock('pdfkit', () => class {
      constructor() { this.y = 100; }
      pipe() { return this; }
      fontSize() { return this; }
      text(value) { texts.push(value); return this; }
      moveDown() { return this; }
      addPage() { return this; }
      end() { process.nextTick(() => stream.emit('finish')); }
    });
    const result = await InvoiceService.generatePdf(paymentId, { _id: merchant });
    expect(result.success).toBe(true);
    expect(texts).toContain('Historical customer');
    expect(texts).toContain('Historical item - Old description');
    expect(texts).toContain('Total: $20.90');
    jest.dontMock('pdfkit');
  });

  test('rejects cross-merchant references and missing references with incomplete snapshots', async () => {
    const find = jest.spyOn(invoiceRepository, 'findDetailForMerchant');
    for (const saved of [
      invoice({ merchant: otherMerchant }, null),
      invoice(null, { merchant: otherMerchant }),
      invoice(null, null, { ...snapshot, totals: { total: '20.90' } }),
      invoice(null, null, null),
    ]) {
      find.mockResolvedValue(saved);
      expect((await InvoiceService.getById(invoiceId, merchant)).statusCode).toBe(404);
    }
    find.mockResolvedValue(null);
    expect((await InvoiceService.getById(invoiceId, otherMerchant)).statusCode).toBe(404);
  });

  test('updated customer and item records cannot replace snapshot data', async () => {
    const saved = invoice({ merchant, name: 'New customer' }, { merchant, name: 'New item' });
    jest.spyOn(invoiceRepository, 'findDetailForMerchant').mockResolvedValue(saved);
    const result = await InvoiceService.getById(invoiceId, merchant);
    expect(result.data.invoice.issuedSnapshot.customer.name).toBe('Historical customer');
    expect(result.data.invoice.issuedSnapshot.items[0].unitPrice).toBe('10.00');
    expect(result.data.invoice.issuedSnapshot.totals.total).toBe('20.90');
  });

  test('legacy invoices remain readable when their references are owned', async () => {
    jest.spyOn(invoiceRepository, 'findDetailForMerchant').mockResolvedValue(
      invoice({ merchant }, { merchant }, null),
    );
    expect((await InvoiceService.getById(invoiceId, merchant)).success).toBe(true);
  });
});
