import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { TronWeb } from 'tronweb';
import * as drafts from '../swap/relay-drafts.ts';
import * as fees from './operation-fee.ts';

const wallet = 'TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HC';
const paymentAddress = 'TCo75zcxTuWn5nnFqZUeK5socdVnG11f2T';
const now = Date.parse('2026-12-13T12:00:00Z');
const prices = { energyPriceSun: 100, bandwidthPriceSun: 1000 };
const cases = [
  ['direct_buy', { callValueSun: 500_000 }],
  ['ambassador_registration', { slugHash: 'ab'.repeat(32) }],
  ['ambassador_withdraw', {}],
  ['liquidity_execute', {}],
];
const naturalPlan = (kind, intent) => ({
  id: 'a45d7eed-280a-4b20-8644-43801f82cb7d', wallet, kind, intent, ...prices,
  energy: 65_000, bandwidth: 350, feeLimitSun: 7_500_000, estimatedBurnSun: 6_850_000,
  burnBudgetSun: 6_850_000, paymentBurnSun: 0, feeBudgetSun: 7_850_000, expiresAt: now + 60_000, quote: null,
});
const quote = {
  wallet, mode: 'tronix', purpose: 'ambassador_registration', paymentAddress, amountSun: '1500000', amountTrx: '1.5',
  energyQuantity: 65_000, bandwidthQuantity: 0, orderId: 'ord_664f227e-af01-4334-aaf3-a67bf9a0ee1b',
  expiresAt: '2026-12-13T12:02:00.000Z',
};

