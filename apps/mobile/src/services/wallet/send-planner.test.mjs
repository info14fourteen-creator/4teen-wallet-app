import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { TronWeb } from 'tronweb';
import * as fees from './operation-fee.ts';

const wallet = 'TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HC';
const token = 'TDvSsdrNM5eeXNL3czpa6AxLDHZA9nwe9K';
const recipient = 'TKTX96CBxr5kvhjsDHcqoiPWZageGxoTW3';
const paymentAddress = 'TCo75zcxTuWn5nnFqZUeK5socdVnG11f2T';
const now = Date.parse('2026-12-13T12:00:00.000Z');
const amountRaw = '9007199254740993';
const review = {
  wallet: { id: 'wallet-1', address: wallet, kind: 'private-key' },
  requestedTokenId: token,
  token: { tokenId: token, amountRaw, amount: '9007199254.740993', decimals: 6, isNative: false },
  resources: { energyPriceSun: 100, bandwidthPriceSun: 1000 },
  recipientAddress: recipient,
};
const plan = {
  id: 'a45d7eed-280a-4b20-8644-43801f82cb7d', kind: 'send_transfer', wallet, token, recipient, amountRaw,
  energy: 65000, bandwidth: 350, energyPriceSun: 100, bandwidthPriceSun: 1000,
  feeLimitSun: 7500000, estimatedBurnSun: 6850000, burnBudgetSun: 6850000,
  paymentBurnSun: 0, feeBudgetSun: 7850000, expiresAt: now + 60_000, quote: null,
};
const quote = {
  purpose: 'send_transfer', mode: 'tronix', wallet, paymentAddress, amountSun: '1500000', amountTrx: '1.5',
  energyQuantity: 65000, bandwidthQuantity: 350, orderId: 'ord_664f227e-af01-4334-aaf3-a67bf9a0ee1b',
  expiresAt: '2026-12-13T12:02:00.000Z',
};
const rentalPlan = { ...plan, quote, burnBudgetSun: 0, paymentBurnSun: 300_000, feeBudgetSun: 9_650_000 };

function load(result = plan, { ok = true } = {}) {
  const calls = [];
  const module = { exports: {} };
  const filename = new URL('./send-planner.ts', import.meta.url);
  const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const require = name => {
    if (name === 'tronweb') return { TronWeb };
    if (name === '../../config/tron') return { FOURTEEN_API_BASE_URL: 'https://wallet.invalid' };
    if (name === './operation-fee') return fees;
    throw new Error(`Unexpected dependency: ${name}`);
  };
  class Clock extends Date { static now() { return now; } }
  vm.runInNewContext(source, {
    module, exports: module.exports, require, Date: Clock, AbortController, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok, json: async () => ({ plan: result }) };
    },
  });
  return { ...module.exports, calls };
}

test('one prepare request uses the exact reviewed TRC-20 intent, including a raw amount above JS integer precision', async () => {
  const api = load();
  const prepared = await api.prepareTokenSend(review);
  assert.equal(api.calls.length, 1);
  const [{ url, options }] = api.calls;
  assert.equal(url, 'https://wallet.invalid/operation-relay/prepare');
  assert.equal(options.method, 'POST');
  assert.deepEqual(JSON.parse(options.body), { kind: 'send_transfer', wallet, token, recipient, amountRaw,
    allowNetworkBandwidth: true, allowRentalFallback: true });
  assert.equal(prepared.plan.feeBudgetSun, 7850000);
  assert.equal(prepared.plan.amountRaw, amountRaw);
  assert.equal(prepared.plan.quote, null);
});

test('a relay plan without a rental quote is accepted and normalized to null', async () => {
  const { quote: _quote, ...direct } = plan;
  assert.equal((await load(direct).prepareTokenSend(review)).plan.quote, null);
});

test('a rental review uses the one server quote and shows its amount, payment burn and ceiling', async () => {
  const api = load(rentalPlan);
  const prepared = await api.prepareTokenSend(review);
  assert.equal(api.calls.length, 1);
  assert.equal(prepared.plan.quote.orderId, quote.orderId);
  assert.equal(Object.isFrozen(prepared.plan.quote), true);
  const fee = api.tokenSendFeeReview(prepared.plan);
  assert.equal(fee.feeSun, 1_800_000);
  assert.equal(fee.maxFeeSun, 9_650_000);
  assert.equal(fee.rentalFallbackSun, undefined);
});

test('a rental plan must use a relay-compatible order and cannot authorize extra execution burn', async () => {
  for (const changed of [
    { quote: { ...quote, orderId: '664f227e-af01-4334-aaf3-a67bf9a0ee1b' } },
    { burnBudgetSun: 1 },
    { quote: { ...quote, wallet: token } }, { quote: { ...quote, orderId: '' } },
    { quote: { ...quote, paymentAddress: wallet } },
    { quote: { ...quote, amountTrx: '1.500001' } },
    { quote: { ...quote, expiresAt: '2026-12-13T11:59:59.000Z' } },
  ]) {
    await assert.rejects(load({ ...rentalPlan, ...changed }).prepareTokenSend(review), /invalid|expired/i);
  }
});

test('review shows an explicitly capped Bandwidth network fee with Energy-only rental', async () => {
  const api = load({ ...rentalPlan, quote: { ...quote, bandwidthQuantity: 0 }, burnBudgetSun: 350_000 });
  const { plan: prepared } = await api.prepareTokenSend(review);
  assert.equal(api.tokenSendFeeReview(prepared).feeSun, 2_150_000);
  await assert.rejects(load({ ...rentalPlan, quote: { ...quote, bandwidthQuantity: 0 },
    burnBudgetSun: 350_001 }).prepareTokenSend(review), /invalid/i);
});

