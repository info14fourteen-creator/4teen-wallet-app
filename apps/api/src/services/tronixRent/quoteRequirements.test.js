const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeTronixQuoteRequirements, resolveWalletResourceRequirement } = require('./quoteRequirements');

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

test('explicit zero keeps an Ambassador registration Bandwidth-only', () => {
  const energy = resolveWalletResourceRequirement(0, undefined, 100000);
  assert.equal(energy, 0);
  assert.deepEqual(normalizeTronixQuoteRequirements(energy, 345), { energyAmount: 0, bandwidthAmount: 345 });
  assert.equal(resolveWalletResourceRequirement(undefined, undefined, 100000), 100000);
  assert.equal(resolveWalletResourceRequirement(undefined, 0, 100000), 0);
  assert.throws(() => resolveWalletResourceRequirement('-1', undefined, 100000), { status: 400 });
});
