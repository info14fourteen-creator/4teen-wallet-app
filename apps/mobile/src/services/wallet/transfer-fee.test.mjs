import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load() {
  const module = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL('./transfer-fee.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports });
  return module.exports;
}
test('one fee includes the full rental price and its network payment cost, not the avoided burn', () => {
  const { calculateTransferFeeSun } = load();
  assert.equal(calculateTransferFeeSun(14000000, { amountSun: '5000000' }, 268000), 5268000);
});
test('no rental uses only the transfer network estimate', () => {
  assert.equal(load().calculateTransferFeeSun(0, null, 0), 0);
});
test('displayed SUN price must match the actual TRX payment', () => {
  assert.throws(() => load().calculateTransferFeeSun(0, { amountSun: '5000000', amountTrx: '6' }, 0));
});
test('missing payment estimate and invalid monetary values never produce a confirmable fee', () => {
  const { calculateTransferFeeSun } = load();
  for (const amountSun of ['', '-1', 'x', '999999999999999999999']) {
    assert.throws(() => calculateTransferFeeSun(0, { amountSun }, 0));
  }
  assert.throws(() => calculateTransferFeeSun(0, { amountSun: '5' }, undefined));
});

test('one missing Energy unit never triggers the 64,000-unit package', () => {
  const { practicalTransferRental } = load();
  const input = { energyShortfall: 1, energyPriceSun: 100, estimatedBandwidth: 339,
    bandwidthShortfall: 339, bandwidthStakedAvailable: 0 };
  assert.equal(practicalTransferRental(input).energy, 0);
  assert.equal(practicalTransferRental(input).uncoveredEnergySun, 100);
  assert.equal(practicalTransferRental(input).bandwidth, 339);
  assert.equal(practicalTransferRental({ ...input, energyShortfall: 20_000 }).energy, 20_000);
  assert.equal(practicalTransferRental({ ...input, bandwidthShortfall: 0 }).bandwidth, 0);
});

test('a prior paid transfer is not a quote for a different recipient', () => {
  const { matchesSavedTransferIntent } = load();
  const current = { tokenId: 'usdt', recipient: 'recipient-A', amountRaw: '5000000' };
  assert.equal(matchesSavedTransferIntent('["send","usdt","recipient-A","5000000"]', current), true);
  assert.equal(matchesSavedTransferIntent('["send","usdt","recipient-B","5000000"]', current), false);
  assert.equal(matchesSavedTransferIntent('["send","usdt","recipient-A","1000000"]', current), false);
  assert.equal(matchesSavedTransferIntent('bad journal', current), false);
  assert.equal(matchesSavedTransferIntent('["send","usdt","recipient-A","5000000"]', { ...current, amountRaw: '5880000' }), false);
});

test('a partial rental is releasable only when the broker explicitly stopped it and verifies the exact payment', () => {
  const { canDetachTransferRental } = load();
  const hash = 'a'.repeat(64);
  const order = { orderId: 'prior-order', receiverAddress: 'wallet', paymentAddress: 'operator',
    paymentAmountSun: '4766791', paymentTxHash: hash, paymentStatus: 'confirmed', fulfillmentStatus: 'partial' };
  const quote = { orderId: 'prior-order', wallet: 'wallet', paymentAddress: 'operator', amountSun: '4766791' };
  assert.equal(canDetachTransferRental(quote, order, hash), false);
  assert.equal(canDetachTransferRental(quote, { ...order, fulfillmentPaused: true }, hash), true);
  assert.equal(canDetachTransferRental(quote, { ...order, fulfillmentPaused: true, paymentTxHash: 'b'.repeat(64) }, hash), false);
  assert.equal(canDetachTransferRental(quote, { ...order, fulfillmentPaused: true, receiverAddress: 'other' }, hash), false);
  assert.equal(canDetachTransferRental(quote, { ...order, fulfillmentPaused: true }, null), false);
  assert.equal(canDetachTransferRental(quote, { ...order, paymentTxHash: null, paymentStatus: 'expired', fulfillmentStatus: 'created' }, null), true);
  assert.equal(canDetachTransferRental(quote, { ...order, paymentTxHash: null, paymentStatus: 'unpaid' }, null), false);
  const failed = { ...order, paymentStatus: 'failed', fulfillmentStatus: 'failed' };
  assert.equal(canDetachTransferRental(quote, failed, hash), false);
  assert.equal(canDetachTransferRental(quote, { ...failed, paymentFinality: 'payment_absent_provider_review' }, hash), false);
  assert.equal(canDetachTransferRental(quote, { ...failed, paymentFinality: 'payment_absent' }, hash), true);
  assert.equal(canDetachTransferRental(quote, { ...failed, paymentFinality: 'payment_absent', paymentTxHash: 'b'.repeat(64) }, hash), false);
});

test('the rental payment and the final send share the same bandwidth, not two fresh quotas', () => {
  const { bandwidthRentalAfterPayment } = load();
  const args = { transferBytes: 345, paymentBytes: 268, free: 419, staked: 0 };
  assert.equal(bandwidthRentalAfterPayment(args), 345);
  assert.equal(bandwidthRentalAfterPayment({ ...args, free: 613 }), 0);
  assert.equal(bandwidthRentalAfterPayment({ ...args, staked: 500, free: 150 }), 113);
  assert.equal(bandwidthRentalAfterPayment({ ...args, free: 100 }), 345);
});
