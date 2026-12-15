import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load() {
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL('./operation-fee.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module, exports: module.exports });
  return module.exports;
}
test('displayed rental fee includes payment bandwidth while maximum is a total ceiling', () => {
  const { calculateOperationFee } = load();
  assert.deepEqual(JSON.parse(JSON.stringify(calculateOperationFee({ burnSun: 12000000, rentalSun: 4000000, paymentSun: 300000 }))),
    { feeSun: 4300000, maxFeeSun: 12000000, rent: true });
});
test('direct network execution is chosen when it costs no more than the rental', () => {
  const { calculateOperationFee } = load();
  assert.equal(calculateOperationFee({ burnSun: 12000000 }).rent, false);
  const preferred = calculateOperationFee({ burnSun: 12000000, rentalSun: 13000000, paymentSun: 0 });
  assert.equal(preferred.rent, false);
  assert.equal(preferred.feeSun, 12000000);
  assert.equal(calculateOperationFee({ burnSun: 12000000, rentalSun: 11900000, paymentSun: 100000 }).rent, false);
});
test('invalid amounts cannot become an approvable zero fee', () => {
  const { calculateOperationFee } = load();
  for (const burnSun of [NaN, -1, Infinity, 0.5]) assert.throws(() => calculateOperationFee({ burnSun }));
});
test('preview never advertises rental when its execution cannot fit the total ceiling', () => {
  const { calculateOperationFee } = load();
  assert.equal(calculateOperationFee({ burnSun: 10000, maxFeeSun: 11500,
    rentalSun: 2000, executionFloorSun: 10000 }).rent, false);
  assert.equal(calculateOperationFee({ burnSun: 10000, maxFeeSun: 11500,
    rentalSun: 1000, executionFloorSun: 10000 }).rent, true);
});
test('rented Energy is not charged again as network burn in the execution reserve', () => {
  const { calculateRentalExecutionFloor, calculateOperationFee } = load();
  assert.equal(calculateRentalExecutionFloor({ stages: [{ estimatedEnergy: 55000, energyPriceSun: 420, bandwidthPriceSun: 1000 }], rentedEnergy: 64000 }), 2000000);
  assert.equal(calculateRentalExecutionFloor({ stages: [{ estimatedEnergy: 70000, energyPriceSun: 420, bandwidthPriceSun: 1000 }], rentedEnergy: 64000 }), 4520000);
  assert.deepEqual(JSON.parse(JSON.stringify(calculateOperationFee({ burnSun: 23092000, maxFeeSun: 28855800,
    rentalSun: 2482008, paymentSun: 1000000, executionFloorSun: 2000000 }))),
  { feeSun: 3482008, maxFeeSun: 28855800, rent: true });
});
test('rental maximum is based on rental plus residual execution, not the full burn', () => {
  const { calculateOperationFee } = load();
  assert.deepEqual(JSON.parse(JSON.stringify(calculateOperationFee({ burnSun: 23092000, maxFeeSun: 9503119,
    rentalSun: 2482008, paymentSun: 4021111, executionFloorSun: 2000000 }))),
    { feeSun: 6503119, maxFeeSun: 9503119, rent: true });
});
test('rental ceiling reserves full Energy fee_limit even when Energy is delegated', () => {
  const { calculateRentalMaximumSun } = load();
  assert.equal(calculateRentalMaximumSun({ rentalSun: 2482008, paymentSun: 4021111,
    stages: [{ estimatedEnergy: 55000, energyPriceSun: 420, bandwidthPriceSun: 1000 }] }), 35068119);
});
test('all spent and reserved costs consume the same maximum', () => {
  const { remainingOperationFee } = load();
  assert.equal(remainingOperationFee(12000000, [4000000, 300000, 2000000]), 5700000);
  assert.throws(() => remainingOperationFee(12000000, [4000000, 9000000]));
  assert.throws(() => remainingOperationFee(12000000, [NaN]));
});
test('display preserves every SUN of the approved ceiling', () => {
  const { formatOperationSun } = load();
  assert.equal(formatOperationSun(12000123), '12.000123');
  assert.equal(formatOperationSun(4000000), '4');
});

test('review compares rental with estimated network burn, never with the signing safety limit', () => {
  const { operationFeeReview } = load();
  const plan = { quote: { amountSun: '3900000' }, feeSun: 4200000, burnEstimateSun: 6500000, maxFeeSun: 22780000 };
  assert.deepEqual(JSON.parse(JSON.stringify(operationFeeReview(plan))), { rentalTotalSun: 4200000, burnEstimateSun: 6500000 });
  assert.deepEqual(JSON.parse(JSON.stringify(operationFeeReview({ ...plan, quote:null, feeSun:6500000 }))), { rentalTotalSun:null, burnEstimateSun:6500000 });
});

test('fee rows label the no-rental alternative rather than adding it to the rental total', () => {
  const { operationFeeRows } = load();
  const plan = { quote: { amountSun: '5756106' }, feeSun: 5756106, burnEstimateSun: 13373500, maxFeeSun: 22000000 };
  const plain = value => JSON.parse(JSON.stringify(value));
  assert.equal(typeof operationFeeRows, 'function');
  assert.deepEqual(plain(operationFeeRows(plan)), [
    { title: 'Resource rental', fee: 5756106 }, { title: 'Without rental', fee: 13373500 },
  ]);
  assert.deepEqual(plain(operationFeeRows(null, 268000)), [{ title: 'Estimated network fee', fee: 268000 }]);
});

test('fee rows separate the actual rental price from the network part of a mixed quote', () => {
  const { operationFeeRows } = load();
  const rows = operationFeeRows({ quote: { amountSun: '4840000' }, feeSun: 5185000, burnEstimateSun: 6773500 });
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [
    { title: 'Resource rental', fee: 4840000 },
    { title: 'Estimated network fee', fee: 345000 },
    { title: 'Without rental', fee: 6773500 },
  ]);
});