function harness(plan) {
  const calls = [];
  const filename = new URL('./contract-relay-planner.ts', import.meta.url);
  let raw;
  try { raw = readFileSync(filename, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  assert.ok(raw, 'the mobile contract planner must exist');
  const source = ts.transpileModule(raw, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  class Clock extends Date { static now() { return now; } }
  vm.runInNewContext(source, {
    exports, Date: Clock, AbortController, setTimeout, clearTimeout,
    require: name => ({
      tronweb: { TronWeb },
      '../../config/tron': { FOURTEEN_API_BASE_URL: 'https://wallet.invalid' },
      '../swap/relay-drafts': drafts,
      './operation-fee': fees,
    })[name],
    fetch: async (url, options) => {
      calls.push({ url, method: options.method, body: JSON.parse(options.body) });
      return { ok: true, json: async () => ({ plan }) };
    },
  });
  return { ...exports, calls };
}

test('each prepared contract request contains only its typed intent and wallet', async () => {
  for (const [kind, intent] of cases) {
    const api = harness(naturalPlan(kind, intent));
    const plan = await api.prepareContractRelay(kind, wallet, intent, prices);
    assert.deepEqual(api.calls, [{ url: 'https://wallet.invalid/operation-relay/prepare', method: 'POST',
      body: { kind, wallet, intent, allowNetworkBandwidth: true, allowRentalFallback: true } }]);
    assert.deepEqual(JSON.parse(JSON.stringify(plan.intent)), intent);
    assert.equal(plan.kind, kind);
    assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.intent));
  }
});

test('the monitor kind tuple is immutable and covers each supported contract exactly once', () => {
  const { CONTRACT_RELAY_KINDS } = harness(naturalPlan(...cases[0]));
  assert.deepEqual(Array.from(CONTRACT_RELAY_KINDS ?? []), cases.map(([kind]) => kind));
  assert.equal(Object.isFrozen(CONTRACT_RELAY_KINDS), true);
});

test('prepare rejects noncanonical intents locally and mismatched server echoes', async () => {
  const api = harness(naturalPlan(...cases[0]));
  for (const [kind, intent] of [
    ['other', {}], ['direct_buy', { callValueSun: '1' }], ['direct_buy', { callValueSun: 0 }],
    ['direct_buy', { callValueSun: 1.1 }], ['direct_buy', { callValueSun: 2 ** 53 }],
    ['direct_buy', { callValueSun: 1, pin: 'should-not-cross' }],
    ['ambassador_registration', { slugHash: '0x' + 'ab'.repeat(32) }],
    ['ambassador_registration', { slugHash: 'AB'.repeat(32) }],
    ['ambassador_registration', { slugHash: 'ab'.repeat(32) + '\n' }],
    ['ambassador_withdraw', { callValueSun: 1 }], ['liquidity_execute', []], ['liquidity_execute', null],
    ['liquidity_execute', new Date(0)], ['ambassador_withdraw', Object.create({ unexpected: 1 })],
  ]) await assert.rejects(api.prepareContractRelay(kind, wallet, intent, prices), /invalid/i);
  await assert.rejects(api.prepareContractRelay('direct_buy', 'bad-wallet', cases[0][1], prices), /invalid/i);
  assert.equal(api.calls.length, 0);
  for (const changed of [
    { intent: { callValueSun: 500_001 } }, { intent: { callValueSun: 500_000, pin: 'extra' } },
    { wallet: paymentAddress }, { kind: 'liquidity_execute' }, { expiresAt: now }, { bandwidth: 4097 },
    { energyPriceSun: 101 }, { bandwidthPriceSun: 1001 }, { feeBudgetSun: 7_400_000 }, { paymentBurnSun: 1 },
  ]) {
    const bad = harness({ ...naturalPlan(...cases[0]), ...changed });
    await assert.rejects(bad.prepareContractRelay('direct_buy', wallet, cases[0][1], prices), /invalid|expired/i);
    assert.equal(bad.calls.length, 1);
  }
});

test('fee review retains the approved contract plan and the purpose-bound rental caps', async () => {
  const [kind, intent] = cases[1];
  const response = { ...naturalPlan(kind, intent), quote, burnBudgetSun: 350_000,
    paymentBurnSun: 300_000, feeBudgetSun: 9_650_000 };
  const api = harness(response);
  const plan = await api.prepareContractRelay(kind, wallet, intent, prices);
  const review = api.contractRelayFeeReview(plan);
  assert.equal(review.contractRelayPlan, plan);
  assert.equal(review.operationId, plan.id);
  assert.equal(review.purpose, kind);
  assert.equal(review.feeSun, 2_150_000);
  assert.equal(review.maxFeeSun, 9_650_000);
  assert.equal(review.paymentSun, 300_000);
  assert.equal(review.burnEstimateSun, 6_850_000);
  assert.ok(Object.isFrozen(plan.quote));
  for (const changes of [
    { quote: { ...quote, purpose: 'send_transfer' } }, { quote: { ...quote, amountTrx: '1.6' } },
    { quote: { ...quote, paymentAddress: wallet } }, { burnBudgetSun: 350_001 },
  ]) {
    const bad = harness({ ...response, ...changes });
    await assert.rejects(bad.prepareContractRelay(kind, wallet, intent, prices), /invalid/i);
  }
});

test('contract review preserves the exact fallback at the combined total cap', async () => {
  const [kind, intent] = cases[1];
  const response = { ...naturalPlan(kind, intent), quote, burnBudgetSun: 350_000,
    paymentBurnSun: 300_000, feeLimitSun: 400_000, feeBudgetSun: 2_200_000, rentalFallbackSun: 50_000 };
  const api = harness(response);
  const plan = await api.prepareContractRelay(kind, wallet, intent, prices);
  const fee = api.contractRelayFeeReview(plan);
  assert.equal(plan.rentalFallbackSun, 50_000);
  assert.equal(plan.burnBudgetSun, 350_000);
  assert.equal(fee.rentalFallbackSun, 50_000);
  assert.equal(fee.maxFeeSun, 2_200_000);
  assert.equal(fee.feeSun, 2_150_000);
  for (const changed of [
    { ...response, rentalFallbackSun: 50_001 },
    { ...response, feeBudgetSun: 9_650_000, rentalFallbackSun: 75_001 },
    { ...response, rentalFallbackSun: 0.5 },
    { ...naturalPlan(kind, intent), rentalFallbackSun: 1 },
  ]) await assert.rejects(harness(changed).prepareContractRelay(kind, wallet, intent, prices), /invalid/i);
});

test('a Bandwidth rental can reserve up to one execution transaction’s Bandwidth on top of 5%', async () => {
  const [kind, intent] = cases[1];
  const response = { ...naturalPlan(kind, intent), quote: { ...quote, bandwidthQuantity: 350 },
    burnBudgetSun: 0, paymentBurnSun: 300_000, feeBudgetSun: 9_650_000, rentalFallbackSun: 425_000 };
  const api = harness(response);
  const plan = await api.prepareContractRelay(kind, wallet, intent, prices);
  assert.equal(api.captureContractRelayPlan(plan, wallet).rentalFallbackSun, 425_000);
  await assert.rejects(harness({ ...response, rentalFallbackSun: 425_001 })
    .prepareContractRelay(kind, wallet, intent, prices), /invalid/i);
});
