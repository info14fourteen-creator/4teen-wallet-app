import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { createPendingDebitStore } from '../services/wallet/pending-debit.ts';

const kinds = ['direct_buy', 'ambassador_registration', 'ambassador_withdraw', 'liquidity_execute'];
const wallet = 'fixture-wallet';
const hash = c => String(c).repeat(64);
const flush = () => new Promise(resolve => setImmediate(resolve));
const t = (key, args) => key.replace('{{operation}}', args?.operation ?? '');
const storageKey = job => `operation-relay:paid:v2:${wallet}:${job.id}`;
const compile = name => ts.transpileModule(readFileSync(new URL(name, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2022 },
}).outputText;
const monitor = compile('./use-swap-relay-monitor.ts');
const center = compile('./operation-center.ts');
const labels = { direct_buy: 'Operation: Buy', ambassador_registration: 'Operation: Ambassador registration',
  ambassador_withdraw: 'Operation: Ambassador withdrawal', liquidity_execute: 'Operation: Liquidity' };

function harness({ beforeSend = async () => {} } = {}) {
  const jobs = new Map(), statuses = new Map(), storage = new Map();
  const reads = [], stops = [], clears = [], refreshes = [], recovered = [];
  const pendingDebits = createPendingDebitStore();
  let tick, cleanup, beforeStatus;
  const asyncStorage = { getItem: async key => storage.get(key) ?? null,
    setItem: async (key, value) => storage.set(key, value) };
  const { operationCenter } = (() => {
    const exports = {};
    new Function('require', 'exports', center)(id => {
      assert.equal(id, '../privacy/async-storage');
      return asyncStorage;
    }, exports);
    return exports;
  })();
  const verify = (address, job, kind) => {
    assert.equal(address, wallet);
    assert.equal(jobs.get(kind)?.id, job.id);
  };
  const refresh = address => refreshes.push(address);
  const deps = {
    react: { useEffect: run => { cleanup = run(); } },
    'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } },
    '../i18n': { useI18n: () => ({ t }) },
    '../wallet/wallet-session': { useWalletSession: () => ({ triggerWalletDataRefresh: refresh }) },
    '../services/wallet/storage': { listWallets: async () => [{ address: wallet }] },
    '../services/wallet/pending-debit': { pendingDebits },
    '../services/wallet/operation-receipts': { operationLabels: labels },
    '../services/ambassador': { recoverAmbassadorRegistrationSlug: async address => { recovered.push(address); } },
    '../services/tron/api': { clearWalletRuntimeCaches() {} },
    '../privacy/deletion-barrier': { isLocalDeletionInProgress: () => false },
    '../services/swap/relay-client': {
      CONTRACT_RELAY_KINDS: kinds,
      getActiveTokenSend: async () => jobs.get('send_transfer') ?? null,
      getTokenSendStatus: async () => { await beforeSend(); return statuses.get('send_transfer'); },
      clearTokenSend: async () => jobs.delete('send_transfer'),
      getActiveRelaySwap: async () => jobs.get('swap') ?? null,
      getRelaySwapStatus: async () => statuses.get('swap'),
      clearRelaySwap: async () => jobs.delete('swap'),
      getActiveContractJob: async (address, kind) => {
        assert.equal(address, wallet);
        const job = jobs.get(kind);
        if (job instanceof Error) throw job;
        return job ?? null;
      },
      getContractJobStatus: async (address, job, kind) => {
        verify(address, job, kind);
        reads.push(kind);
        await beforeStatus?.();
        return statuses.get(kind);
      },
      stopContractJob: async (address, job, kind) => {
        verify(address, job, kind);
        stops.push(kind);
        return statuses.get(kind);
      },
      clearContractJob: async (address, job, kind) => {
        verify(address, job, kind);
        const status = statuses.get(kind);
        if (status.paymentOutcome === 'paid' && status.state !== 'confirmed') {
          assert.ok(storage.has(storageKey(job)), 'archive original evidence before releasing the fee guard');
        }
        clears.push(kind);
        jobs.delete(kind);
        return true;
      },
      relayStatusUnresolved: (_job, status) => status.state === 'pending' ||
        status.paymentOutcome === 'unknown' || status.approvalOutcome === 'unknown',
    },
    '../privacy/async-storage': asyncStorage,
    './operation-center': { operationCenter },
    './notice-provider': { useNotice: () => ({}) },
  };
  const api = {};
  new Function('require', 'exports', 'setInterval', 'clearInterval', monitor)(id => {
    assert.ok(deps[id], id);
    return deps[id];
  }, api, run => { tick = run; return 1; }, () => {});
  return {
    api, jobs, statuses, reads, stops, clears, refreshes, recovered, storage, pendingDebits,
    notices: () => operationCenter.read(wallet),
    mount: () => api.useSwapRelayMonitor(true), unmount: () => cleanup?.(),
    tick: () => tick(),
    beforeStatus: callback => { beforeStatus = callback; },
    inspect: (item, action) => api.updateContractRelayHistory(wallet, item, action, { t, active: () => true, refresh }),
  };
}

