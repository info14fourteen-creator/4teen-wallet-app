import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { createHash } from 'node:crypto';
import { TronWeb, Trx } from 'tronweb';
import * as drafts from './relay-drafts.ts';

const mockPlanner = { CONTRACT_RELAY_KINDS: ['direct_buy', 'ambassador_registration', 'ambassador_withdraw', 'liquidity_execute'] };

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
    '../wallet/contract-relay-planner': mockPlanner,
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
      '../wallet/contract-relay-planner': mockPlanner,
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

const privateKey = '0'.repeat(63) + '1';
const owner = TronWeb.address.fromPrivateKey(privateKey);
const ttl = 60_000;
const makePlan = (kind = 'direct_buy', id = 'a45d7eed-280a-4b20-8644-43801f82cb7d') => ({
  id, wallet: owner, kind, intent: kind === 'direct_buy' ? { callValueSun: 5_000_000 } : {},
  energy: 65_000, bandwidth: 400, energyPriceSun: 100, bandwidthPriceSun: 1000, feeLimitSun: 7_500_000,
  estimatedBurnSun: 6_900_000, burnBudgetSun: 6_900_000, paymentBurnSun: 0, feeBudgetSun: 7_900_000,
  expiresAt: Date.now() + ttl, quote: null,
});
const walletStoreKey = (wallet, kind) => `operation-relay:contract:v2:${wallet}:${kind}`;
const token = 'TMLXiCW2ZAkvjmn79ZXa4vdHX5BE3n9x4A';
const controller = 'TF8yhohRfMxsdVRr7fFrYLh5fxK8sAFkeZ';
const liquidity = 'TWfUee6qFV91t7KbFdYLEfpi8nprUaJ7dc';
const paymentAddress = 'TCo75zcxTuWn5nnFqZUeK5socdVnG11f2T';

function contractHarness(state = { metadata: new Map(), secrets: new Map() }) {
  const exports = {};
  const { metadata, secrets } = state;
  const posts = [], statusCalls = [];
  const actor = { revision: 0, active: false };
  const storage = { getItem: async k => metadata.get(k) ?? null,
    setItem: async (k, v) => { metadata.set(k, v); }, removeItem: async k => { metadata.delete(k); } };
  const secure = { getItemAsync: async k => secrets.get(k) ?? null,
    setItemAsync: async (k, v) => { secrets.set(k, v); }, deleteItemAsync: async k => { secrets.delete(k); } };
  const config = { FOURTEEN_API_BASE_URL: 'https://relay.invalid' };
  const load = (url, exports, libs, context = {}) => vm.runInNewContext(ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, {
    exports, require: key => { assert.ok(libs[key], key); return libs[key]; },
    AbortController, Date, setTimeout, clearTimeout, ...context,
  });
  const planner = {};
  const plannerPath = new URL('../wallet/contract-relay-planner.ts', import.meta.url);
  load(plannerPath, planner, { '../../config/tron': config, tronweb: { TronWeb }, '../swap/relay-drafts': drafts });
  let reply = { ok: false, status: 404 };
  let postStatus;
  load(new URL('./relay-client.ts', import.meta.url), exports, {
    '../wallet/contract-relay-planner': planner,
    '../../config/tron': config, '../../privacy/async-storage': storage, '../../privacy/secure-store': secure,
    './relay-drafts': drafts, '../tron/api': { FOURTEEN_CONTRACT: token },
    '../ambassador': { FOURTEEN_CONTROLLER_ADDRESS: controller },
    '../liquidity-controller': { LIQUIDITY_BOOTSTRAPPER_ADDRESS: liquidity },
    '../wallet/approved-operation': { withApprovedSigning: async fn => {
      actor.active = true;
      try { return await fn(actor.revision); } finally { actor.active = false; }
    } },
    'expo-crypto': { getRandomBytes: size => new Uint8Array(size).fill(33), CryptoDigestAlgorithm: { SHA256: 'SHA256' },
      digestStringAsync: async (_, data) => createHash('sha256').update(data).digest('hex') },
  }, {
    fetch: async (url, request) => {
      if (request.method !== 'POST') {
        statusCalls.push({ url, method: request.method, auth: request.headers.Authorization });
        return reply;
      }
      posts.push({ url, body: JSON.parse(request.body), auth: request.headers.Authorization,
        durable: [...metadata.values()].some(entry => entry.includes(JSON.parse(request.body).envelope.id)),
        secretDurable: [...secrets.values()].includes(request.headers.Authorization.slice(7)) });
      if (postStatus) return { ok: false, status: postStatus };
      throw Error('response lost');
    },
  });
  const tron = new TronWeb({ fullHost: 'https://no-network.invalid' });
  tron.fullNode.request = async path => assert.fail(`Unexpected network request: ${path}`);
  tron.trx.getCurrentRefBlockParams = async () => ({ ref_block_bytes: '1234', ref_block_hash: '0011223344556677',
    expiration: Date.now() + 55_000, timestamp: Date.now() });
  tron.trx.getBalance = async () => 15_000_000;
  const sign = tron.trx.sign.bind(tron.trx), signMessage = tron.trx.signMessageV2.bind(tron.trx);
  tron.trx.sign = (...args) => { assert.equal(actor.active, true); return sign(...args); };
  tron.trx.signMessageV2 = (...args) => { assert.equal(actor.active, true); return signMessage(...args); };
  return { api: exports, state, actor, posts, statusCalls, tron, setStatus: value => { reply = value; },
    conflict: () => { postStatus = 409; },
    handoff: (plan = makePlan()) => exports.handoffContractOperation({ tron, owner, privateKey, plan }),
  };
}

