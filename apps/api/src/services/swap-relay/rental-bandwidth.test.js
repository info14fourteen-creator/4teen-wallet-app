const test = require('node:test');
const assert = require('node:assert/strict');
const { paymentBandwidthSizes, projectRentalBandwidth, legacyRentalBandwidth, quoteRentalWithPaymentBandwidth } = require('./rental-bandwidth');

const owner = 'TL4njPqwbSisctdtjMCRwW8vz7QacKoz4m';
const payee = 'TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT';
const time = 1797242710000;

test('sizes a native rental payment from the actual wire format, including its amount suffix', () => {
  assert.deepEqual(paymentBandwidthSizes({ owner, payee, time, minimumSun: 2_440_000, maximumSun: 2_539_999 }), [268]);
  const crossing = paymentBandwidthSizes({ owner, payee, time, minimumSun: 2_090_000, maximumSun: 2_189_999 });
  assert.deepEqual(crossing, [267, 268]);
});

test('sizes the rental for Approve and Swap after debiting the payment from the original quota', () => {
  assert.deepEqual(projectRentalBandwidth({ staked: 349, free: 0 }, [345, 500], [268]), {
    requiredBandwidth: 764, paymentBandwidth: 268, paymentBurnBytes: 0,
  });
});

test('does not add free and delegated quota to cover a single transaction', () => {
  assert.equal(projectRentalBandwidth({ staked: 349, free: 550 }, [345, 500], [268]).requiredBandwidth, 264);
});

test('legacy correction adds only possible extra consumption and compensates a lost free bucket', () => {
  assert.equal(legacyRentalBandwidth(496, { staked: 349, free: 0 }, [268]), 764);
  assert.equal(legacyRentalBandwidth(0, { staked: 0, free: 349 }, [268]), 349);
  assert.equal(legacyRentalBandwidth(680, { staked: 400, free: 600 }, [268]), 680);
  assert.equal(legacyRentalBandwidth(680, { staked: 100, free: 100 }, [268]), 680);
});

test('the old Swap quote is replaced before review when the payment fits the 349-unit bucket', async () => {
  const requested = [];
  const result = await quoteRentalWithPaymentBandwidth({
    wallet: owner, payee, time, requiredEnergy: 65_000, requiredBandwidth: 496,
    pools: { staked: 349, free: 0 },
    quote: async input => {
      requested.push(input.requiredBandwidth);
      return { quoteId: `offer-${input.requiredBandwidth}`, amountSun: '2440000', bandwidthAmount: input.requiredBandwidth };
    },
  });
  assert.deepEqual(requested, [496, 764]);
  assert.equal(result.offer.quoteId, 'offer-764');
  assert.equal(result.paymentBandwidth, 268);
});
