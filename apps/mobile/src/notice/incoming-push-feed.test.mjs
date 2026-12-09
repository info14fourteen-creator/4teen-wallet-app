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
