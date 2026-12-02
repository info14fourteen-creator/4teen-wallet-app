import test from 'node:test';
import assert from 'node:assert/strict';

const { mapWalletsWithLimit } = await import('./portfolio-loading.ts');

test('portfolio loading overlaps two wallets but preserves displayed order', async () => {
  const releases = [];
  let active = 0;
  let peak = 0;
  const result = mapWalletsWithLimit([1, 2, 3], async wallet => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise(resolve => releases.push(resolve));
    active -= 1;
    return wallet * 10;
  }, 2);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(active, 2);
  assert.equal(peak, 2);
  releases.shift()();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(active, 2);
  releases.shift()();
  releases.shift()();
  assert.deepEqual(await result, [10, 20, 30]);
});
