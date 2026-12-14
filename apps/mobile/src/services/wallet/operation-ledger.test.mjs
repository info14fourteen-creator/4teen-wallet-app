import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as transferFee from './transfer-fee.ts';

function harness() {
  const values = new Map();
  const storage = {
    getItem: async key => values.get(key) ?? null,
    setItem: async (key, value) => values.set(key, value),
    removeItem: async key => values.delete(key),
  };
  const module = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL('./operation-ledger.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, require: name => {
    if (name === '../../privacy/async-storage') return storage;
    if (name === '../swap/relay-client') return {
      getActiveRelaySwap: async wallet => JSON.parse(values.get(`swap-relay:v1:${wallet}`) ?? 'null'),
    };
    if (name === './transfer-fee') return transferFee;
    if (name === './recorded-transfer') return {
      acknowledgeRecordedTransfer: async (key, txId) => {
        const storageKey = `recorded-transfer:v1:${key}`;
        if (JSON.parse(values.get(storageKey) ?? 'null')?.txId === txId) values.delete(storageKey);
      },
      isRecordedTransferActive: () => false,
      getRecordedTransfer: async key => JSON.parse(values.get(`recorded-transfer:v1:${key}`) ?? 'null'),
    };
    throw new Error(name);
  } });
  const ledger = { identity: 'old', approval: { wallet: 'wallet', purpose: 'send_transfer', operationId: 'old-id' },
    rentalReservedSun: 0, stages: {} };
  const key = 'operation-fee:v1:wallet:send_transfer';
  return { values, storage, ledger, key, api: module.exports };
}

test('history preserves the original background swap identity even before the final hash is dispatched', async () => {
  const { api, values } = harness();
  const job = {
    id: '413e0760-38e9-47e6-81a8-bbb86fa74513',
    txId: 'f'.repeat(64), orderId: 'original-order', expiresAt: 1800000000000,
    recovery: { identity: JSON.stringify(['swap', 'wallet', 'contract', '5', '3', { fromTokenId: 'usdt', toTokenId: 'trx' }]) },
  };
  values.set('swap-relay:v1:wallet', JSON.stringify(job));
  const pending = await api.readPendingWalletOperations('wallet');
  assert.equal(pending.relaySwap.job.id, job.id);
  assert.equal(pending.relaySwap.intent.amount, '5');
  assert.equal(pending.swap, null);
  assert.equal((await api.readPendingWalletOperations('another-wallet')).relaySwap, null);
});

test('history retains a paid Swap after Approve and never calls it a completed Swap', async () => {
  const { api, values } = harness();
  await api.writeOperationLedger({ identity: 'saved swap', approval: { wallet:'wallet', purpose:'swap',
    operationId:'op', quote:{ orderId:'ord_1' } }, rentalReservedSun:8246504, stages:{ approval:{ txId:'a'.repeat(64), feeSun:0 } } });
  const pending = await api.readPendingWalletOperations('wallet');
  assert.equal(pending.swap.orderId, 'ord_1');
  assert.equal(pending.swap.txId, undefined);
  assert.equal(pending.swap.approvalConfirmed, true);
  assert.equal(pending.send, null);
  values.set('recorded-transfer:v1:operation:wallet:swap:swap', JSON.stringify({txId:'b'.repeat(64)}));
  assert.equal((await api.readPendingWalletOperations('wallet')).swap.txId, 'b'.repeat(64));
});

test('history identifies the saved Swap by its original pair and amount', async () => {
  const { api } = harness();
  await api.writeOperationLedger({
    identity: JSON.stringify(['swap', 'wallet', 'contract', '22.5', '3', { fromTokenId: 'usdt', toTokenId: 'trx' }]),
    approval: { wallet: 'wallet', purpose: 'swap', operationId: 'original', quote: { orderId: 'lease' } },
    rentalReservedSun: 2300000, stages: {},
  });
  const { swap } = await api.readPendingWalletOperations('wallet');
  assert.equal(swap.intent?.amount, '22.5');
  assert.equal(swap.intent?.sourceTokenId, 'usdt');
  assert.equal(swap.intent?.targetTokenId, 'trx');
});

test('checking a historical Swap cannot look up or finalize a newer Swap hash', async () => {
  const { api, values } = harness();
  const original = 'a'.repeat(64);
  const newer = 'b'.repeat(64);
  await api.writeOperationLedger({
    identity: 'newer-swap', approval: { wallet: 'wallet', purpose: 'swap', operationId: 'newer' },
    rentalReservedSun: 0, stages: {},
  });
  values.set('recorded-transfer:v1:operation:wallet:swap:swap', JSON.stringify({ txId: newer }));
  const checked = [];
  const recovered = await api.reconcileRecordedContract('wallet', 'swap', async txId => {
    checked.push(txId);
    return { id: txId, blockNumber: 42, receipt: { result: 'SUCCESS' }, fee: 0 };
  }, { expectedTxId: original });
  assert.equal(recovered, null);
  assert.deepEqual(checked, []);
  assert.equal((await api.readOperationLedger('wallet', 'swap')).stages.swap, undefined);
});

