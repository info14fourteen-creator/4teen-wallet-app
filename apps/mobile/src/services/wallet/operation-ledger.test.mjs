import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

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
    if (name === './recorded-transfer') return { acknowledgeRecordedTransfer: async () => {} };
    throw new Error(name);
  } });
  const ledger = { identity: 'old', approval: { wallet: 'wallet', purpose: 'send_transfer', operationId: 'old-id' },
    rentalReservedSun: 0, stages: {} };
  const key = 'operation-fee:v1:wallet:send_transfer';
  return { values, storage, ledger, key, api: module.exports };
}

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
