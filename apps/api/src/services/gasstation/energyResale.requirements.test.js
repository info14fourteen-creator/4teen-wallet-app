const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveResourceRequirements } = require('./energyResale');

test('explicit zero energy is not replaced by ambassador default', () => {
  const result = resolveResourceRequirements({ requiredEnergy: 0, requiredBandwidth: 450 },
    { requiredEnergy: 100000, requiredBandwidth: 0 });
  assert.deepEqual(result, { requiredEnergy: 0, requiredBandwidth: 450 });
});

test('omitted fields retain defaults; explicit zero bandwidth remains zero', () => {
  assert.deepEqual(resolveResourceRequirements({}, { requiredEnergy: 100000, requiredBandwidth: 50 }),
    { requiredEnergy: 100000, requiredBandwidth: 50 });
  assert.deepEqual(resolveResourceRequirements({ requiredBandwidth: 0 },
    { requiredEnergy: 100000, requiredBandwidth: 50 }),
    { requiredEnergy: 100000, requiredBandwidth: 0 });
});
