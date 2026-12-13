import test from 'node:test';
import assert from 'node:assert/strict';
import { createPendingDebitStore, startApprovedOperationWithDebit } from './pending-debit.ts';

const trx = { tokenId: 'trx', symbol: 'TRX', amount: '12.000001', intent: 'recipient/12.000001' };
const usdt = { tokenId: 'usdt', symbol: 'USDT', amount: '5', intent: 'swap-quote' };
const hash = letter => letter.repeat(64);

test('principal is visible synchronously at accepted approval, before work and independently of balance refresh', async () => {
  const store = createPendingDebitStore();
  let unblock;
  const work = new Promise(resolve => { unblock = resolve; });
  let ran = false;
  const job = startApprovedOperationWithDebit('alice', 'send_transfer', trx,
    () => { ran = true; return work; }, () => {}, store);
  assert.ok(job);
  assert.equal(startApprovedOperationWithDebit('alice', 'send_transfer', { ...trx, amount: '99' },
    () => { throw new Error('Duplicate should not run'); }, () => {}, store), null);
  assert.equal(ran, false);
  const shown = store.snapshot().filter(item => item.wallet === 'alice');
  assert.deepEqual(shown.map(({ amount, symbol }) => [amount, symbol]), [['12.000001', 'TRX']]);
  await Promise.resolve();
  assert.equal(ran, true);
  // Two unrelated balance snapshots (an older one and one that includes the debit)
  // do not feed the store. Its snapshot contains only pending principal, no balance.
  assert.equal(store.snapshot(), store.snapshot());
  assert.equal('availableBalance' in shown[0], false);
  unblock();
  await job.done;
});

test('a failing display subscriber does not interrupt an approved operation', async () => {
  const store = createPendingDebitStore();
  store.subscribe(() => { throw new Error('UI observer failed'); });
  const job = startApprovedOperationWithDebit('alice', 'send_transfer', trx, (_, debit) => {
    debit.complete();
    return 'settled';
  }, () => {}, store);
  assert.equal(await job.done, 'settled');
  assert.equal(store.snapshot().length, 0);
});

test('definitive local failure removes only the matching attempt; uncertainty and zero principal are not outcomes', () => {
  const store = createPendingDebitStore();
  const send = store.begin('alice', 'send_transfer', trx);
  store.begin('alice', 'direct_buy', { ...trx, intent: 'buy-a' });
  store.begin('bob', 'send_transfer', trx);
  assert.equal(store.begin('alice', 'ambassador_withdraw'), undefined);
  assert.equal(store.begin('alice', 'send_transfer', { ...trx, amount: '-5' }), undefined);
  assert.equal(store.begin('alice', 'direct_buy', { ...trx, amount: '0.00' }), undefined);
  send.waitForReceipt(hash('a'));
  send.notSubmitted();
  assert.equal(store.snapshot().length, 3);
  store.settleReceipt('alice', 'send_transfer', hash('b'), 'failed');
  store.settleReceipt('bob', 'send_transfer', hash('a'), 'failed');
  assert.equal(store.snapshot().length, 3);
  store.settleReceipt('alice', 'send_transfer', hash('a').toUpperCase(), 'failed');
  assert.deepEqual(store.snapshot().map(({ wallet, purpose }) => [wallet, purpose]), [
    ['alice', 'direct_buy'], ['bob', 'send_transfer'],
  ]);
});

test('a previous attempt callback cannot clear a newer approval of the same intent', () => {
  const store = createPendingDebitStore();
  const previous = store.begin('alice', 'direct_buy', trx);
  const next = store.begin('alice', 'direct_buy', trx);
  previous.complete();
  assert.equal(store.snapshot().length, 1);
  next.notSubmitted();
  assert.equal(store.snapshot().length, 0);
});

test('approval success and rental delivery do not settle a swap principal', () => {
  const store = createPendingDebitStore();
  const swap = store.begin('alice', 'swap', usdt);
  swap.waitForRental('order-a');
  store.settleRental('alice', 'swap', 'order-b');
  assert.equal(store.snapshot().length, 1);
  swap.waitForReceipt(hash('a'));
  store.settleReceipt('alice', 'swap', hash('a'), 'intermediate');
  store.settleRental('alice', 'swap', 'order-a');
  assert.equal(store.snapshot().length, 1);
  swap.waitForReceipt(hash('b'));
  store.settleReceipt('alice', 'swap', hash('b'), 'failed');
  assert.equal(store.snapshot().length, 0);
});

test('a solid token-approval receipt releases that hash but still waits for the swap to be sent', () => {
  const store = createPendingDebitStore();
  const swap = store.begin('alice', 'swap', usdt);
  swap.waitForReceipt(hash('a'));
  store.settleReceipt('alice', 'swap', hash('a'), 'intermediate');
  assert.equal(store.snapshot().length, 1);
  const resumed = store.begin('alice', 'swap', usdt);
  resumed.notSubmitted();
  assert.equal(store.snapshot().length, 0, 'the approval hash must not stand in for a submitted Swap');
});

test('receipt success and a definitively stopped rental clear only their own previews', () => {
  const store = createPendingDebitStore();
  const send = store.begin('alice', 'send_transfer', trx);
  const buy = store.begin('alice', 'direct_buy', trx);
  send.waitForReceipt(hash('a'));
  buy.waitForRental('order-a');
  store.settleReceipt('alice', 'send_transfer', hash('a'), 'confirmed');
  assert.deepEqual(store.snapshot().map(item => item.purpose), ['direct_buy']);
  store.settleRental('alice', 'direct_buy', 'order-a');
  assert.equal(store.snapshot().length, 0);
});

test('an unreadable journal cannot prove pre-broadcast failure; a matching hash retains the preview', async () => {
  const store = createPendingDebitStore();
  const send = store.begin('alice', 'send_transfer', trx);
  await send.reconcileFailure(async () => { throw new Error('journal unavailable'); });
  assert.equal(store.snapshot().length, 1);
  await send.reconcileFailure(async () => hash('a'));
  assert.equal(store.snapshot().length, 1);
  store.settleReceipt('alice', 'send_transfer', hash('a'), 'failed');
  assert.equal(store.snapshot().length, 0);
  const retry = store.begin('alice', 'send_transfer', trx);
  await retry.reconcileFailure(async () => undefined);
  assert.equal(store.snapshot().length, 0);
});