test('history exposes a transfer recorded only by the contract executor', async () => {
  const { api, values, ledger } = harness();
  const txId = 'a'.repeat(64);
  await api.writeOperationLedger({ ...ledger, identity: JSON.stringify(['send','token','receiver','5520000']),
    stages: {execute:{txId,feeSun:400}} });
  values.set('recorded-transfer:v1:operation:wallet:send_transfer:execute', JSON.stringify({txId}));
  const pending = await api.readPendingWalletOperations('wallet');
  assert.equal(pending.send.txId,txId);
  assert.equal(pending.send.recipient,'receiver');
});

test('history exposes an unsent rental-backed SEND only when its recorded payment matches', async () => {
  const { api, values, ledger } = harness();
  const quote = { orderId: 'paid-order', paymentAddress: 'broker', amountTrx: '2' };
  await api.writeOperationLedger({ ...ledger, identity: JSON.stringify(['send','token','receiver','5520000']),
    approval: { ...ledger.approval, quote }, rentalReservedSun: 2000000 });
  assert.equal((await api.readPendingWalletOperations('wallet')).paidSend, null);
  const key = 'recorded-transfer:v1:rental:wallet:paid-order';
  values.set(key, JSON.stringify({ identity: 'another-payment', txId: 'a'.repeat(64) }));
  assert.equal((await api.readPendingWalletOperations('wallet')).paidSend, null);
  values.set(key, JSON.stringify({ identity: JSON.stringify(['wallet','paid-order','broker','2']), txId: 'a'.repeat(64) }));
  const { paidSend, send } = await api.readPendingWalletOperations('wallet');
  assert.equal(send, null);
  assert.equal(paidSend.orderId,'paid-order');
  assert.equal(paidSend.amountRaw,'5520000');
});

test('an abandoned pre-payment, pre-signature intent does not block the next transfer', async () => {
  const h = harness();
  h.values.set(h.key, JSON.stringify(h.ledger));
  assert.equal(await h.api.clearUnstartedOperationLedger('wallet', 'send_transfer', false), true);
  assert.equal(await h.api.readOperationLedger('wallet', 'send_transfer'), null);
});

test('a pending rental or a signed transaction keeps the previous intent locked', async () => {
  const h = harness();
  h.values.set(h.key, JSON.stringify(h.ledger));
  assert.equal(await h.api.clearUnstartedOperationLedger('wallet', 'send_transfer', true), false);
  assert.ok(await h.api.readOperationLedger('wallet', 'send_transfer'));
  h.values.set('recorded-transfer:v1:operation:wallet:send_transfer:execute', '{"txId":"old"}');
  assert.equal(await h.api.clearUnstartedOperationLedger('wallet', 'send_transfer', false), false);
  assert.ok(await h.api.readOperationLedger('wallet', 'send_transfer'));
});

test('a reserved rental or confirmed stage cannot be discarded as empty', async () => {
  const h = harness();
  h.values.set(h.key, JSON.stringify({ ...h.ledger, rentalReservedSun: 100 }));
  assert.equal(await h.api.clearUnstartedOperationLedger('wallet', 'send_transfer', false), false);
  h.values.set(h.key, JSON.stringify({ ...h.ledger, stages: { execute: { txId: 'a'.repeat(64), feeSun: 20 } } }));
  assert.equal(await h.api.clearUnstartedOperationLedger('wallet', 'send_transfer', false), false);
});

test('a detached transfer retains the old payment journal but releases only its own operation', async () => {
  const h = harness();
  const quote = { orderId: 'old-paid-order' };
  const ledger = { ...h.ledger, approval: { ...h.ledger.approval, quote }, rentalReservedSun: 5034791 };
  const paymentKey = 'recorded-transfer:v1:rental:wallet:old-paid-order';
  h.values.set(paymentKey, JSON.stringify({ txId: 'a'.repeat(64) }));
  h.values.set(h.key, JSON.stringify(ledger));
  assert.equal(await h.api.archiveUnsentTransfer('wallet', 'different-order', async () => assert.fail()), false);
  assert.equal(await h.api.archiveUnsentTransfer('wallet', 'old-paid-order', async previous => {
    assert.equal(previous.orderId, 'old-paid-order');
    return async () => assert.equal(await h.api.isSupersededOperation(ledger.approval), true);
  }), true);
  assert.equal(await h.api.readOperationLedger('wallet', 'send_transfer'), null);
  assert.equal(await h.api.isSupersededOperation(ledger.approval), true);
  assert.ok(h.values.has(paymentKey));
  assert.ok(h.values.has('operation-closed:v1:wallet:send_transfer:old-id'));
});