test('review preserves the optional rental fallback independently of ordinary Bandwidth burn', async () => {
  const api = load({ ...rentalPlan, quote: { ...quote, bandwidthQuantity: 0 },
    burnBudgetSun: 350_000, rentalFallbackSun: 75_000 });
  const prepared = await api.prepareTokenSend(review);
  assert.equal(prepared.plan.rentalFallbackSun, 75_000);
  assert.equal(prepared.plan.burnBudgetSun, 350_000);
  const fee = api.tokenSendFeeReview(prepared.plan);
  assert.equal(fee.feeSun, 2_150_000, 'fallback is not an estimated charge');
  assert.equal(fee.rentalFallbackSun, 75_000);
  assert.equal(fee.maxFeeSun, 9_650_000);
});

test('rejects fallback without a rental, above 5%, or above the total cap', async () => {
  for (const changed of [
    { ...plan, rentalFallbackSun: 1 },
    ...[0, -1, 0.5, '75000', null, 425_001].map(rentalFallbackSun => ({ ...rentalPlan, rentalFallbackSun })),
    { ...rentalPlan, quote: { ...quote, bandwidthQuantity: 0 }, rentalFallbackSun: 75_001 },
    { ...rentalPlan, feeLimitSun: 250_000, feeBudgetSun: 2_200_000,
      quote: { ...quote, bandwidthQuantity: 0 }, burnBudgetSun: 350_000, rentalFallbackSun: 50_001 },
  ]) await assert.rejects(load(changed).prepareTokenSend(review), /invalid/i);
});

test('combined rental can reserve one execution transaction’s Bandwidth, capped at 2 TRX', async () => {
  for (const [bandwidth, cap] of [[350, 425_000], [3000, 2_075_000]]) {
    const response = { ...rentalPlan, bandwidth };
    const { plan: prepared } = await load({ ...response, rentalFallbackSun: cap }).prepareTokenSend(review);
    assert.equal(prepared.rentalFallbackSun, cap);
    await assert.rejects(load({ ...response, rentalFallbackSun: cap + 1 }).prepareTokenSend(review), /invalid/i);
  }
});

test('rejects an invalid reviewed intent without calling prepare', async () => {
  const api = load();
  for (const changed of [
    { wallet: { ...review.wallet, address: '41'.padEnd(42, '0') } },
    { requestedTokenId: recipient },
    { recipientAddress: 'TKTX96CBxr5kvhjsDHcqoiPWZageGxoTW4' },
    ...['0', '-1', '+2', '001', '1e3', String(2n ** 256n)].map(raw => ({ token: { ...review.token, amountRaw: raw } })),
    { token: { ...review.token, amount: '9007199254.7409935' } },
    { token: { ...review.token, amount: '9007199254.740991' } },
    { token: { ...review.token, isNative: true } },
  ]) {
    await assert.rejects(api.prepareTokenSend({ ...review, ...changed }), /invalid/i);
  }
  assert.equal(api.calls.length, 0);
});

test('fails closed on an invalid or inconsistent server plan and does not try another price', async () => {
  const variants = [
    { kind: 'swap' }, { wallet: recipient }, { id: 'not-a-uuid' }, { expiresAt: now }, { expiresAt: '60' },
    { energy: Number.MAX_SAFE_INTEGER }, { bandwidth: -1 }, { bandwidth: 4097 }, { energyPriceSun: 0 }, { energyPriceSun: 200 },
    { bandwidthPriceSun: '1000' }, { bandwidthPriceSun: 2000 },
    { feeLimitSun: Infinity }, { feeLimitSun: 8_000_000 }, { estimatedBurnSun: 7_000_000 },
    { burnBudgetSun: 6_000_000 }, { paymentBurnSun: 1 }, { feeBudgetSun: 7_499_999 },
    { token: recipient }, { recipient: token }, { amountRaw: '1' }, { token: undefined }, { recipient: undefined }, { amountRaw: undefined },
  ];
  for (const changed of variants) {
    const api = load({ ...plan, ...changed });
    await assert.rejects(api.prepareTokenSend(review), /invalid|expired/i, JSON.stringify(changed));
    assert.equal(api.calls.length, 1);
  }
  const api = load(plan, { ok: false });
  await assert.rejects(api.prepareTokenSend(review), /calculate transaction fee/i);
  assert.equal(api.calls.length, 1);
});

test('the captured request cannot be signed for a different wallet, asset, recipient, or amount after approval', async () => {
  const api = load();
  const prepared = await api.prepareTokenSend(review);
  assert.equal(Object.isFrozen(prepared.intent), true);
  assert.equal(Object.isFrozen(prepared.plan), true);
  assert.doesNotThrow(() => api.assertApprovedTokenSend(review, prepared, now + 1));
  for (const changed of [
    { wallet: { ...review.wallet, id: 'wallet-2' } },
    { wallet: { ...review.wallet, address: recipient } },
    { recipientAddress: token },
    { requestedTokenId: recipient, token: { ...review.token, tokenId: recipient } },
    { token: { ...review.token, amountRaw: '2', amount: '0.000002' } },
  ]) {
    assert.throws(() => api.assertApprovedTokenSend({ ...review, ...changed }, prepared, now + 1), /changed/i);
  }
  assert.throws(() => api.assertApprovedTokenSend(review, prepared, plan.expiresAt), /expired/i);
});