test('contract handoff signs the v2 proof and persists only the resumable handle before POST', async () => {
  const h = contractHarness();
  assert.equal(typeof h.api.handoffContractOperation, 'function');
  const plan = { ...makePlan(), burnBudgetSun: 400_000, paymentBurnSun: 300_000, feeBudgetSun: 9_650_000,
    quote: { wallet: owner, mode: 'tronix', purpose: 'direct_buy', paymentAddress,
      amountSun: '1500000', amountTrx: '1.5', energyQuantity: 65_000, bandwidthQuantity: 0,
      orderId: 'ord_664f227e-af01-4334-aaf3-a67bf9a0ee1b', expiresAt: new Date(Date.now() + 45_000).toISOString() } };
  h.tron.trx.getBalance = async () => 20_000_000;
  assert.equal((await h.handoff(plan)).state, 'pending');
  const [{ url, body, auth, durable, secretDurable }] = h.posts;
  assert.equal(url, 'https://relay.invalid/operation-relay/jobs');
  assert.equal(durable, true);
  assert.equal(secretDurable, true);
  const { envelope, proof } = body;
  assert.deepEqual(Object.keys(body).sort(), ['envelope', 'proof']);
  assert.deepEqual(envelope.intent, { callValueSun: 5_000_000 });
  assert.deepEqual(Object.keys(envelope.steps).sort(), ['payment', 'swap']);
  const digest = createHash('sha256').update(auth.slice(7)).digest('hex');
  const message = ['4TEEN Operation Relay v2', 'direct_buy', '{"callValueSun":5000000}', plan.id, digest,
    envelope.expiresAt, 9_650_000, 400_000, 300_000, plan.quote.orderId, paymentAddress, 1_500_000,
    Date.parse(plan.quote.expiresAt), 65_000, 0, envelope.steps.payment.txID, '-', envelope.steps.swap.txID].join('\n');
  assert.equal(Trx.verifyMessageV2(message, proof), owner);
  assert.equal(JSON.stringify(body).includes(privateKey), false);
  const handle = h.state.metadata.get(walletStoreKey(owner, plan.kind));
  assert.equal(handle.includes(envelope.steps.swap.signature[0]), false);
  assert.equal(handle.includes(auth.slice(7)), false);
});

test('pending contract jobs fence all relay submissions for the same wallet, even after restart', async () => {
  const h = contractHarness();
  assert.equal(typeof h.api.handoffContractOperation, 'function');
  const first = await h.handoff();
  const afterRestart = contractHarness(h.state);
  const siblingId = '17aa7e2a-5b22-4267-92c4-57623d813345';
  await assert.rejects(afterRestart.handoff(makePlan('liquidity_execute', siblingId)), /progress|processing/i);
  const envelope = { id: siblingId, wallet: owner, expiresAt: Date.now() + ttl, steps: { swap: { txID: 'd'.repeat(64) } } };
  await assert.rejects(afterRestart.api.handoffSwap(envelope, 'a'.repeat(64), 'proof'), /progress|processing/i);
  await assert.rejects(afterRestart.api.submitTokenSend({ ...envelope, kind: 'send_transfer' }, 'a'.repeat(64), 'proof'), /progress|processing/i);
  assert.equal((await afterRestart.api.getActiveContractJob(owner, 'direct_buy')).txId, first.txId);
  assert.equal(await afterRestart.api.getActiveContractJob(owner, 'liquidity_execute'), null);
  assert.equal(afterRestart.posts.length, 0);
  assert.equal((await afterRestart.api.handoffSwap({ ...envelope, wallet: 'fixture-other-wallet' }, 'a'.repeat(64), 'proof')).state, 'pending');
});