test('all four relay kinds are read independently for Wallet history', async () => {
  const h = harness();
  for (const [i, kind] of kinds.entries()) h.jobs.set(kind, { id: kind, txId: hash(i + 1) });
  assert.deepEqual((await h.api.readContractRelayHistory(wallet)).map(({ kind, job }) => [kind, job.id]),
    kinds.map(kind => [kind, kind]));
  h.jobs.set('direct_buy', new Error('unreadable'));
  assert.deepEqual((await h.api.readContractRelayHistory(wallet)).map(({ kind }) => kind), kinds.slice(1));
  assert.deepEqual(h.reads, [], 'rendering history does not initiate status or stop');
});

test('an outstanding Send status does not delay terminal Swap or Buy notices', async () => {
  let resolveSend;
  const h = harness({ beforeSend: () => new Promise(resolve => { resolveSend = resolve; }) });
  for (const [i, kind] of ['send_transfer', 'swap', 'direct_buy'].entries()) {
    h.jobs.set(kind, { id: kind, txId: hash(i + 1) });
    h.statuses.set(kind, { state: 'confirmed' });
  }
  h.mount();
  await flush();
  assert.deepEqual((await h.notices()).map(item => item.key).sort(), [hash(2), hash(3)]);
  resolveSend();
  await flush();
  assert.deepEqual((await h.notices()).map(item => item.key).sort(), [hash(1), hash(2), hash(3)]);
  h.tick();
  await flush();
  assert.equal((await h.notices()).length, 3);
  h.unmount();
});

test('a definitively unpaid cancelled Send releases its handle without a fabricated chain failure', async () => {
  const h = harness();
  h.jobs.set('send_transfer', { id: 'send', txId: hash(1) });
  h.statuses.set('send_transfer', { state: 'cancelled', paymentOutcome: 'not-attempted' });
  h.mount();
  await flush();
  assert.equal(h.jobs.has('send_transfer'), false);
  assert.deepEqual(await h.notices(), []);
  h.unmount();
});

test('paid Send cancellation archives only the original payment and records one not-sent result', async () => {
  const h = harness();
  const job = { id: 'send-paid', txId: hash(1), orderId: 'original-order', paymentTxId: hash(2) };
  h.jobs.set('send_transfer', job);
  h.statuses.set('send_transfer', { state: 'cancelled', paymentOutcome: 'paid', paymentTxId: hash(3) });
  h.mount();
  await flush();
  assert.equal(h.jobs.get('send_transfer'), job);
  assert.equal(h.storage.has(storageKey(job)), false);
  assert.deepEqual(await h.notices(), []);
  h.statuses.set('send_transfer', { state: 'cancelled', paymentOutcome: 'paid', paymentTxId: job.paymentTxId });
  h.tick();
  await flush();
  assert.equal(h.jobs.has('send_transfer'), false);
  assert.equal(JSON.parse(h.storage.get(storageKey(job))).paymentTxId, job.paymentTxId);
  h.tick();
  await flush();
  assert.deepEqual((await h.notices()).map(({ key, type, message }) => [key, type, message]), [[
    job.txId, 'error', 'Operation: Send was not sent. Check the original rental order.',
  ]]);
  h.unmount();
});

test('background settles four definitive outcomes, recovers only the confirmed registration and leaves pending alone', async () => {
  const h = harness();
  for (const [i, kind] of kinds.entries()) {
    const txId = String(i + 1).repeat(64);
    h.jobs.set(kind, { id: kind, txId });
    h.pendingDebits.begin(wallet, kind, { tokenId: 'trx', symbol: 'TRX', amount: '1', intent: kind }).waitForReceipt(txId);
    h.statuses.set(kind, i === 0 ? { state: 'pending' } : i === 2 ?
      { state: 'failed', stage: 'swap' } : { state: 'confirmed' });
  }
  h.mount();
  await flush();
  assert.deepEqual(h.reads, kinds);
  assert.deepEqual(h.clears, kinds.slice(1));
  assert.deepEqual(h.recovered, [wallet]);
  assert.deepEqual(h.pendingDebits.snapshot().map(entry => entry.purpose), ['direct_buy']);
  assert.deepEqual((await h.notices()).map(item => [item.key, item.type]).sort(),
    [[hash('2'), 'success'], [hash('3'), 'error'], [hash('4'), 'success']]);
  h.statuses.set('direct_buy', { state: 'confirmed' });
  h.tick();
  await flush();
  assert.deepEqual(h.clears, [...kinds.slice(1), 'direct_buy']);
  assert.equal(h.pendingDebits.snapshot().length, 0);
  assert.equal((await h.notices()).length, 4);
  assert.deepEqual(h.recovered, [wallet]);
  h.unmount();
});

