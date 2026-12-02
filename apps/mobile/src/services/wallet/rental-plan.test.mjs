import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const module = { exports: {} };
const source = readFileSync(new URL('./rental-plan.ts', import.meta.url), 'utf8');
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { module, exports: module.exports });
const { planRental } = module.exports;

test('existing bandwidth offsets final transfer and fee payment, without buying full estimate', () => {
  const plan = planRental({ estimatedEnergy: 65000, estimatedBandwidth: 350,
    availableEnergy: 0, availableBandwidth: 300, paymentBandwidth: 400 });
  assert.equal(plan.requiredEnergy, 65000);
  assert.equal(plan.requiredBandwidth, 450);
});

test('energy shortage still reserves bandwidth for rental payment', () => {
  const plan = planRental({ estimatedEnergy: 65000, estimatedBandwidth: 350,
    availableEnergy: 0, availableBandwidth: 500, paymentBandwidth: 400 });
  assert.equal(plan.requiredEnergy, 65000);
  assert.equal(plan.requiredBandwidth, 250);
});

test('sufficient resources do not trigger a paid rental', () => {
  const plan = planRental({ estimatedEnergy: 65000, estimatedBandwidth: 350,
    availableEnergy: 65000, availableBandwidth: 500, paymentBandwidth: 400 });
  assert.equal(plan.needsRental, false);
  assert.equal(plan.requiredBandwidth, 0);
});

test('multi-action flow counts resources once against the available balance', () => {
  const plan = planRental({ estimatedEnergy: 90000, estimatedBandwidth: 700,
    availableEnergy: 50000, availableBandwidth: 300, paymentBandwidth: 400 });
  assert.equal(plan.requiredEnergy, 40000);
  assert.equal(plan.requiredBandwidth, 800);
});