test('a status check does not archive a SEND rental whose broker outcome is still pending', async () => {
  const h = harness();
  const ledger = { ...h.ledger, approval: { ...h.ledger.approval, quote: { orderId: 'paid-send' } }, rentalReservedSun: 100 };
  h.values.set(h.key, JSON.stringify(ledger));
  await assert.rejects(h.api.archiveUnsentTransfer('wallet', 'paid-send', async () => {
    throw new Error('Rental delivery pending');
  }), /pending/);
  assert.equal(await h.api.isSupersededOperation(ledger.approval), false);
  assert.deepEqual(JSON.parse(h.values.get(h.key)), ledger);
  assert.equal(h.values.has('operation-closed:v1:wallet:send_transfer:old-id'), false);
});

test('a definitively absent rental can retire an unsent Buy but never an already signed Buy', async () => {
  const h = harness();
  const purpose = 'direct_buy';
  const orderId = 'order-absent';
  const key = `operation-fee:v1:wallet:${purpose}`;
  const approval = { ...h.ledger.approval, purpose, quote: { orderId } };
  h.values.set(key, JSON.stringify({ ...h.ledger, approval, rentalReservedSun: 100 }));
  const recorded = `recorded-transfer:v1:operation:wallet:${purpose}:execute`;
  h.values.set(recorded, '{"txId":"submitted"}');
  assert.equal(await h.api.archiveUnsentRental('wallet', purpose, orderId, async () => assert.fail()), false);
  h.values.delete(recorded);
  assert.equal(await h.api.archiveUnsentRental('wallet', purpose, orderId, async q => assert.equal(q.orderId, orderId)), true);
  assert.equal(await h.api.readOperationLedger('wallet', purpose), null);
  assert.equal(await h.api.isSupersededOperation(approval), true);
});

test('BUY reconciles the original contract hash without authorizing another transaction', async () => {
  const h = harness();
  const hash = 'a'.repeat(64);
  const purpose = 'direct_buy';
  h.values.set(`operation-fee:v1:wallet:${purpose}`, JSON.stringify({ ...h.ledger, approval: { ...h.ledger.approval, purpose } }));
  h.values.set(`recorded-transfer:v1:operation:wallet:${purpose}:execute`, JSON.stringify({ txId: hash }));
  await assert.rejects(h.api.reconcileRecordedContract('wallet', purpose, async () => ({ id: hash, blockNumber: 42 })), /pending/i);
  const txId = await h.api.reconcileRecordedContract('wallet', purpose, async tx => {
    assert.equal(tx, hash);
    return { id: tx, blockNumber: 42, receipt: { result: 'SUCCESS' }, fee: 8 };
  });
  assert.equal(txId, hash);
  const stage = (await h.api.readOperationLedger('wallet', purpose)).stages.execute;
  assert.equal(stage.txId, hash);
  assert.equal(stage.feeSun, 8);
});

test('confirmed SEND receipt closes both records when the contract stage was never written', async () => {
  const h = harness();
  const hash = 'a'.repeat(64);
  const stageKey = 'recorded-transfer:v1:operation:wallet:send_transfer:execute';
  const outerKey = 'recorded-transfer:v1:send:wallet';
  h.values.set(h.key, JSON.stringify({ ...h.ledger, rentalReservedSun: 100, approval: {
    ...h.ledger.approval, quote: { orderId: 'paid-send' },
  } }));
  h.values.set(stageKey, JSON.stringify({ txId: hash }));
  h.values.set(outerKey, JSON.stringify({ txId: hash }));
  let cleared = 0;
  const result = await h.api.reconcileConfirmedSendLedger('wallet', hash, {
    id: hash, blockNumber: 42, receipt: { result: 'SUCCESS' }, fee: 8,
  }, async orderId => { assert.equal(orderId, 'paid-send'); cleared++; });
  assert.equal(result, true);
  assert.equal(cleared, 1);
  assert.equal(await h.api.readOperationLedger('wallet', 'send_transfer'), null);
  assert.equal((await h.api.readCompletedOperation(h.ledger.approval)).stages.execute.feeSun, 8);
  assert.ok(h.values.has(outerKey), 'the outer journal is acknowledged by the caller');
});

