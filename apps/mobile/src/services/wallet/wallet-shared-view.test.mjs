import assert from 'node:assert/strict';
import test from 'node:test';
import * as service from './wallet-view-refresh.ts';

const pending = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const row = (txHash, timestamp = 1, tokenId = 'trx') => ({
  txHash, timestamp, tokenId, displayType: 'SEND', amountRaw: '1',
});
const page = (items, nextFingerprint) => ({ items, nextFingerprint, hasMore: Boolean(nextFingerprint) });

test('one first-page request feeds independent consumers of the same address and revision', async () => {
  const history = service.createWalletHistoryStore();
  const read = pending();
  let requests = 0;
  const fetch = () => { requests++; return read.promise; };
  const fromWallet = history.refresh('a', 0, fetch);
  const fromConnections = history.refresh('a', 0, fetch);
  read.resolve(page([row('first')], 'page-2'));
  await Promise.all([fromWallet, fromConnections]);
  assert.equal(requests, 1);
  assert.deepEqual(history.read('a'), page([row('first')], 'page-2'));
  assert.equal(history.read('b'), undefined);
});

test('a later revision wins; stale pagination cannot overwrite the current cursor', async () => {
  const history = service.createWalletHistoryStore();
  await history.refresh('a', 0, async () => page([row('old')], 'old-cursor'));
  const oldPage = pending();
  const oldRefresh = pending();
  const loadMore = history.more('a', 'old-cursor', () => oldPage.promise);
  const refresh = history.refresh('a', 1, () => oldRefresh.promise);
  history.invalidate('a');
  await history.refresh('a', 2, async () => page([row('confirmed', 4)], 'new-cursor'));
  oldPage.resolve(page([row('ancient')], 'wrong-cursor'));
  oldRefresh.resolve(page([row('stale')], 'wrong-cursor'));
  await Promise.all([loadMore, refresh]);
  assert.deepEqual(history.read('a'), page([row('confirmed', 4)], 'new-cursor'));
});

test('failed refresh retains the last successful history and can be retried', async () => {
  const history = service.createWalletHistoryStore();
  await history.refresh('a', 0, async () => page([row('first')]));
  await assert.rejects(history.refresh('a', 1, async () => { throw Error('offline'); }), /offline/);
  assert.deepEqual(history.read('a'), page([row('first')]));
  await history.refresh('a', 1, async () => page([row('second')]));
  assert.deepEqual(history.read('a'), page([row('second')]));
});

test('pagination retains same-hash rows for distinct assets and ignores exact repeats', async () => {
  const history = service.createWalletHistoryStore();
  await history.refresh('a', 0, async () => page([row('swap', 3)], 'next'));
  await history.more('a', 'next', async () => page([row('swap', 3), row('swap', 3, '4teen'), row('old')]));
  assert.deepEqual(history.read('a').items.map(item => [item.txHash, item.tokenId]),
    [['swap', 'trx'], ['swap', '4teen'], ['old', 'trx']]);
});
