import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as receiptHelpers from './confirmation-poll.ts';

function load(values = new Map(), beforeWrite = () => {}, afterRemove = () => {}) {
  const module = { exports: {} };
  const storage = {
    async getItem(key) { return values.get(key) ?? null; },
    async setItem(key, value) { beforeWrite(); values.set(key, value); },
    async removeItem(key) { values.delete(key); afterRemove(key); },
  };
  const code = ts.transpileModule(readFileSync(new URL('./recorded-transfer.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, require: name =>
    name === './confirmation-poll' ? receiptHelpers : storage });
  return module.exports;
}

test('a confirmed older token transfer releases the journal without sending the new transfer', async () => {
  const id = 'a'.repeat(64), key = 'send:wallet';
  const old = JSON.stringify(['wallet', 'token', 'previous', '500']);
  const next = JSON.stringify(['wallet', 'trx', 'new', '1']);
  const values = new Map([['recorded-transfer:v1:' + key, JSON.stringify({version:1, identity:old, txId:id})]]);
  const api = load(values);
  const outcome = await api.reconcilePreviousSend({
    wallet: 'wallet', nextIdentity: next, readReceipt: async hash => ({ id: hash, blockNumber: 3, receipt: { result: 'SUCCESS' } }),
    finalize: async hash => assert.equal(hash, id),
  });
  assert.equal(outcome, 'confirmed');
  assert.equal(await api.getRecordedTransfer(key), null);
});

test('the final outgoing hash is handed off without waiting to broadcast, never for approval or rent', async () => {
  const values = new Map();
  const api = load(values);
  const events = [];
  api.setOutgoingPushRegistration(async (event) => {
    assert.equal((await api.getRecordedTransfer(event.purpose === 'swap' ? 'operation:wallet:swap:swap' : 'send:wallet')).txId, event.hash);
    events.push([event.wallet, event.hash, event.purpose]);
    if (event.purpose === 'swap') await new Promise(() => {});
    throw new Error('push API unavailable');
  });
  const cases = [
    ['operation:wallet:swap:approval', 'a'], ['rental:wallet:order-1', 'b'],
    ['operation:wallet:swap:swap', 'c'], ['send:wallet', 'd'],
  ];
  for (const [key, byte] of cases) {
    const hash = byte.repeat(64);
    await api.runRecordedTransfer({ key, identity: JSON.stringify(['wallet','trx','recipient','1']),
      send: async before => { await before(hash); events.push(['broadcast', byte]); },
      confirm: async () => {},
    });
  }
  assert.deepEqual(events.filter(event => event[0] === 'wallet'), [
    ['wallet','c'.repeat(64),'swap'], ['wallet','d'.repeat(64),'send_transfer'],
  ]);
  assert.deepEqual(events.filter(event => event[0] === 'broadcast').map(event => event[1]), ['a','b','c','d']);
});

test('a missing receipt or same intent must not release a recorded transfer', async () => {
  const id = 'a'.repeat(64), key = 'send:wallet';
  const identity = JSON.stringify(['wallet', 'token', 'previous', '500']);
  const values = new Map([['recorded-transfer:v1:' + key, JSON.stringify({version:1, identity, txId:id})]]);
  const api = load(values);
  const options = {wallet:'wallet', nextIdentity:'different', readReceipt:async()=>({}), finalize:async()=>assert.fail('pending')};
  assert.equal(await api.reconcilePreviousSend(options), 'pending');
  assert.equal(await api.reconcilePreviousSend({...options, nextIdentity:identity, readReceipt:async()=>assert.fail('same intent')}), 'same');
  assert.equal((await api.getRecordedTransfer(key)).txId, id);
});

test('Check status finds and finalizes the inner SEND hash when the outer record was never written', async () => {
  const id = 'a'.repeat(64), values = new Map();
  const api = load(values);
  const checked = await api.checkRecordedSend({ wallet:'wallet', nextIdentity:'current incomplete draft',
    contract: {txId:id}, readReceipt: async hash => ({id:hash,blockNumber:9,receipt:{result:'SUCCESS'}}),
    finalize: async (txId, receipt) => { assert.equal(txId,id); assert.equal(receipt.id,txId); return true; } });
  assert.deepEqual(JSON.parse(JSON.stringify(checked)), {status:'confirmed',txId:id,belongsToCurrent:true});
});

test('Check status uses the saved hash, not a new intent or a conflicting stage', async () => {
  const id = 'a'.repeat(64), other = 'b'.repeat(64), identity = JSON.stringify(['wallet','token','receiver','5.52']);
  const values = new Map([['recorded-transfer:v1:send:wallet', JSON.stringify({version:1, identity, txId:id})]]);
  const api = load(values);
  const input = { wallet:'wallet', expectedTxId:id, readReceipt: async () => assert.fail('conflicting hash'), finalize: async () => assert.fail() };
  assert.equal((await api.checkRecordedSend({...input,contract:{txId:other}})).status,'pending');
  assert.equal((await api.getRecordedTransfer('send:wallet')).txId,id);
});

test('a solid failed SEND is archived and releases the old hash, not the different draft', async () => {
  const id = 'a'.repeat(64), key = 'send:wallet';
  const identity = JSON.stringify(['wallet', 'token', 'receiver', '5']);
  const values = new Map([['recorded-transfer:v1:' + key, JSON.stringify({version:1, identity, txId:id})]]);
  const api = load(values);
  let attempts = 0;
  const checked = await api.checkRecordedSend({ wallet:'wallet', nextIdentity:'new',
    readReceipt: async hash => ({ id: hash, blockNumber: 13, receipt: {result: 'OUT_OF_ENERGY'} }),
    finalize: async () => assert.fail('not successful'),
    finalizeFailed: async (hash, receipt) => { assert.equal(hash,id); assert.equal(receipt.id,id); ++attempts; return true; } });
  assert.equal(checked.status, 'failed');
  assert.equal(checked.belongsToCurrent, false);
  assert.equal(await api.getRecordedTransfer(key), null);
  assert.equal(attempts, 1);
  assert.equal(JSON.parse(values.get(`recorded-send-failure:v1:wallet:${id}`)).identity, identity);
});

test('concurrent acknowledgments for a previous hash cannot delete a newer signed SEND', async () => {
  const oldId = 'a'.repeat(64), newId = 'b'.repeat(64), key = 'send:wallet';
  const storageKey = 'recorded-transfer:v1:' + key;
  const encode = (txId) => JSON.stringify({version:1, identity:'send intent', txId});
  const values = new Map([[storageKey, encode(oldId)]]);
  let replaced = false;
  const api = load(values, undefined, removed => {
    if (removed === storageKey && !replaced) {
      replaced = true;
      values.set(storageKey, encode(newId));
    }
  });
  await Promise.allSettled([api.acknowledgeRecordedTransfer(key, oldId), api.acknowledgeRecordedTransfer(key, oldId)]);
  assert.equal((await api.getRecordedTransfer(key))?.txId, newId);
});

test('an older inner-only receipt releases recovery without completing a different draft', async () => {
  const id = 'a'.repeat(64);
  const intent = JSON.stringify(['send', 'token', 'receiver', '2000000']);
  const api = load();
  const checked = await api.checkRecordedSend({ wallet: 'wallet',
    contract: { txId: id, identity: intent },
    matchesCurrentContract: async saved => { assert.equal(saved, intent); return false; },
    readReceipt: async hash => ({ id: hash, blockNumber: 9, receipt: { result: 'SUCCESS' } }),
    finalize: async hash => { assert.equal(hash, id); return true; },
  });
  assert.equal(checked.status, 'confirmed');
  assert.equal(checked.belongsToCurrent, false);
});

test('formatting the same transfer amount differently does not turn recovery into a fresh SEND', async () => {
  const id = 'a'.repeat(64);
  const values = new Map([['recorded-transfer:v1:send:wallet', JSON.stringify({
    version: 1, identity: JSON.stringify(['wallet', 'token', 'receiver', '1.000']), txId: id,
  })]]);
  const api = load(values);
  const checked = await api.checkRecordedSend({ wallet: 'wallet',
    nextIdentity: JSON.stringify(['wallet', 'token', 'receiver', '01']),
    readReceipt: async hash => ({ id: hash, blockNumber: 9, receipt: { result: 'SUCCESS' } }),
    finalize: async () => true,
  });
  assert.equal(checked.status, 'confirmed');
  assert.equal(checked.belongsToCurrent, true);
  assert.equal(await api.getRecordedTransfer('send:wallet'), null);
});

test('checking an active SEND before its hash is saved reports pending without reading a receipt', async () => {
  const api = load();
  const checked = await api.checkRecordedSend({ wallet: 'wallet', isBusy: () => true,
    readReceipt: async () => assert.fail('no hash yet'), finalize: async () => assert.fail('active SEND'),
  });
  assert.equal(checked.status, 'pending');
  assert.equal(checked.txId, undefined);
});

test('an opened history entry can check its own receipt after cleanup without touching a new send', async () => {
  const id = 'a'.repeat(64);
  const api = load();
  const result = await api.checkRecordedSend({ wallet:'wallet', expectedTxId:id,
    readReceipt: async hash => ({id:hash,blockNumber:9,receipt:{result:'SUCCESS'}}),
    finalize: async () => assert.fail('there is no matching journal to clean') });
  assert.equal(result.status,'confirmed');
  assert.equal(result.belongsToCurrent,true);
});

test('lost broadcast response and restart resume the original hash without signing or paying again', async () => {
  const values = new Map();
  const first = load(values);
  let sends = 0;
  const input = {
    key: 'rent-1', identity: 'wallet:order-1',
    send: async beforeBroadcast => { sends++; await beforeBroadcast('a'.repeat(64)); throw new Error('Network lost'); },
    confirm: async txId => ({ txId }),
  };
  await assert.rejects(first.runRecordedTransfer(input), /Network lost/);
  const result = await load(values).runRecordedTransfer(input);
  assert.equal(result.txId, 'a'.repeat(64));
  assert.equal(sends, 1);
});

test('concurrent approval sends once and confirmation failure remains recoverable', async () => {
  const api = load();
  let sends = 0;
  let ready = false;
  const input = {
    key: 'transfer', identity: 'wallet:token:recipient:1',
    send: async persist => { sends++; await persist('b'.repeat(64)); },
    confirm: async txId => { if (!ready) throw new Error('Pending'); return { txId }; },
  };
  const results = await Promise.allSettled([api.runRecordedTransfer(input), api.runRecordedTransfer(input)]);
  assert.ok(results.every(result => result.status === 'rejected'));
  ready = true;
  assert.equal((await api.runRecordedTransfer(input)).txId, 'b'.repeat(64));
  assert.equal(sends, 1);
});

test('storage failure stops broadcast and mismatched intent cannot reuse payment', async () => {
  const values = new Map();
  let broadcasts = 0;
  const input = {
    key: 'payment', identity: 'wallet:order',
    send: async persist => { await persist('c'.repeat(64)); broadcasts++; },
    confirm: async txId => ({ txId }),
  };
  await assert.rejects(load(values, () => { throw new Error('Storage unavailable'); }).runRecordedTransfer(input));
  assert.equal(broadcasts, 0);
  const api = load(values);
  await api.runRecordedTransfer(input);
  await assert.rejects(api.runRecordedTransfer({ ...input, identity: 'other-wallet:order' }));
  assert.equal(broadcasts, 1);
});

test('corrupt storage fails closed and successful acknowledgement allows a new intended transfer', async () => {
  const values = new Map([['recorded-transfer:v1:send', '{broken']]);
  const api = load(values);
  let sends = 0;
  const input = { key: 'send', identity: 'intent', context: { amount: '1' },
    send: async persist => { sends++; await persist('d'.repeat(64), { txID: 'd'.repeat(64) }); },
    confirm: async (txId, signed) => { assert.equal(signed.txID, txId); return { txId }; },
  };
  await assert.rejects(api.runRecordedTransfer(input));
  assert.equal(sends, 0);
  values.clear();
  await api.runRecordedTransfer(input);
  assert.equal((await api.getRecordedTransfer('send')).context.amount, '1');
  await assert.rejects(api.acknowledgeRecordedTransfer('send', 'e'.repeat(64)));
  await api.acknowledgeRecordedTransfer('send', 'd'.repeat(64));
  await api.runRecordedTransfer({ ...input, identity: 'new-intent' });
  assert.equal(sends, 2);
});