test('a SEND receipt never closes another rental or another stored hash', async () => {
  const h = harness();
  const hash = 'a'.repeat(64);
  const stageKey = 'recorded-transfer:v1:operation:wallet:send_transfer:execute';
  h.values.set(h.key, JSON.stringify({ ...h.ledger, rentalReservedSun: 100 }));
  h.values.set(stageKey, JSON.stringify({ txId: 'b'.repeat(64) }));
  const receipt = { id: hash, blockNumber: 42, receipt: { result: 'SUCCESS' } };
  assert.equal(await h.api.reconcileConfirmedSendLedger('wallet', hash, receipt, async () => assert.fail()), false);
  h.values.set(stageKey, JSON.stringify({ txId: hash }));
  assert.equal(await h.api.reconcileConfirmedSendLedger('wallet', hash, { id: hash }, async () => assert.fail()), false);
  assert.equal((await h.api.readOperationLedger('wallet', 'send_transfer')).rentalReservedSun, 100);
});

test('failed SEND preserves rental evidence and prevents reusing the original approval', async () => {
  const h = harness();
  const hash = 'a'.repeat(64);
  const ledger = { ...h.ledger, approval: { ...h.ledger.approval, quote: { orderId: 'paid-send' } }, rentalReservedSun: 100 };
  h.values.set(h.key, JSON.stringify(ledger));
  h.values.set('recorded-transfer:v1:operation:wallet:send_transfer:execute', JSON.stringify({ txId: hash }));
  let closed = 0;
  const clear = async orderId => { assert.equal(orderId, 'paid-send'); ++closed; };
  assert.equal(await h.api.reconcileConfirmedSendLedger('wallet', hash, { id: hash }, clear, 'failed'), false);
  assert.equal(await h.api.reconcileConfirmedSendLedger('wallet', hash, {
    id: hash, blockNumber: 42, receipt: { result: 'OUT_OF_ENERGY' }, fee: 3,
  }, clear, 'failed'), true);
  assert.equal(closed, 1);
  assert.equal(await h.api.readOperationLedger('wallet', 'send_transfer'), null);
  assert.equal(await h.api.readCompletedOperation(ledger.approval), null);
  assert.equal(await h.api.isSupersededOperation(ledger.approval), true);
  const archived = JSON.parse(h.values.get(`operation-failed:v1:wallet:send_transfer:${hash}`));
  assert.equal(archived.approval.quote.orderId, 'paid-send');
  assert.equal(archived.stages.execute.feeSun, 3);
});

test('a paid Swap is renewed with the same order only if no contract stage has been signed', async () => {
  const h = harness();
  const purpose = 'swap';
  const quote = { wallet: 'wallet', purpose, orderId: 'paid-order', amountSun: '100' };
  const approval = { ...h.ledger.approval, purpose, quote, maxFeeSun: 102, paymentSun: 2 };
  const key = `operation-fee:v1:wallet:${purpose}`;
  const previous = JSON.stringify(['swap', 'wallet', 'usdt', '5', '3', { toTokenId: 'trx', id: 'old' }]);
  const fresh = JSON.stringify(['swap', 'wallet', 'usdt', '5', '3', { toTokenId: 'trx', id: 'new' }]);
  h.values.set(key, JSON.stringify({ ...h.ledger, approval, rentalReservedSun: 102, identity: previous }));
  const nextApproval = { ...approval, operationId: 'fresh-review', maxFeeSun: 150,
    reuseRentalFromOperationId: 'old-id' };
  h.values.set('recorded-transfer:v1:operation:wallet:swap:swap', JSON.stringify({ txId: 'b'.repeat(64) }));
  await assert.rejects(h.api.renewPaidSwapApproval({ wallet: 'wallet', approval: nextApproval, identity: fresh }), /reconciliation/i);
  h.values.delete('recorded-transfer:v1:operation:wallet:swap:swap');
  await assert.rejects(h.api.renewPaidSwapApproval({ wallet: 'wallet', approval: nextApproval,
    identity: JSON.stringify(['swap', 'wallet', 'usdt', '500', '3', { toTokenId: 'trx' }]),
  }), /reconciliation/i);
  const renewed = await h.api.renewPaidSwapApproval({ wallet: 'wallet', approval: nextApproval, identity: fresh });
  assert.equal(renewed.rentalReservedSun, 102);
  assert.equal(renewed.approval.quote.orderId, 'paid-order');
  assert.equal(renewed.identity, fresh);
  assert.equal(renewed.intentId, 'old-id');
  assert.equal(await h.api.isSupersededOperation(approval), true);
  assert.equal(await h.api.isSupersededOperation(nextApproval), false);
});

