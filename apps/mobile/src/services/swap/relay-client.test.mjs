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
  let posts = 0;
  vm.runInNewContext(ts.transpileModule(contents, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText, {
    exports, require: key => {
      assert.ok(libs[key], key);
      return libs[key];
    },
    fetch: async (_url, request) => {
      if (request.method !== 'POST') return { ok: false, status: 404 };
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
  assert.equal([...metadata.values()].some(s => s.includes('spendable') || s.includes(secret)), false);
  await assert.rejects(exports.handoffSwap({ ...envelope, id: 'c'.repeat(36) }, secret, proof), /progress/i);
  assert.equal(posts, 1);
});
