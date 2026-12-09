const hasCompleteSnapshot = (invoice) => {
  const snapshot = invoice.issuedSnapshot || invoice.snapshot;
  const amount = (value) => typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value);
  if (!snapshot || typeof snapshot.currency !== 'string' || !/^[A-Z]{3}$/.test(snapshot.currency)
    || !Number.isInteger(snapshot.currencyPrecision) || snapshot.currencyPrecision < 0 || snapshot.currencyPrecision > 4
    || !snapshot.customer || typeof snapshot.customer.name !== 'string' || !snapshot.customer.name
    || !Array.isArray(snapshot.items) || !Array.isArray(invoice.items)
    || snapshot.items.length !== invoice.items.length || !snapshot.items.length
    || !snapshot.totals
    || !['subtotal', 'discount', 'taxableSubtotal', 'tax', 'total'].every((key) => amount(snapshot.totals[key]))) {
    return false;
  }
  return snapshot.items.every((line) => line && typeof line.name === 'string' && line.name
    && Number.isInteger(line.quantity) && line.quantity >= 0
    && Number.isInteger(line.taxRateBps) && line.taxRateBps >= 0 && line.taxRateBps <= 10000
    && ['unitPrice', 'subtotal', 'discount', 'taxableAmount', 'taxAmount', 'total'].every((key) => amount(line[key])));
};

const invoiceReferencesAreAccessible = (invoice, merchantId) => {
  if (!invoice || !Array.isArray(invoice.items)) return false;
  const complete = hasCompleteSnapshot(invoice);
  const ownedOrMissingWithSnapshot = (reference) => reference
    ? String(reference.merchant) === String(merchantId)
    : complete;
  return ownedOrMissingWithSnapshot(invoice.customer)
    && invoice.items.every((line) => ownedOrMissingWithSnapshot(line.item));
};

module.exports = { invoiceReferencesAreAccessible };