test('late receipt cannot replace the next operation', async () => {
  const h = harness();
  const txId = 'a'.repeat(64);
  const ledger = { ...h.ledger, stages: { execute: { txId, feeSun: 5 } } };
  await h.api.writeOperationLedger(ledger);
  let unblock;
  let started;
  const waiting = new Promise(resolve => { started = resolve; });
  const check = h.api.reconcileRecordedContract('wallet', 'send_transfer', async () => {
    await new Promise(resolve => { unblock = resolve; started(); });
    return { id: txId, blockNumber: 9, receipt: { result: 'SUCCESS' } };
  });
  await waiting;
  await h.api.finishOperationLedger('wallet', 'send_transfer', txId);
  await h.api.writeOperationLedger({ ...h.ledger, approval: { ...h.ledger.approval, operationId: 'new-id' } });
  unblock();
  assert.equal(await check, null);
  assert.equal((await h.api.readOperationLedger('wallet', 'send_transfer')).approval.operationId, 'new-id');
});

test('a saved allowance is reconciled as an intermediate stage, not a completed Swap', async () => {
  const h = harness();
  const quote = { orderId: 'paid-order' };
  const purpose = 'swap';
  const txId = 'a'.repeat(64);
  await h.api.writeOperationLedger({ ...h.ledger, rentalReservedSun: 100,
    approval: { ...h.ledger.approval, purpose, quote } });
  h.values.set('recorded-transfer:v1:operation:wallet:swap:approval', JSON.stringify({ txId }));
  assert.equal(await h.api.readRenewablePaidSwap('wallet'), null);
  assert.equal(await h.api.reconcileRecordedContract('wallet', purpose, async () => assert.fail()), null);
  await h.api.reconcileRecordedContract('wallet', purpose, async () => ({
    id: txId, blockNumber: 42, fee: 3, receipt: { result: 'SUCCESS' },
  }), { stage: 'approval' });
  assert.equal((await h.api.readRenewablePaidSwap('wallet')).stages.approval.feeSun, 3);
  await assert.rejects(h.api.finishOperationLedger('wallet', purpose), /not confirmed/i);
});

test('a confirmed Swap approval with no rental can be rebound to a fresh authorized quote without signing again', async () => {
  const h = harness();
  const identity = JSON.stringify(['swap', 'wallet', 'usdt', '7', '3', { fromTokenId: 'usdt', toTokenId: 'trx' }]);
  const txId = 'a'.repeat(64);
  const old = { ...h.ledger.approval, purpose: 'swap', quote: null };
  await h.api.writeOperationLedger({ ...h.ledger, identity, approval: old, stages: { approval: { txId, feeSun: 3721400 } } });
  const next = { ...old, operationId: 'new', reuseApprovalFromOperationId: 'old-id', maxFeeSun: 20000000,
    feeSun: 4000000, paymentSun: 268000, quote: { orderId: 'new-rental' } };
  assert.equal((await h.api.readPendingWalletOperations('wallet')).swap.approvalConfirmed, true);
  const renewed = await h.api.renewSwapAfterApproval({ wallet: 'wallet', approval: next, identity });
  assert.equal(renewed.stages.approval.txId, txId);
  assert.equal(renewed.stages.approval.feeSun, 3721400);
  assert.equal(renewed.rentalReservedSun, 0);
  assert.equal(await h.api.isSupersededOperation(old), true);
  assert.equal((await h.api.readSwapAfterApproval('wallet')).approval.operationId, 'new');
});

test('a signed final Swap is never replaced as an approval-only operation', async () => {
  const h = harness();
  const identity = JSON.stringify(['swap', 'wallet', 'usdt', '7', '3', { fromTokenId: 'usdt', toTokenId: 'trx' }]);
  const txId = 'a'.repeat(64);
  const old = { ...h.ledger.approval, purpose: 'swap', quote: null };
  await h.api.writeOperationLedger({ ...h.ledger, identity, approval: old, stages: { approval: { txId, feeSun: 10 } } });
  h.values.set('recorded-transfer:v1:operation:wallet:swap:swap', JSON.stringify({ txId: 'b'.repeat(64) }));
  await assert.rejects(h.api.renewSwapAfterApproval({ wallet: 'wallet',
    approval: { ...old, operationId: 'new', reuseApprovalFromOperationId: 'old-id' }, identity }), /reconciliation/);
  assert.equal(await h.api.isSupersededOperation(old), false);
});

