import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const wallet = 'test-wallet';
const quoteId = 'q_11111111-1111-1111-1111-111111111111';
const expiry = '2099-05-01T00:00:00Z';
function load(preview, order = {}) {
  const loaded = { exports: {} };
  const requested = [];
  const result = { quoteId, wallet, purpose: 'swap', mode: 'tronix', orderId: 'ord_test',
    expiresAt: expiry, rentalPeriodSeconds: 600, amountSun: '2900123', amountTrx: '2.900123',
    energyQuantity: 130000, bandwidthQuantity: 350, ...order };
  const deps = {
    '../energy-resale': { getManagedSwapRentalPreview: async () => preview,
      getEnergyResaleQuote: async input => { requested.push(input); return result; } },
    '../wallet/transfer-fee': { calculateTransferFeeSun: (_burn, quote) => Number(quote.amountSun) },
  };
  const script = ts.transpileModule(readFileSync(new URL('./swap-rental-pricing.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  vm.runInNewContext(script.outputText, {
    module: loaded, exports: loaded.exports, require: name => deps[name],
    fetch: () => { throw Error('Managed route must not consult public one-hour pricing'); },
  });
  return { ...loaded.exports, requested };
}
const preview = { quoteId, receiverAddress: wallet, expiresAt: expiry,
  energyAmount: 130000, bandwidthAmount: 350, amountSun: '2900000' };

test('the same managed ten-minute offer is used at preview and order creation', async () => {
  const client = load(preview);
  const price = await client.priceSwapRental(wallet, 130000, 340);
  assert.equal(price.amountSun, 2900000);
  assert.equal(price.previewQuoteId, quoteId);
  assert.equal(client.requested.length, 0);
  const order = await client.lockSwapRental(wallet, 130000, 340, price);
  assert.equal(order.rentalPeriodSeconds, 600);
  assert.equal(client.requested[0].metadata.previewQuoteId, quoteId);
});

test('an incomplete preview cannot proceed to payment', async () => {
  const client = load({ ...preview, bandwidthAmount: 339 });
  await assert.rejects(client.priceSwapRental(wallet, 130000, 340), /both resources/);
  assert.equal(client.requested.length, 0);
});

test('uses server-calculated payment Bandwidth and permits a real 15-minute locked route', async () => {
  const client = load({ ...preview, paymentBandwidth: 268, paymentBurnBytes: 0 }, { rentalPeriodSeconds: 900 });
  const price = await client.priceSwapRental(wallet, 130000, 340, [345, 500]);
  assert.equal(price.paymentBandwidth, 268);
  assert.equal(price.paymentBurnBytes, 0);
  assert.equal((await client.lockSwapRental(wallet, 130000, 340, price)).rentalPeriodSeconds, 900);
});

test('a different or unexpectedly more expensive order cannot proceed to payment', async () => {
  for (const order of [{ quoteId: 'q_other' }, { amountSun: '3000000', amountTrx: '3' }]) {
    const client = load(preview, order);
    const price = await client.priceSwapRental(wallet, 130000, 340);
    await assert.rejects(client.lockSwapRental(wallet, 130000, 340, price), /price changed/);
  }
});