test('a durable Send or in-flight contract blocks a different contract handoff before signing', async () => {
  const h = contractHarness();
  assert.equal(typeof h.api.handoffContractOperation, 'function');
  const id = '17aa7e2a-5b22-4267-92c4-57623d813345';
  const send = { id, wallet: owner, kind: 'send_transfer', expiresAt: Date.now() + ttl,
    steps: { swap: { txID: 'd'.repeat(64) } } };
  const pendingSend = await h.api.submitTokenSend(send, 'a'.repeat(64), 'proof');
  await assert.rejects(h.handoff(), /progress|processing/i);
  await h.api.clearTokenSend(owner, pendingSend);
  const contenders = await Promise.allSettled([h.handoff(), h.handoff(makePlan('liquidity_execute', id))]);
  assert.equal(contenders.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(contenders.filter(result => result.status === 'rejected').length, 1);
  assert.equal(h.posts.length, 2);
});

test('contract status/stop are kind- and wallet-bound; only a definitive response permits cleanup', async () => {
  const h = contractHarness();
  assert.equal(typeof h.api.handoffContractOperation, 'function');
  const job = await h.handoff();
  const kind = 'direct_buy';
  assert.equal(await h.api.stopContractJob(owner, job, 'liquidity_execute'), null);
  assert.equal(await h.api.getContractJobStatus('fixture-other-wallet', job, kind), null);
  assert.equal(h.statusCalls.length, 0);
  assert.equal(await h.api.clearContractJob(owner, job, kind), false);
  h.setStatus({ ok: true, json: async () => ({ id: job.id, txId: job.txId, kind: 'liquidity_execute', state: 'confirmed' }) });
  assert.equal(await h.api.clearContractJob(owner, job, kind), false);
  h.setStatus({ ok: true, json: async () => ({ id: job.id, txId: job.txId, kind, state: 'pending', stopRequested: true }) });
  assert.equal((await h.api.stopContractJob(owner, job, kind)).stopRequested, true);
  assert.equal(h.statusCalls.at(-1).method, 'DELETE');
  assert.equal(await h.api.clearContractJob(owner, job, kind), false);
  h.setStatus({ ok: true, json: async () => ({ id: job.id, txId: job.txId, kind, state: 'cancelled', paymentOutcome: 'not-attempted' }) });
  assert.equal(await h.api.clearContractJob(owner, job, kind), true);
  assert.equal(await h.api.getActiveContractJob(owner, kind), null);
  assert.equal(h.state.secrets.size, 0);
});

test('buy principal is funded in addition to the package, and a changed signing revision cannot hand off', async () => {
  const h = contractHarness();
  assert.equal(typeof h.api.handoffContractOperation, 'function');
  h.tron.trx.getBalance = async () => 10_000_000;
  await assert.rejects(h.handoff(), /insufficient/i);
  h.tron.trx.getBalance = async () => 20_000_000;
  const sign = h.tron.trx.sign.bind(h.tron.trx);
  h.tron.trx.sign = async (...args) => {
    const result = await sign(...args);
    h.actor.revision++;
    return result;
  };
  await assert.rejects(h.handoff(), /review|approval|expired/i);
  assert.equal(h.posts.length, 0);
  assert.equal(h.state.metadata.size, 0);
});

test('handoff captures the reviewed intent before any asynchronous wallet check', async () => {
  const h = contractHarness();
  const plan = makePlan();
  const pending = h.handoff(plan);
  plan.intent.callValueSun = 6_000_000;
  await pending;
  assert.equal(h.posts[0].body.envelope.intent.callValueSun, 5_000_000);
});

test('on typed POST 409 the authenticated recheck can recover the same accepted job', async () => {
  const h = contractHarness();
  h.conflict();
  h.setStatus({ ok: true, json: async () => {
    const { envelope } = h.posts[0].body;
    return { id: envelope.id, txId: envelope.steps.swap.txID, kind: envelope.kind, state: 'pending',
      stage: 'swap', included: true };
  } });
  const job = await h.handoff();
  assert.equal(job.included, true);
  assert.equal((await h.api.getActiveContractJob(owner, 'direct_buy')).id, job.id);
  assert.deepEqual(h.statusCalls, [{ url: `https://relay.invalid/operation-relay/jobs/${job.id}`,
    method: 'GET', auth: h.posts[0].auth }]);
  assert.equal(h.posts.length, 1);
});

test('an ambiguous typed POST 409 recheck preserves the handle; a definitive conflict does not', async () => {
  const ambiguous = contractHarness();
  ambiguous.conflict();
  ambiguous.setStatus({ ok: false, status: 503 });
  const pending = await ambiguous.handoff();
  assert.equal(pending.state, 'pending');
  assert.equal((await ambiguous.api.getActiveContractJob(owner, 'direct_buy')).id, pending.id);
  assert.equal(ambiguous.statusCalls.length, 1);
  const rejected = contractHarness();
  rejected.conflict();
  rejected.setStatus({ ok: false, status: 404 });
  await assert.rejects(rejected.handoff(), /progress/i);
  assert.equal(rejected.statusCalls.length, 1);
  assert.equal(await rejected.api.getActiveContractJob(owner, 'direct_buy'), null);
  assert.equal(rejected.state.secrets.size, 0);
});