test('closing an approval-only swap removes the unfinished card but keeps the allowance audit record', async () => {
  const h = harness();
  const approval = { ...h.ledger.approval, purpose: 'swap', quote: null };
  const txId = 'a'.repeat(64);
  const receipt = { id: txId, blockNumber: 42, fee: 3, receipt: { result: 'SUCCESS' } };
  await h.api.writeOperationLedger({ ...h.ledger, approval, stages: { approval: { txId, feeSun: 3 } } });
  assert.equal(await h.api.archiveApprovalOnlySwap('wallet', 'wrong-id', txId, async () => assert.fail()), 'changed');
  assert.equal(await h.api.archiveApprovalOnlySwap('wallet', 'old-id', txId, async () => receipt), 'canceled');
  assert.equal((await h.api.readPendingWalletOperations('wallet')).swap, null);
  assert.equal(await h.api.isSupersededOperation(approval), true);
  assert.equal(JSON.parse(h.values.get('operation-closed:v1:wallet:swap:old-id')).stages.approval.txId, txId);
});

test('cancel leaves the record intact when the final swap is signed or an approval has no confirmed receipt', async () => {
  const h = harness();
  const approval = { ...h.ledger.approval, purpose: 'swap', quote: null };
  const txId = 'a'.repeat(64);
  await h.api.writeOperationLedger({ ...h.ledger, approval, stages: {} });
  h.values.set('recorded-transfer:v1:operation:wallet:swap:approval', JSON.stringify({ txId }));
  assert.equal(await h.api.archiveApprovalOnlySwap('wallet', 'old-id', txId, async () => ({})), 'pending');
  assert.equal((await h.api.readPendingWalletOperations('wallet')).swap.approvalTxId, txId);
  assert.equal(await h.api.archiveApprovalOnlySwap('wallet', 'old-id', txId, async () => {
    h.values.set('recorded-transfer:v1:operation:wallet:swap:swap', JSON.stringify({ txId: 'b'.repeat(64) }));
    return { id: txId, blockNumber: 42, receipt: { result: 'SUCCESS' } };
  }), 'submitted');
  assert.equal((await h.api.readPendingWalletOperations('wallet')).swap.txId, 'b'.repeat(64));
  assert.equal(await h.api.isSupersededOperation(approval), false);
});

test('history exposes each unfinished Buy, Ambassador registration, withdrawal and liquidity operation', async () => {
  const h = harness();
  for (const [index, purpose] of ['direct_buy', 'ambassador_registration', 'ambassador_withdraw', 'liquidity_execute'].entries()) {
    const operationId = 'op-' + index;
    const approval = { ...h.ledger.approval, purpose, operationId, quote: { orderId: 'ord-' + index } };
    await h.api.writeOperationLedger({ ...h.ledger, approval, rentalReservedSun: 10 });
    if (index === 2) h.values.set('recorded-transfer:v1:operation:wallet:ambassador_withdraw:execute',
      JSON.stringify({ txId: '9'.repeat(64) }));
  }
  const pending = await h.api.readPendingWalletOperations('wallet');
  assert.equal(JSON.stringify(pending.contracts), JSON.stringify([
    { purpose: 'direct_buy', operationId: 'op-0', orderId: 'ord-0' },
    { purpose: 'ambassador_registration', operationId: 'op-1', orderId: 'ord-1' },
    { purpose: 'ambassador_withdraw', operationId: 'op-2', orderId: 'ord-2', txId: '9'.repeat(64) },
    { purpose: 'liquidity_execute', operationId: 'op-3', orderId: 'ord-3' },
  ]));
});

test('history keeps an interrupted BUY visible after restart, before a rental or contract hash exists', async () => {
  const h = harness();
  const approval = { ...h.ledger.approval, purpose: 'direct_buy', quote: { orderId: 'reserved-order' } };
  await h.api.writeOperationLedger({ ...h.ledger, approval, identity: JSON.stringify(['buy', 'contract', 19000000]) });
  const [buy] = (await h.api.readPendingWalletOperations('wallet')).contracts;
  assert.equal(buy?.purpose, 'direct_buy');
  assert.equal(buy?.operationId, 'old-id');
  assert.equal(buy?.orderId, 'reserved-order');
  assert.equal(buy?.buyAmountSun, 19000000);
  assert.equal(buy?.txId, undefined);
});

test('history exposes a legacy BUY with a rental but without an execution ledger', async () => {
  const h = harness();
  h.values.set('pending-rental:v1:wallet:direct_buy', JSON.stringify({
    wallet: 'wallet', purpose: 'direct_buy', mode: 'tronix', orderId: 'legacy-buy-order',
  }));
  const [buy] = (await h.api.readPendingWalletOperations('wallet')).contracts;
  assert.equal(buy?.purpose, 'direct_buy');
  assert.equal(buy?.orderId, 'legacy-buy-order');
  assert.equal(buy?.txId, undefined);
  assert.equal((await h.api.readPendingWalletOperations('other-wallet')).contracts.length, 0);
});