test('capped rental fees disclose both approved limits separately from the estimated charge', () => {
  const { operationFeeRows } = load();
  const rows = operationFeeRows({ quote: { amountSun: '1500000' }, feeSun: 2_150_000,
    burnEstimateSun: 6_850_000, rentalFallbackSun: 75_000, maxFeeSun: 9_650_000 });
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [
    { title: 'Resource rental', fee: 1_500_000 },
    { title: 'Estimated network fee', fee: 650_000 },
    { title: 'Maximum extra network fee after rental', fee: 75_000 },
    { title: 'Maximum total fee', fee: 9_650_000 },
    { title: 'Without rental', fee: 6_850_000 },
  ]);
});

test('contract rent supplies wire size so the server can account for the actual rental payment', () => {
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL('./transfer-fee.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module, exports: module.exports });
  const { contractRentalDeficit } = module.exports;
  const available = { bandwidthFreeAvailable: 400, bandwidthStakedAvailable: 100 };
  assert.deepEqual(JSON.parse(JSON.stringify(contractRentalDeficit({
    energyShortfall: 1, bandwidthShortfall: 0, estimatedBandwidth: 300, available,
  }))), { requiredEnergy: 1, requiredBandwidth: 0, bandwidthStages: [300] });
  assert.deepEqual(JSON.parse(JSON.stringify(contractRentalDeficit({
    energyShortfall: 0, bandwidthShortfall: 0, estimatedBandwidth: 300, available,
  }))), { requiredEnergy: 0, requiredBandwidth: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(contractRentalDeficit({
    energyShortfall: 0, bandwidthShortfall: 200, estimatedBandwidth: 300, available: {
      bandwidthFreeAvailable: 100, bandwidthStakedAvailable: 100,
    },
  }))), { requiredEnergy: 0, requiredBandwidth: 200, bandwidthStages: [300] });
});
