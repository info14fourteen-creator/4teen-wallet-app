import assert from 'node:assert/strict';
import test from 'node:test';
import { createOperationNoticeQueue } from './operation-notice-queue.ts';

test('simultaneous results retain their turn, and a second producer cannot re-notify the same hash', () => {
  const q = createOperationNoticeQueue();
  assert.deepEqual(q.enqueue('tx-one', 'confirmed send'), { key: 'tx-one', value: 'confirmed send' });
  assert.equal(q.enqueue('tx-two', 'failed swap'), null);
  assert.equal(q.enqueue('tx-one', 'duplicate'), null);
  assert.equal(q.active, 'tx-one');
  assert.equal(q.finish('other'), null);
  assert.deepEqual(q.finish('tx-one'), { key: 'tx-two', value: 'failed swap' });
  assert.equal(q.finish('tx-two'), null);
  assert.equal(q.active, undefined);
  assert.equal(q.enqueue('tx-two', 'duplicate after close'), null);
  assert.deepEqual(q.enqueue('tx-three', 'a new result'), { key: 'tx-three', value: 'a new result' });
});

test('locking pauses display without consuming or exposing queued results', () => {
  const q = createOperationNoticeQueue();
  q.enqueue('one', 'confirmed');
  q.pause();
  assert.equal(q.active, undefined);
  assert.equal(q.finish('one'), null);
  assert.equal(q.enqueue('two', 'failed'), null);
  assert.equal(q.active, undefined);
  assert.deepEqual(q.resume(), { key: 'one', value: 'confirmed' });
  assert.deepEqual(q.finish('one'), { key: 'two', value: 'failed' });
});