test('closing an unsigned BUY is scoped to its original operation and invalidates its stale approval', async () => {
  const h = harness();
  const approval = { ...h.ledger.approval, purpose: 'direct_buy', quote: { orderId: 'never-paid' } };
  await h.api.writeOperationLedger({ ...h.ledger, approval });
  const prepare = async () => assert.fail('an unused quote without a journal needs no broker request');
  assert.equal(await h.api.archiveUnsentBuy('wallet', { operationId: 'different', orderId: 'never-paid' }, prepare), 'changed');
  assert.equal(await h.api.archiveUnsentBuy('wallet', { operationId: 'old-id', orderId: 'never-paid' }, prepare), 'canceled');
  assert.equal(await h.api.isSupersededOperation(approval), true);
  assert.equal((await h.api.readPendingWalletOperations('wallet')).contracts.length, 0);
});

test('closing a legacy BUY cannot erase a signed transaction or skip a rental check', async () => {
  const h = harness();
  const rental = 'pending-rental:v1:wallet:direct_buy';
  const txKey = 'recorded-transfer:v1:operation:wallet:direct_buy:execute';
  h.values.set(rental, JSON.stringify({ wallet: 'wallet', purpose: 'direct_buy', mode: 'tronix', orderId: 'legacy' }));
  h.values.set(txKey, JSON.stringify({ txId: 'b'.repeat(64) }));
  assert.equal(await h.api.archiveUnsentBuy('wallet', { orderId: 'legacy' }, async () => assert.fail()), 'submitted');
  h.values.delete(txKey);
  assert.equal(await h.api.archiveUnsentBuy('wallet', { orderId: 'legacy' }, async () => {
    throw new Error('Network status unknown');
  }), 'pending');
  assert.ok(h.values.has(rental));
  assert.equal(await h.api.archiveUnsentBuy('wallet', { orderId: 'legacy' }, async quote => {
    assert.equal(quote.orderId, 'legacy');
    return () => h.storage.removeItem(rental);
  }), 'canceled');
  assert.equal((await h.api.readPendingWalletOperations('wallet')).contracts.length, 0);
});

test('a BUY that cannot archive its final receipt remains actionable even after a success notice', async () => {
  const h = harness();
  const txId = 'd'.repeat(64);
  await h.api.writeOperationLedger({ ...h.ledger, approval: { ...h.ledger.approval, purpose: 'direct_buy' },
    identity: JSON.stringify(['buy', 'contract', 19000000]), stages: { execute: { txId, feeSun: 7 } } });
  h.values.set(`seen-final-receipt:v1:wallet:${txId}`, 'confirmed');
  const [buy] = (await h.api.readPendingWalletOperations('wallet')).contracts;
  assert.equal(buy?.txId, txId);
  assert.equal(await h.api.reconcileFinalOperationLedger('wallet', 'direct_buy', txId, {
    id: txId, blockNumber: 101, fee: 7, receipt: { result: 'SUCCESS' },
  }, async () => {}), true);
  assert.equal((await h.api.readPendingWalletOperations('wallet')).contracts.length, 0);
  assert.equal(await h.api.readOperationLedger('wallet', 'direct_buy'), null);
});

test('history stops asking for attention when the exact final hash is confirmed for other operations', async () => {
  const purposes = ['send_transfer', 'swap', 'ambassador_registration', 'ambassador_withdraw', 'liquidity_execute'];
  for (const purpose of purposes) {
    const h = harness();
    const outgoing = 'b'.repeat(64);
    const approvalHash = 'a'.repeat(64);
    const stage = purpose === 'swap' ? 'swap' : 'execute';
    const identity = purpose === 'send_transfer'
      ? JSON.stringify(['send', 'token', 'receiver', '1000000'])
      : purpose === 'swap' ? JSON.stringify(['swap', 'wallet', 'token', '1', '3', { toTokenId: 'trx' }]) : purpose;
    const approval = { ...h.ledger.approval, purpose, quote: { orderId: 'original-lease' } };
    await h.api.writeOperationLedger({ ...h.ledger, approval, identity, rentalReservedSun: 1 });
    const journalKey = `recorded-transfer:v1:operation:wallet:${purpose}:${stage}`;
    h.values.set(journalKey, JSON.stringify({ txId: outgoing }));
    const findPending = async () => {
      const data = await h.api.readPendingWalletOperations('wallet');
      return purpose === 'swap' ? data.swap : purpose === 'send_transfer' ? data.send :
        data.contracts.find(row => row.purpose === purpose) ?? null;
    };
    h.values.set(`seen-final-receipt:v1:wallet:${approvalHash}`, 'confirmed');
    h.values.set(`seen-final-receipt:v1:other-wallet:${outgoing}`, 'confirmed');
    assert.equal((await findPending()).txId, outgoing, purpose);
    h.values.set(`seen-final-receipt:v1:wallet:${outgoing}`, 'confirmed');
    assert.equal(await findPending(), null, purpose);
    assert.ok(h.values.has(journalKey), 'history read must not delete the duplicate-send guard');
  }
});

