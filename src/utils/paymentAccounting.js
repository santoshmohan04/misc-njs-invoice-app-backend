const completedPaymentAmount = (row) => {
  const field = (name) => row === '$' ? `$${name}` : `${row}.${name}`;
  return ({
  $cond: [
    { $eq: [field('status'), 'completed'] },
    { $toDecimal: { $cond: [
      { $gt: [{ $ifNull: [field('amount_paid'), 0] }, 0] },
      field('amount_paid'),
      { $ifNull: [field('amount'), 0] },
    ] } },
    { $toDecimal: '0' },
  ],
  });
};

const invoicePaymentTotal = () => ({
  $sum: { $map: {
    input: { $filter: { input: '$paymentRows', as: 'row', cond: { $eq: ['$$row.merchant', '$merchant'] } } },
    as: 'payment',
    in: completedPaymentAmount('$$payment'),
  } },
});

const outstanding = () => ({ $max: [{ $subtract: ['$total', '$collected'] }, { $toDecimal: '0' }] });

module.exports = { completedPaymentAmount, invoicePaymentTotal, outstanding };
