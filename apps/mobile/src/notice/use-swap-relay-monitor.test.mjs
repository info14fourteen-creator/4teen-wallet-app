import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { createPendingDebitStore } from '../services/wallet/pending-debit.ts';

test('the relay shows inclusion without settling, then records one success without a push subscription', async () => {
  const wallet = 'fixture-wallet', txId = 'a'.repeat(64);
  const pendingDebits = createPendingDebitStore();
  pendingDebits.begin(wallet, 'swap', { tokenId: 'usdt', symbol: 'USDT', amount: '30', intent: 'fixture' }).waitForReceipt(txId);
  let status = { state: 'pending', included: true };
  let pending = { id: 'job', txId };
  let tick, cleanup;
  const saved = new Map();
  const cancelled = [];
  const deps = {
    react: { useEffect: run => { cleanup = run(); } },
    'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } },
    '../i18n': { useI18n: () => ({ t: key => key }) },
    '../wallet/wallet-session': { useWalletSession: () => ({ triggerWalletDataRefresh() {} }) },
    '../services/wallet/storage': { listWallets: async () => [{ address: wallet }] },
    '../services/wallet/pending-debit': { pendingDebits },
    '../services/tron/api': { clearWalletRuntimeCaches() {} },
    '../privacy/deletion-barrier': { isLocalDeletionInProgress: () => false },
    '../services/swap/relay-client': {
      getActiveRelaySwap: async () => pending, getRelaySwapStatus: async () => status,
      retainPaidRelay: (_job, status) => status.paymentOutcome === 'paid',
      relayStatusUnresolved: (_job, status) => status.state === 'pending' || status.paymentOutcome === 'unknown',
      clearRelaySwap: async () => { pending = null; },
      finalizeCancelledRelay: async (_wallet, job, status) => { cancelled.push([job.id, status.paymentOutcome]); pending = null; return true; },
    },
    '../services/swap/sunio': { recoverPaidRelaySwap: async () => assert.fail('a cancelled swap cannot become actionable') },
    '../privacy/async-storage': { getItem: async () => null, setItem: async () => undefined },
    './operation-center': { operationCenter: { record: async (_wallet, item) => { saved.set(item.key, item); } } },
    './notice-provider': { useNotice: () => ({ showOperationResult: () => assert.fail('no success toast') }) },
  };
  const { outputText } = ts.transpileModule(readFileSync(new URL('./use-swap-relay-monitor.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', 'setInterval', 'clearInterval', outputText)(
    id => deps[id], exports, run => { tick = run; return 1; }, () => {},
  );
  const flush = () => new Promise(resolve => setImmediate(resolve));
  exports.useSwapRelayMonitor(true);
  await flush();
  assert.equal(pendingDebits.snapshot()[0]?.included, true);
  assert.equal(saved.size, 0);
  status = { state: 'pending' };
  tick();
  await flush();
  assert.equal(pendingDebits.snapshot()[0]?.included, undefined);
  status = { state: 'pending', stopRequested: true, paymentOutcome: 'unknown' };
  tick();
  await flush();
  assert.equal(pending?.txId, txId, 'accepted stop is not a terminal outcome');
  assert.equal(pendingDebits.snapshot().length, 1);
  status = { state: 'expired', paymentOutcome: 'unknown' };
  tick();
  await flush();
  assert.equal(pending?.txId, txId, 'uncertain expiry is still guarded');
  assert.equal(pendingDebits.snapshot().length, 1);
  status = { state: 'confirmed' };
  tick();
  await flush();
  assert.equal(pendingDebits.snapshot().length, 0);
  assert.equal(pending, null);
  assert.equal(saved.get(txId)?.type, 'success');
  tick();
  await flush();
  assert.equal(saved.size, 1);
  pending = { id: 'stopped-job', txId };
  status = { state: 'cancelled', stopRequested: true, paymentOutcome: 'absent' };
  tick();
  await flush();
  assert.equal(pending, null, 'a reconciled cancellation releases the card without a failure toast');
  assert.deepEqual(cancelled, [['stopped-job', 'absent']]);
  pendingDebits.begin(wallet, 'swap', { tokenId: 'usdt', symbol: 'USDT', amount: '30', intent: 'cancelled' }).waitForReceipt(txId);
  pending = { id: 'stopped-paid-job', txId };
  status = { state: 'cancelled', stopRequested: true, paymentOutcome: 'paid', paymentTxId: 'b'.repeat(64) };
  tick();
  await flush();
  assert.deepEqual(cancelled.at(-1), ['stopped-paid-job', 'paid']);
  assert.equal(pendingDebits.snapshot().length, 0);
  assert.equal(pending, null);
  cleanup();
});