test('native SEND disappears from attention for the same confirmed hash, not merely on broadcast', async () => {
  const h = harness();
  const txId = 'B'.repeat(64);
  h.values.set('recorded-transfer:v1:send:wallet', JSON.stringify({ txId,
    identity: JSON.stringify(['wallet', 'trx', 'receiver', '3']) }));
  assert.equal((await h.api.readPendingWalletOperations('wallet')).send.txId, txId);
  h.values.set(`seen-final-receipt:v1:wallet:${txId.toLowerCase()}`, 'confirmed');
  assert.equal((await h.api.readPendingWalletOperations('wallet')).send, null);
});

test('a failed final Swap leaves pending history only after a matching solid receipt', async () => {
  const h = harness();
  const approval = { ...h.ledger.approval, purpose: 'swap', quote: { orderId: 'old-order' } };
  const txId = 'b'.repeat(64);
  const stageKey = 'recorded-transfer:v1:operation:wallet:swap:swap';
  const receipt = { id: txId, blockNumber: 42, fee: 4, receipt: { result: 'REVERT' } };
  await h.api.writeOperationLedger({ ...h.ledger, approval, stages: {} });
  h.values.set(stageKey, JSON.stringify({ txId }));
  assert.equal(await h.api.reconcileFinalOperationLedger('wallet', 'swap', txId, { ...receipt, id: 'c'.repeat(64) },
    async () => assert.fail('must not detach on a different receipt'), 'failed'), false);
  assert.equal((await h.api.readPendingWalletOperations('wallet')).swap.txId, txId);
  assert.equal(await h.api.reconcileFinalOperationLedger('wallet', 'swap', txId, receipt,
    async orderId => assert.equal(orderId, 'old-order'), 'failed'), true);
  assert.equal((await h.api.readPendingWalletOperations('wallet')).swap, null);
  assert.ok(!h.values.has(stageKey));
  assert.equal(await h.api.isSupersededOperation(approval), true);
});

test('equivalent decimal formatting resumes the paid swap without changing its economic intent', () => {
  const { api } = harness();
  const original = JSON.stringify(['swap', 'wallet', 'usdt', '5', '3', { toTokenId: 'trx' }]);
  const intent = { wallet: 'wallet', source: 'usdt', targetTokenId: 'trx', amount: '005,00', slippage: '3.00' };
  assert.equal(api.matchesPaidSwapIntent(original, intent), true);
  assert.equal(api.matchesPaidSwapIntent(original, { ...intent, amount: '5.000001' }), false);
  assert.equal(api.matchesPaidSwapIntent(original, { ...intent, slippage: '3.01' }), false);
});

test('closing a delivered rental without a final swap preserves history and invalidates the old approval', async () => {
  const h = harness();
  const quote = { orderId: 'paid-order' };
  const approval = { ...h.ledger.approval, purpose: 'swap', quote };
  await h.api.writeOperationLedger({ ...h.ledger, approval, rentalReservedSun: 100 });
  assert.equal(await h.api.archiveUnsentSwap('wallet', 'old-id', 'paid-order', async () => {
    assert.equal(h.api.isExecutingContract('wallet'), true, 'closing must exclude a concurrent broadcast');
  }), true);
  assert.equal(h.api.isExecutingContract('wallet'), false);
  assert.equal(await h.api.readOperationLedger('wallet', 'swap'), null);
  assert.equal(await h.api.isSupersededOperation(approval), true);
  assert.ok([...h.values.keys()].some(key => key.startsWith('operation-closed:v1:')));
});

test('closing a swap refuses both a recorded final signature and a stale order', async () => {
  const h = harness();
  const approval = { ...h.ledger.approval, purpose: 'swap', quote: { orderId: 'paid-order' } };
  await h.api.writeOperationLedger({ ...h.ledger, approval, rentalReservedSun: 100 });
  assert.equal(await h.api.archiveUnsentSwap('wallet', 'old-id', 'different-order', async () => assert.fail()), false);
  h.values.set('recorded-transfer:v1:operation:wallet:swap:swap', JSON.stringify({ txId: 'b'.repeat(64) }));
  assert.equal(await h.api.archiveUnsentSwap('wallet', 'old-id', 'paid-order', async () => assert.fail()), false);
  assert.ok(await h.api.readOperationLedger('wallet', 'swap'));
});
