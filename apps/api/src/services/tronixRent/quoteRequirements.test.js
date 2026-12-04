const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeTronixQuoteRequirements } = require('./quoteRequirements');

test('raises a positive Energy shortfall to the TronixRent minimum', () => {
  assert.deepEqual(normalizeTronixQuoteRequirements(28695, 345), {
    energyAmount: 64000,
    bandwidthAmount: 345
  });
});

test('does not buy Energy for a bandwidth-only request', () => {
  assert.deepEqual(normalizeTronixQuoteRequirements(0, 345), {
    energyAmount: 0,
    bandwidthAmount: 345
  });
});

test('does not reduce a larger Energy requirement', () => {
  assert.deepEqual(normalizeTronixQuoteRequirements(76157, 0), {
    energyAmount: 76157,
    bandwidthAmount: 0
  });
});
