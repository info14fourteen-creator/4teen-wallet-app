import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const module = { exports: {} };
const code = ts.transpileModule(readFileSync(new URL('./contract-resource-guard.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
vm.runInNewContext(code, { module, exports: module.exports });
const { assertFreshContractResources, assertFreshMultiActionResources, assertLiveContractResources, assertLiveMultiActionResources } = module.exports;

test('contract action rejects a changed signing wallet', () => {
  assert.throws(() => assertFreshContractResources('wallet-a', {
    wallet: { address: 'wallet-b' },
    resources: { energyShortfall: 0, bandwidthShortfall: 0 },
  }), /wallet changed/);
});

test('contract action rejects either Energy or Bandwidth shortfall', () => {
  for (const resources of [
    { energyShortfall: 1, bandwidthShortfall: 0 },
    { energyShortfall: 0, bandwidthShortfall: 1 },
  ]) {
    assert.throws(() => assertFreshContractResources('wallet-a', {
      wallet: { address: 'wallet-a' }, resources,
    }), /Resources are not ready/);
  }
});

test('network burn requires explicit outage approval and enough TRX', () => {
  const review = { wallet: { address: 'wallet-a' },
    resources: { energyShortfall: 1, bandwidthShortfall: 0, estimatedBurnSun: 900_000 },
    trxCoverage: { canCoverBurn: true } };
  assert.throws(() => assertFreshContractResources('wallet-a', review), /Resources are not ready/);
  assert.doesNotThrow(() => assertFreshContractResources('wallet-a', review, { allowBurnFallback: true, maxNetworkBurnSun: 900_000 }));
  assert.throws(() => assertFreshContractResources('wallet-a', review,
    { allowBurnFallback: true, maxNetworkBurnSun: 899_999 }), /Network fee changed/);
  assert.throws(() => assertFreshContractResources('wallet-a', {
    ...review, trxCoverage: { canCoverBurn: false },
  }, { allowBurnFallback: true }), /Not enough TRX/);
});

test('contract action continues only when both resources are ready', () => {
  assert.doesNotThrow(() => assertFreshContractResources('wallet-a', {
    wallet: { address: 'wallet-a' },
    resources: { energyShortfall: 0, bandwidthShortfall: 0 },
  }));
});

test('contract action rejects insufficient TRX for its value after rental', () => {
  assert.throws(() => assertFreshContractResources('wallet-a', {
    wallet: { address: 'wallet-a' },
    resources: { energyShortfall: 0, bandwidthShortfall: 0 },
    trxCoverage: { canCoverBurn: false },
  }), /Not enough TRX/);
});

test('multi-action contract checks combined consumption against one resource balance', () => {
  const steps = [
    { estimatedEnergy: 50, estimatedBandwidth: 100, availableEnergy: 70, availableBandwidth: 150 },
    { estimatedEnergy: 40, estimatedBandwidth: 100, availableEnergy: 70, availableBandwidth: 150 },
  ];
  assert.throws(() => assertFreshMultiActionResources('wallet-a', 'wallet-a', steps), /Resources are not ready/);
  assert.doesNotThrow(() => assertFreshMultiActionResources('wallet-a', 'wallet-a', [steps[1]]));
});

test('final contract check ignores a stale cached shortfall and forces a live resource read', async () => {
  let force = false;
  let strict = false;
  await assert.rejects(assertLiveContractResources('wallet-a', {
    wallet: { address: 'wallet-a' },
    resources: { estimatedEnergy: 100, estimatedBandwidth: 200, energyShortfall: 0, bandwidthShortfall: 0 },
  }, async (_wallet, options) => {
    force = options.force;
    strict = options.strict;
    return { energyLimit: 100, energyUsed: 1, bandwidthLimit: 200, bandwidthUsed: 0 };
  }), /Resources are not ready/);
  assert.equal(force, true);
  assert.equal(strict, true);
});

test('live shortage can burn only with explicit fallback approval', async () => {
  const review = { wallet: { address: 'wallet-a' },
    resources: { estimatedEnergy: 100, estimatedBandwidth: 200, energyShortfall: 0, bandwidthShortfall: 0, estimatedBurnSun: 1_000_000 },
    trxCoverage: { canCoverBurn: true } };
  const read = async () => ({ energyLimit: 0, energyUsed: 0, bandwidthLimit: 0, bandwidthUsed: 0 });
  await assert.rejects(assertLiveContractResources('wallet-a', review, read), /Resources are not ready/);
  await assert.doesNotReject(assertLiveContractResources('wallet-a', review, read,
    { allowBurnFallback: true, maxNetworkBurnSun: 1_000_000 }));
});

test('swap approval and swap share one forced live resource balance', async () => {
  let force = false;
  let strict = false;
  await assert.rejects(assertLiveMultiActionResources('wallet-a', 'wallet-a', [
    { estimatedEnergy: 50, estimatedBandwidth: 100 },
    { estimatedEnergy: 40, estimatedBandwidth: 100 },
  ], async (_wallet, options) => {
    force = options.force;
    strict = options.strict;
    return { energyLimit: 80, energyUsed: 0, bandwidthLimit: 200, bandwidthUsed: 0 };
  }), /Resources are not ready/);
  assert.equal(force, true);
  assert.equal(strict, true);
});
