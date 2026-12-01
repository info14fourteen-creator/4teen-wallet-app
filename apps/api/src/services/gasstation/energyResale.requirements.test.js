const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveResourceRequirements } = require('./energyResale');

test('TronixRent payment must go to the configured operator wallet', () => {
  const { assertTronixPaymentAddress } = require('./energyResale');
  assert.equal(assertTronixPaymentAddress('TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT',
    'TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT'), 'TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT');
  assert.throws(() => assertTronixPaymentAddress('TSbK3B9cgkVEYtipqZzeE9trChd8QmZkqp',
    'TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT'), error =>
    /unexpected payment address/i.test(error.message) && error.status === 409);
  assert.throws(() => assertTronixPaymentAddress('',
    'TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT'), /unexpected payment address/i);
});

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