test('Check Status and Cancel cannot release an unverified or paid job; explicit abandonment retains evidence', async () => {
  const h = harness();
  const kind = 'direct_buy';
  const job = { id: 'original', txId: hash('1'), orderId: 'original-order', paymentTxId: hash('2') };
  const item = { job, kind };
  h.jobs.set(kind, job);
  h.statuses.set(kind, { state: 'pending', stopRequested: true, paymentOutcome: 'unknown' });
  assert.equal((await h.inspect(item, 'stop')).pending, true);
  assert.deepEqual(h.stops, [kind]);
  assert.deepEqual(h.clears, []);
  h.statuses.set(kind, { state: 'expired', paymentOutcome: 'unknown' });
  assert.equal((await h.inspect(item, 'abandon')).pending, true);
  h.statuses.set(kind, { state: 'cancelled', paymentOutcome: 'paid', paymentTxId: hash('3') });
  assert.equal((await h.inspect(item, 'check')).pending, true, 'unmatched payment cannot unlock the job');
  h.statuses.set(kind, { state: 'cancelled', paymentOutcome: 'paid', paymentTxId: job.paymentTxId });
  h.mount();
  await flush();
  await h.inspect(item, 'stop');
  assert.deepEqual(h.clears, []);
  const [visible] = await h.api.readContractRelayHistory(wallet);
  assert.deepEqual(visible.paid, { orderId: job.orderId, paymentTxId: job.paymentTxId });
  assert.equal((await h.notices()).length, 1, 'retained result does not republish a notice');
  h.statuses.set(kind, { state: 'cancelled', paymentOutcome: 'absent' });
  assert.equal((await h.inspect(item, 'abandon')).pending, true, 'contradictory payment classification cannot release the original');
  h.statuses.set(kind, { state: 'cancelled', paymentOutcome: 'paid', paymentTxId: job.paymentTxId });
  assert.equal((await h.inspect(item, 'abandon')).abandoned, true);
  assert.deepEqual(h.clears, [kind]);
  assert.equal(h.jobs.has(kind), false);
  const evidence = JSON.parse(h.storage.get(storageKey(job)));
  assert.deepEqual(evidence, { kind, orderId: job.orderId, paymentTxId: job.paymentTxId, txId: job.txId, state: 'cancelled' });
  h.unmount();
});

test('stop releases a definitively unpaid cancellation but never touches a replacement or reports it as failed', async () => {
  const h = harness();
  const kind = 'liquidity_execute';
  const job = { id: 'old', txId: hash('1') };
  h.jobs.set(kind, { id: 'new', txId: hash('2') });
  h.statuses.set(kind, { state: 'cancelled', paymentOutcome: 'not-attempted' });
  assert.equal(await h.inspect({ kind, job }, 'stop'), null);
  assert.deepEqual(h.stops, []);
  h.jobs.set(kind, job);
  assert.equal((await h.inspect({ kind, job }, 'stop')).cleared, true);
  assert.deepEqual(h.clears, [kind]);
  assert.deepEqual(await h.notices(), []);
});

test('manual status and the durable notice both distinguish rental failure from a contract failure', async () => {
  const h = harness();
  const kind = 'direct_buy';
  const job = { id: 'not-sent', txId: hash('1'), orderId: 'original-order' };
  h.jobs.set(kind, job);
  h.statuses.set(kind, { state: 'failed', stage: 'payment', paymentOutcome: 'failed' });
  const result = await h.inspect({ kind, job }, 'check');
  assert.equal(result.message, 'The operation was not sent.');
  assert.equal((await h.notices())[0].message, result.message);
});

test('a background response arriving after the job changes is not applied', async () => {
  const h = harness();
  const kind = 'ambassador_registration';
  h.jobs.set(kind, { id: 'old', txId: hash('1') });
  h.statuses.set(kind, { state: 'confirmed' });
  let release;
  h.beforeStatus(() => new Promise(resolve => { release = resolve; }));
  h.mount();
  await flush();
  assert.equal(typeof release, 'function');
  h.jobs.set(kind, { id: 'new', txId: hash('2') });
  release();
  await flush();
  assert.deepEqual(h.clears, []);
  assert.deepEqual(h.recovered, []);
  assert.deepEqual(await h.notices(), []);
  h.unmount();
});

test('unreadable paid evidence fails closed unless the exact contract is confirmed', async () => {
  const h = harness();
  const kind = 'ambassador_registration';
  const job = { id: 'original', txId: hash('1'), orderId: 'original-order', paymentTxId: hash('2') };
  h.jobs.set(kind, job);
  h.storage.set(storageKey(job), '{unreadable');
  h.statuses.set(kind, { state: 'failed', paymentOutcome: 'absent' });
  await assert.rejects(h.inspect({ kind, job }, 'abandon'));
  assert.deepEqual(h.clears, []);
  assert.deepEqual(h.recovered, []);
  h.statuses.set(kind, { state: 'confirmed' });
  assert.equal((await h.inspect({ kind, job }, 'check')).cleared, true);
  assert.deepEqual(h.recovered, [wallet]);
  assert.equal(h.storage.get(storageKey(job)), '{unreadable', 'settling the successful operation does not overwrite evidence');
});
