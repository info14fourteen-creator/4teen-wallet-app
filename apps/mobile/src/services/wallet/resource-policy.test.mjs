import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load() {
  const module = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL('./resource-policy.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports });
  return module.exports.chooseWalletResourceRoute;
}

test('own resources do not require a rental or burn', () => {
  assert.equal(load()({ energyShortfall: 0, bandwidthShortfall: 0, quoteKind: 'blocked', canCoverBurn: false }), 'own');
});

test('any shortage takes the TronixRent route when a quote is ready', () => {
  const choose = load();
  assert.equal(choose({ energyShortfall: 1, bandwidthShortfall: 0, quoteKind: 'ready', canCoverBurn: true }), 'rent');
  assert.equal(choose({ energyShortfall: 0, bandwidthShortfall: 1, quoteKind: 'ready', canCoverBurn: true }), 'rent');
});

test('burn is offered only for a pre-payment outage with enough TRX', () => {
  const choose = load();
  assert.equal(choose({ energyShortfall: 1, bandwidthShortfall: 0, quoteKind: 'outage', canCoverBurn: true }), 'burn');
  assert.equal(choose({ energyShortfall: 1, bandwidthShortfall: 0, quoteKind: 'blocked', canCoverBurn: true }), 'block');
  assert.equal(choose({ energyShortfall: 1, bandwidthShortfall: 0, quoteKind: 'outage', canCoverBurn: false }), 'block');
  assert.equal(choose({ energyShortfall: 1, bandwidthShortfall: 0, quoteKind: 'outage', canCoverBurn: true, pendingRental: true }), 'block');
});
