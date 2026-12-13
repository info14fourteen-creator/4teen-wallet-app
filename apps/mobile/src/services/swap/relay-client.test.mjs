import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

test('ambiguous handoff leaves the exact intent reserved without persisting signed bytes', async () => {
  const path = new URL('./relay-client.ts', import.meta.url);
  let contents;
  try { contents = readFileSync(path, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  assert.ok(contents, 'relay client must durably reserve the job before network IO');
  const exports = {};
  const metadata = new Map(), secure = new Map();
  const mockStorage = {
    getItem: async k => metadata.get(k) ?? null,
    setItem: async (k, v) => { metadata.set(k, v); },
    removeItem: async k => { metadata.delete(k); },
  };
  const mockSecure = {
    getItemAsync: async k => secure.get(k) ?? null,
    setItemAsync: async (k, v) => { secure.set(k, v); },
    deleteItemAsync: async k => { secure.delete(k); },
  };
  const libs = {
    '../../config/tron': { FOURTEEN_API_BASE_URL: 'https://relay.invalid' },
    '../../privacy/async-storage': mockStorage,
    '../../privacy/secure-store': mockSecure,
  };
  let posts = 0, statusReply;
  vm.runInNewContext(ts.transpileModule(contents, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText, {
    exports, require: key => {
      assert.ok(libs[key], key);
      return libs[key];
    },
    fetch: async (_url, request) => {
      if (request.method !== 'POST') return statusReply ?? { ok: false, status: 404 };
      posts++;
      assert.equal(metadata.size, 1);
      assert.equal(secure.size, 1);
      throw Error('connection closed');
    },
    AbortController, Date, setTimeout, clearTimeout,
  });
  const id = 'a'.repeat(36), wallet = 'fixtureWallet', txID = 'a'.repeat(64);
  const envelope = { id, wallet, expiresAt: Date.now() + 5000, order: { id: 'original' },
    steps: { swap: { txID, signature: ['spendable'] } } };
  const secret = 'b'.repeat(64), proof = 'not-a-live-signature';
  const first = await exports.handoffSwap(envelope, secret, proof);
  assert.equal(first.state, 'pending');
  assert.equal((await exports.getActiveRelaySwap(wallet)).txId, txID);
  assert.equal((await exports.getRelaySwapForHistory(wallet, id)).txId, txID);
  assert.equal(await exports.getRelaySwapForHistory(wallet, 'c'.repeat(36)), null, 'stale history is not redirected to a newer job');
  assert.equal(await exports.getRelaySwapForHistory('otherWallet', id), null);
  assert.equal([...metadata.values()].some(s => s.includes('spendable') || s.includes(secret)), false);
  await assert.rejects(exports.handoffSwap({ ...envelope, id: 'c'.repeat(36) }, secret, proof), /progress/i);
  assert.equal(posts, 1);
  const reply = (state, extra = {}) => ({ ok: true, json: async () => ({ id, txId: txID,
    state, stage: 'payment', orderId: 'original', paymentAttempted: true, paymentTxId: 'd'.repeat(64), ...extra }) });
  statusReply = reply('pending', { stopRequested: true, paymentOutcome: 'unknown' });
  const stopped = await exports.getRelaySwapStatus(wallet, first, true);
  assert.equal(stopped.state, 'pending');
  assert.equal(stopped.stopRequested, true);
  assert.equal(stopped.paymentOutcome, 'unknown');
  assert.equal(exports.retainPaidRelay(first, stopped), true);
  for (const paymentOutcome of ['absent', 'failed', 'not-attempted']) {
    statusReply = reply('cancelled', { paymentOutcome, stopRequested: true });
    const terminal = await exports.getRelaySwapStatus(wallet, first);
    assert.equal(exports.retainPaidRelay(first, terminal), false, paymentOutcome);
  }
  statusReply = reply('cancelled');
  assert.equal(exports.retainPaidRelay(first, await exports.getRelaySwapStatus(wallet, first)), true,
    'old terminal responses with an attempt but no outcome remain protected');
  assert.equal(exports.relayStatusUnresolved(first, { state: 'expired', paymentOutcome: 'unknown' }), true);
  assert.equal(exports.relayStatusUnresolved(first, { state: 'expired', paymentAttempted: true }), true);
  assert.equal(exports.relayStatusUnresolved(first, { state: 'cancelled', paymentOutcome: 'paid', approvalOutcome: 'unknown' }), true);
  assert.equal(exports.relayStatusUnresolved(first, { state: 'expired', paymentOutcome: 'absent' }), false);
  statusReply = reply('cancelled', { paymentAttempted: false, paymentOutcome: 'paid' });
  assert.equal(exports.retainPaidRelay(first, await exports.getRelaySwapStatus(wallet, first)), true,
    'a durable paid outcome is not lost when the legacy flag is absent');
  statusReply = { ok: false, status: 404 };
  assert.equal(await exports.getRelaySwapStatus(wallet, { ...first, expiresAt: 1 }), null,
    '404 after local expiry is not transaction finality');
  assert.equal((await exports.getActiveRelaySwap(wallet)).id, id);
  assert.equal(await exports.finalizeCancelledRelay(wallet, first, { state: 'cancelled', paymentOutcome: 'paid' }), false,
    'cannot clear paid recovery without the original payment hash');
  assert.equal((await exports.getActiveRelaySwap(wallet)).id, id);
  statusReply = reply('cancelled', { paymentOutcome: 'paid', stopRequested: true });
  assert.equal(await exports.finalizeCancelledRelay(wallet, first, await exports.getRelaySwapStatus(wallet, first)), true);
  assert.equal(await exports.getActiveRelaySwap(wallet), null);
  const archived = await exports.getCancelledPaidRelay(wallet, id);
  assert.equal(archived.orderId, 'original');
  assert.equal(archived.paymentTxId, 'd'.repeat(64));
  assert.equal(archived.txId, txID);
  assert.equal(archived.recovery, undefined, 'an accounting receipt cannot revive the cancelled swap');
});

test('an ambiguous token Send uses a separate typed relay and cannot send a second payment', async () => {
  const source = readFileSync(new URL('./relay-client.ts', import.meta.url), 'utf8');
  const exports = {}, metadata = new Map(), secrets = new Map(), posts = [];
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText, {
    exports, require: key => ({
      '../../config/tron': { FOURTEEN_API_BASE_URL: 'https://relay.invalid' },
      '../../privacy/async-storage': { getItem: async k => metadata.get(k), setItem: async (k, v) => metadata.set(k, v) },
      '../../privacy/secure-store': { setItemAsync: async (k, v) => secrets.set(k, v) },
    })[key],
    fetch: async (url, request) => { posts.push(url); assert.equal(request.method, 'POST'); throw Error('lost response'); },
    AbortController, Date, setTimeout, clearTimeout,
  });
  const wallet = 'fixtureWallet', txID = 'a'.repeat(64);
  const envelope = { id: 'b'.repeat(36), wallet, kind: 'send_transfer', expiresAt: Date.now() + 5000,
    order: { id: 'ord_fixture' }, steps: { swap: { txID, signature: ['spendable'] }, payment: { txID: 'd'.repeat(64) } } };
  const secret = 'c'.repeat(64);
  const first = await exports.submitTokenSend(envelope, secret, 'fixture-proof');
  assert.equal(first.state, 'pending');
  assert.equal((await exports.getActiveTokenSend(wallet)).txId, txID);
  assert.equal(await exports.getActiveRelaySwap(wallet), null);
  assert.equal([...metadata.values()].some(value => value.includes('spendable') || value.includes(secret)), false);
  await assert.rejects(exports.submitTokenSend({ ...envelope, id: 'e'.repeat(36) }, secret, 'fixture-proof'), /progress/i);
  assert.deepEqual(posts, ['https://relay.invalid/operation-relay/jobs']);
});
