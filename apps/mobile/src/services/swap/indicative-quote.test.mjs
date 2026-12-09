import test from 'node:test';
import assert from 'node:assert/strict';
import * as quote from './indicative-quote.ts';

test('uses a responsive valid route source without waiting for a stalled source', async () => {
  const never = new Promise(() => {});
  const routes = await quote.firstUsableRoutes([() => never, async () => ['responsive']], routes => routes);
  assert.deepEqual(routes, ['responsive']);
});

test('empty or rejected sources cannot hide a working route', async () => {
  const routes = await quote.firstUsableRoutes([async () => [], async () => { throw Error('offline'); }, async () => ['working']], routes => routes);
  assert.deepEqual(routes, ['working']);
  assert.deepEqual(await quote.firstUsableRoutes([async () => []], routes => routes), []);
});

test('a fast invalid response cannot hide a later route that passes local encoding', async () => {
  const routes = await quote.firstUsableRoutes([
    async () => [{ route: 'invalid' }],
    async () => { await Promise.resolve(); return [{ route: 'valid' }]; },
  ], routes => routes.filter(item => item.route === 'valid').map(item => item.route));
  assert.deepEqual(routes, ['valid']);
});

test('preview selects the highest valid gross output without rounding large atomic values', () => {
  const lower = { expectedOutRaw: '10000000000000000001' };
  const higher = { expectedOutRaw: '10000000000000000002' };
  assert.equal(quote.highestIndicativeOutput([lower, higher]), higher);
  assert.equal(quote.highestIndicativeOutput([]), null);
});
