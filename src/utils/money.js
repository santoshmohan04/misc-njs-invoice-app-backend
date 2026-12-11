const mongoose = require('mongoose');

const getCurrencyPrecision = (currency) => {
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) {
    throw new Error('Currency must be a three-letter uppercase ISO code');
  }
  try {
    if (typeof Intl.supportedValuesOf === 'function'
      && !Intl.supportedValuesOf('currency').includes(currency)) {
      throw new Error(`Unsupported currency: ${currency}`);
    }
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  } catch (error) {
    throw new Error(`Unsupported currency: ${currency}`);
  }
};

const toMinorUnits = (value, precision, fieldName = 'amount') => {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`${fieldName} must be finite`);
  }
  const text = String(value ?? '').trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) {
    throw new Error(`${fieldName} must be a non-negative decimal amount`);
  }

  const whole = BigInt(match[1]);
  const fraction = match[2] || '';
  const scale = 10n ** BigInt(precision);
  const retained = (fraction.slice(0, precision).padEnd(precision, '0') || '0');
  let minor = whole * scale + BigInt(retained);
  if (fraction.length > precision && Number(fraction[precision]) >= 5) {
    minor += 1n;
  }
  return minor;
};

const fromMinorUnits = (minorUnits, precision) => {
  const amount = BigInt(minorUnits);
  const scale = 10n ** BigInt(precision);
  const whole = amount / scale;
  if (precision === 0) return whole.toString();
  const fraction = (amount % scale).toString().padStart(precision, '0');
  return `${whole}.${fraction}`;
};

const toDecimal128 = (amount) => mongoose.Types.Decimal128.fromString(String(amount));

const formatCurrency = (value, currency, precision) => {
  const amount = String(value);
  const match = /^(\d+)(?:\.(\d+))?$/.exec(amount);
  if (!match) throw new Error('Amount must be a non-negative decimal string');
  const whole = BigInt(match[1]);
  const fraction = (match[2] || '').padEnd(precision, '0').slice(0, precision);
  const numberFormatter = new Intl.NumberFormat('en-US', { useGrouping: true, maximumFractionDigits: 0 });
  const currencyParts = new Intl.NumberFormat('en-US', {
    style: 'currency', currency, minimumFractionDigits: precision, maximumFractionDigits: precision,
  }).formatToParts(0);
  const numberPart = (part) => ['integer', 'group', 'decimal', 'fraction'].includes(part.type);
  const firstNumberIndex = currencyParts.findIndex(numberPart);
  const lastNumberIndex = currencyParts.map(numberPart).lastIndexOf(true);
  const prefix = currencyParts.slice(0, firstNumberIndex).map((part) => part.value).join('');
  const suffix = currencyParts.slice(lastNumberIndex + 1).map((part) => part.value).join('');
  const decimal = currencyParts.find((part) => part.type === 'decimal')?.value || '.';
  const formatted = `${numberFormatter.format(whole)}${precision ? `${decimal}${fraction}` : ''}`;
  return `${prefix}${formatted}${suffix}`;
};

const allocateProportionally = (amount, weights, totalWeight) => {
  if (amount === 0n) return weights.map(() => 0n);
  if (totalWeight <= 0n) throw new Error('Cannot allocate a discount across a zero subtotal');

  const allocations = [];
  let allocated = 0n;
  for (let index = 0; index < weights.length; index += 1) {
    const numerator = amount * weights[index];
    const value = numerator / totalWeight;
    allocations.push({ index, value, remainder: numerator % totalWeight });
    allocated += value;
  }

  let remaining = amount - allocated;
  const order = [...allocations].sort((left, right) => {
    if (left.remainder === right.remainder) return left.index - right.index;
    return left.remainder > right.remainder ? -1 : 1;
  });
  for (let index = 0; remaining > 0n; index += 1, remaining -= 1n) {
    order[index].value += 1n;
  }

  const result = new Array(weights.length);
  for (const allocation of allocations) result[allocation.index] = allocation.value;
  return result;
};

const calculateInvoice = ({ lines, discount = '0', currency }) => {
  const precision = getCurrencyPrecision(currency);
  const calculatedLines = lines.map((line) => {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) {
      throw new Error('Invoice quantities must be positive integers');
    }
    const unitPriceMinor = toMinorUnits(line.item.price, precision, `Price for ${line.item.name}`);
    const quantity = BigInt(line.quantity);
    const grossMinor = unitPriceMinor * quantity;
    const taxRateBps = line.item.taxRateBps ?? 0;
    if (!Number.isInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 10000) throw new Error('Item tax rate must be between 0 and 10000 basis points');
    return { ...line, unitPriceMinor, grossMinor, taxRateBps };
  });

  const subtotalMinor = calculatedLines.reduce((sum, line) => sum + line.grossMinor, 0n);
  const discountMinor = toMinorUnits(discount, precision, 'discount');
  if (discountMinor > subtotalMinor) throw new Error('Discount cannot exceed the invoice subtotal');
  const allocatedDiscounts = subtotalMinor === 0n
    ? calculatedLines.map(() => 0n)
    : allocateProportionally(discountMinor, calculatedLines.map((line) => line.grossMinor), subtotalMinor);

  let taxableSubtotalMinor = 0n;
  let taxTotalMinor = 0n;
  const snapshotLines = calculatedLines.map((line, index) => {
    const lineDiscountMinor = allocatedDiscounts[index];
    const taxableMinor = line.grossMinor - lineDiscountMinor;
    const taxMinor = (taxableMinor * BigInt(line.taxRateBps) + 5000n) / 10000n;
    taxableSubtotalMinor += taxableMinor;
    taxTotalMinor += taxMinor;
    return {
      itemId: String(line.item._id),
      name: line.item.name,
      description: line.item.description || '',
      quantity: line.quantity,
      unitPrice: fromMinorUnits(line.unitPriceMinor, precision),
      subtotal: fromMinorUnits(line.grossMinor, precision),
      discount: fromMinorUnits(lineDiscountMinor, precision),
      taxableAmount: fromMinorUnits(taxableMinor, precision),
      taxRateBps: line.taxRateBps,
      taxAmount: fromMinorUnits(taxMinor, precision),
      total: fromMinorUnits(taxableMinor + taxMinor, precision),
    };
  });

  return {
    currency,
    currencyPrecision: precision,
    subtotalMinor,
    discountMinor,
    taxableSubtotalMinor,
    taxMinor: taxTotalMinor,
    totalMinor: taxableSubtotalMinor + taxTotalMinor,
    lines: snapshotLines,
    totals: {
      subtotal: fromMinorUnits(subtotalMinor, precision),
      discount: fromMinorUnits(discountMinor, precision),
      taxableSubtotal: fromMinorUnits(taxableSubtotalMinor, precision),
      tax: fromMinorUnits(taxTotalMinor, precision),
      total: fromMinorUnits(taxableSubtotalMinor + taxTotalMinor, precision),
    },
  };
};

module.exports = {
  getCurrencyPrecision,
  toMinorUnits,
  fromMinorUnits,
  toDecimal128,
  calculateInvoice,
  formatCurrency,
};
