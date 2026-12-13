const test = require('node:test');
const assert = require('node:assert/strict');
const { remainingResources, remainingTrx, checkTokenFunds } = require('./reservations');

const live = { EnergyLimit: 75_000, EnergyUsed: 55_000, NetLimit: 2000, NetUsed: 500,
  freeNetLimit: 600, freeNetUsed: 200 };
const swap = { reservation: { energy: 130_000, bandwidth: 1100, rentalEnergy: 120_000, rentalBandwidth: 900,
  paymentBytes: 100, trxSun: 4_000_000, tokenSpend: { USDT: '20000000' } } };

test('unpaid rental credits are never lent to a sibling and the two Bandwidth buckets remain separate', () => {
  const available = remainingResources(live, [swap]);
  assert.equal(available.EnergyLimit - available.EnergyUsed, 10_000);
  assert.equal(available.NetLimit - available.NetUsed, 1300);
  assert.equal(available.freeNetLimit - available.freeNetUsed, 0);
  assert.equal(remainingTrx(8_000_000, [swap]), 4_000_000);
});

test('a possibly delivered rental stays fenced, without concealing pre-existing Energy usage debt', () => {
  const available = remainingResources({ ...live, EnergyLimit: 52_000 }, [{ ...swap, payment_attempted: true }]);
  assert.equal(available.EnergyLimit - available.EnergyUsed, -3000);
  assert.equal(available.NetLimit - available.NetUsed, 400);
  assert.equal(available.freeNetLimit - available.freeNetUsed, 0);
});

test('a pending USDT swap reserves exact token units, while Buy does not depend on that token', async () => {
  const balance = async () => 25_000_000n;
  assert.equal(await checkTokenFunds({ USDT: '5000000' }, [swap], balance), true);
  assert.equal(await checkTokenFunds({ USDT: '5000001' }, [swap], balance), false);
  assert.equal(await checkTokenFunds({}, [swap], async () => assert.fail('no token RPC needed for Buy')), true);
  assert.equal(await checkTokenFunds({ USDT: '1' }, [{ reservation: { tokenSpend: null } }], balance), false);
});
