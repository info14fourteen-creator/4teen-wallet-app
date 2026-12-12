import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

const file = new URL('./incoming-push-feed.ts', import.meta.url);
test('a partial feed merge advances only after a confirmed event is saved', async () => {
  assert.equal(existsSync(file), true, 'incoming push feed is not implemented');
  const { mergeIncomingPushFeed } = await import(file.href);
  const row = { sequence: '8', key: 'incoming:' + 'a'.repeat(64) + ':trx', amount: '1.2', symbol: 'TRX', timestamp: 1800000000000 };
  const second = { ...row, sequence: '9', key: 'incoming:' + 'b'.repeat(64) + ':trx' };
  const cursor = [];
  await assert.rejects(mergeIncomingPushFeed([row, second], '7', async evt => {
    if (evt.sequence === '9') throw Error('storage unavailable');
    return false;
  }, async next => { cursor.push(next); }, () => true), /storage unavailable/);
  assert.deepEqual(cursor, ['8']);
});

test('an invalid deposit cannot insert an alert or advance the feed', async () => {
  const { mergeIncomingPushFeed } = await import(file.href);
  const row = { sequence: '1', key: 'incoming:' + 'a'.repeat(64) + ':trx', amount: '0', symbol: 'TRX', timestamp: 1800000000000 };
  let writes = 0;
  const write = async () => { writes++; return true; };
  await assert.rejects(mergeIncomingPushFeed([row], '0', write, write, () => true), /Invalid incoming/);
  assert.equal(writes, 0);
});

test('an outgoing result and a deposit can share a cursor without duplicating local receipt keys', async () => {
  const { mergeIncomingPushFeed } = await import(file.href);
  const hash = 'c'.repeat(64);
  const row = { sequence: '8', key: hash, purpose: 'send_transfer', type: 'success', timestamp: 1800000000000 };
  const deposit = { sequence: '9', key: 'incoming:' + 'b'.repeat(64) + ':trx', amount: '1.2', symbol: 'TRX', timestamp: 1800000000001 };
  const saved = new Set([hash]);
  const cursor = [];
  assert.equal(await mergeIncomingPushFeed([row, deposit], '7', async event => {
    if (saved.has(event.key)) return false;
    saved.add(event.key);
    return true;
  }, async next => { cursor.push(next); }, () => true), true);
  assert.equal(saved.size, 2);
  assert.deepEqual(cursor, ['8','9']);
});

test('a slow token renewal cannot delay importing an already active push subscription', async () => {
  const module = await import(file.href);
  const calls = [];
  let finishRenewal;
  const renewal = new Promise(done => { finishRenewal = done; });
  let finishFeed;
  const feed = new Promise(done => { finishFeed = done; });
  const run = module.syncPushFeedAndRegistration?.({
    allowed: () => true,
    feed: () => { calls.push('feed'); return feed; },
    renew: () => { calls.push('renew'); return renewal; },
  });
  finishFeed(true);
  assert.equal(await run, true);
  assert.deepEqual(calls, ['feed', 'renew']);
  finishRenewal();
});
