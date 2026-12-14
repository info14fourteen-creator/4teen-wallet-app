import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as confirmation from '../services/wallet/confirmation-poll.ts';
import { createOperationNoticeQueue } from './operation-notice-queue.ts';
import { createPendingDebitStore } from '../services/wallet/pending-debit.ts';

const compile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;
const receipts = {};
new Function('require', 'exports', compile('../services/wallet/operation-receipts.ts'))(name => {
  assert.equal(name, './confirmation-poll');
  return confirmation;
}, receipts);
const code = compile('./use-operation-receipt-monitor.ts');
const eventPath = './receipt-monitor-events.ts';
const eventCode = compile(eventPath);
const copy = {};
new Function('exports', compile('../i18n/operation-notice-copy.ts'))(copy);

const hex = letter => letter.repeat(64);
const contractReceipt = id => ({ id, blockNumber: 42, receipt: { result: 'SUCCESS' } });
const flush = () => new Promise(resolve => setImmediate(resolve));
const sendRecord = (wallet, txId) => ({ txId, identity: JSON.stringify([wallet, 'token', 'recipient', '1']) });
const contractRecord = txId => ({ txId, identity: 'mock contract intent' });
const rentalJournal = 'rental:wallet:lease';

function clock() {
  let now = 0;
  const jobs = new Map();
  const schedule = (fn, ms, repeat = false) => {
    const key = Symbol();
    jobs.set(key, { fn, due: now + ms, repeat, ms });
    return key;
  };
  return {
    get now() { return now; },
    setTimeout: schedule,
    setInterval: (fn, ms) => schedule(fn, ms, true),
    clear: key => jobs.delete(key),
    async advance(ms) {
      await flush();
      const end = now + ms;
      for (;;) {
        const [key, job] = [...jobs].sort((a, b) => a[1].due - b[1].due)[0] ?? [];
        if (!job || job.due > end) break;
        now = job.due;
        if (job.repeat) job.due += job.ms;
        else jobs.delete(key);
        job.fn();
        await flush();
      }
      now = end;
      await flush();
    },
  };
}

function monitor({ rental = false, rentalStatus, wallets = ['wallet'], pathname = '/wallet', read = async () => null,
  recoverSlug = async () => null, publish = async () => {}, afterStorageWrite = () => {} } = {}) {
  const values = new Map();
  const journals = new Map(rental ? [[rentalJournal, { txId: hex('b') }]] : []);
  const active = new Set();
  const queue = createOperationNoticeQueue();
  const pendingDebits = createPendingDebitStore();
  const notices = [];
  const calls = [];
  const reads = [];
  const time = clock();
  const quote = { orderId: 'lease', mode: 'tronix', purpose: 'send_transfer', wallet: 'wallet' };
  let refresh = 0;
  let cleanup;
  let foreground;
  class RentalDeliveryFailedError extends Error {
    constructor(orderId, status) { super(status); this.orderId = orderId; this.status = status; }
  }
  const storage = {
    getAllKeys: async () => [...values.keys(), ...[...journals.keys()].map(key => `recorded-transfer:v1:${key}`)],
    getItem: async key => values.get(key) ?? null,
    setItem: async (key, value) => { values.set(key, value); afterStorageWrite(key); },
    removeItem: async key => values.delete(key),
  };
  const events = {};
  new Function('require', 'exports', eventCode)(name => {
    assert.equal(name, '../privacy/async-storage');
    return storage;
  }, events);
  const appState = { currentState: 'active', addEventListener: (_, fn) => {
    foreground = fn;
    return { remove() { foreground = undefined; } };
  } };
  const readReceipt = async (hash, signal) => {
    reads.push([hash, time.now]);
    return read(hash, signal);
  };
  const deps = {
    react: { useEffect: fn => { cleanup = fn(); }, useRef: value => ({ current: value }) },
    'react-native': { AppState: appState },
    './notice-provider': { useNotice: () => ({
      showOperationResult: async (key, type, message) => {
        await publish();
        calls.push([key, type, message]);
        const next = queue.enqueue(key.toLowerCase(), [key, type, message, time.now]);
        if (next) notices.push(next.value);
      },
    }) },
    '../i18n': { useI18n: () => ({ t: (text, vars) => text.replace('{{operation}}', vars?.operation ?? '') }) },
    '../privacy/deletion-barrier': { isLocalDeletionInProgress: () => false },
    '../privacy/async-storage': storage,
    '../config/tron': { TRONGRID_BASE_URL: 'https://rpc.invalid/trongrid', buildTrongridHeaders: () => ({}) },
    '../services/wallet/send': { readSolidTransferReceipt: readReceipt },
    '../services/energy-resale': { getPendingEnergyRentalQuote: async (purpose, wallet) =>
      rental && purpose === quote.purpose && wallet === quote.wallet ? quote : null,
    readRecordedRental: async () => journals.get(rentalJournal) ?? null, RentalDeliveryFailedError,
    reconcileFinalContractHistory: async () => false, // another purpose can hold the execution lock
    recoverRecordedRentalOnReturn: async () => {
      if (typeof rentalStatus === 'function') return rentalStatus();
      if (rentalStatus) throw new RentalDeliveryFailedError(quote.orderId, rentalStatus);
      return hex('b');
    } },
    '../services/tron/api': { clearWalletRuntimeCaches() {} },
    '../services/ambassador': { recoverAmbassadorRegistrationSlug: recoverSlug },
    '../services/wallet/storage': { listWallets: async () => wallets.map(address => ({ address, kind: 'seed' })) },
    '../services/wallet/operation-ledger': { isExecutingContract: (wallet, purpose) =>
      active.has(wallet) || (purpose === undefined ? active.has('contract:' + wallet + ':swap') : active.has('contract:' + wallet + ':' + purpose)),
      readOperationLedger: async (wallet, purpose) => rental && wallet === quote.wallet && purpose === quote.purpose
        ? { approval: { operationId: 'original-intent', quote }, stages: {} } : null },
    '../services/wallet/recorded-transfer': { isRecordedTransferActive: key => active.has(key),
      getRecordedTransfer: async key => journals.get(key) ?? null },
    '../services/wallet/approved-operation': { isApprovedOperationActive: (wallet, purpose) => active.has(`${wallet}:${purpose}`) },
    '../services/wallet/pending-debit': { pendingDebits },
    '../services/wallet/operation-receipts': receipts,
    '../wallet/wallet-session': { useWalletSession: () => ({ triggerWalletDataRefresh: () => refresh++ }) },
    './receipt-monitor-events': events,
  };
  const fetch = async (url, request) => {
    assert.equal(url, 'https://rpc.invalid/trongrid/walletsolidity/gettransactioninfobyid');
    assert.equal(request.method, 'POST');
    return { ok: true, json: async () => readReceipt(JSON.parse(request.body).value, request.signal) };
  };
  const exports = {};
  new Function('require', 'exports', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'fetch', code)(name => {
    assert.ok(deps[name], name);
    return deps[name];
  }, exports, time.setInterval, time.clear, time.setTimeout, time.clear, fetch);
  return {
    active, journals, calls, notices, reads, time, values, pendingDebits,
    mount: () => exports.useOperationReceiptMonitor(true, pathname),
    unmount: () => cleanup?.(),
    acknowledgeBroadcast: txId => events.notifyReceiptBroadcastAcknowledged?.(txId),
    recordStop: (overrides = {}) => events.recordPaidOperationStoppedBeforeBroadcast?.({
      wallet: quote.wallet, purpose: quote.purpose, orderId: quote.orderId,
      operationId: 'original-intent', paymentTxId: hex('b'), ...overrides,
    }),
    appState(next) { appState.currentState = next; foreground?.(next); },
    get refresh() { return refresh; },
  };
}

test('the observer recovers an ambassador slug only for the exact solid registration receipt', async () => {
  const tx = hex('a');
  const calls = [];
  let receipt = { ...contractReceipt(tx), id: hex('b') };
  const h = monitor({ pathname: '/ambassador-program', read: async () => receipt,
    recoverSlug: async wallet => { calls.push(wallet); return null; } });
  h.journals.set('operation:wallet:ambassador_registration:execute', contractRecord(tx));
  h.mount();
  await h.time.advance(0);
  assert.deepEqual(calls, []);
  receipt = contractReceipt(tx);
  await h.time.advance(4700);
  assert.deepEqual(calls, ['wallet']);
  assert.equal(h.refresh, 1);
  h.unmount();
});

test('pending and notification center labels are available in every operation-notice language', () => {
  for (const [language, messages] of Object.entries(copy.OPERATION_NOTICE_COPY)) {
    assert.ok(messages['Pending outgoing: {{amount}}']?.includes('{{amount}}'), language);
    assert.ok(messages['Operation notifications'], language);
    assert.ok(messages['No operation notifications yet.'], language);
  }
});

test('a result found before the screen binds its hash settles the matching preview on the next wake', async () => {
  const tx = hex('a');
  const h = monitor({ read: async () => contractReceipt(tx) });
  const principal = { tokenId: 'token', symbol: 'TOKEN', amount: '1', intent: 'recipient' };
  const send = h.pendingDebits.begin('wallet', 'send_transfer', principal);
  h.pendingDebits.begin('wallet', 'direct_buy', principal).waitForReceipt(hex('b'));
  h.journals.set('send:wallet', sendRecord('wallet', tx));
  h.mount();
  await flush();
  assert.equal(h.pendingDebits.snapshot().length, 2);
  send.waitForReceipt(tx);
  h.acknowledgeBroadcast(tx);
  await flush();
  assert.deepEqual(h.pendingDebits.snapshot().map(entry => entry.purpose), ['direct_buy']);
  assert.equal(h.calls.length, 1, 'settlement must not republish a result');
  h.unmount();
});

test('only a verified rental stop removes a preview waiting for that same order', async () => {
  const h = monitor({ rental: true, rentalStatus: 'expired' });
  const trx = { tokenId: 'trx', symbol: 'TRX', amount: '1', intent: 'recipient' };
  h.pendingDebits.begin('wallet', 'send_transfer', trx).waitForRental('lease');
  h.pendingDebits.begin('wallet', 'send_transfer', { ...trx, intent: 'another' }).waitForRental('other');
  h.mount();
  await flush();
  assert.deepEqual(h.pendingDebits.snapshot().map(entry => entry.intent), ['another']);
  h.unmount();
});

test('a ready solid receipt publishes while an earlier request is still hung', async () => {
  const a = hex('a'), b = hex('b');
  const m = monitor({ read: id => id === a ? new Promise(() => {}) : contractReceipt(id) });
  m.journals.set('send:wallet', sendRecord('wallet', a));
  m.journals.set('operation:wallet:swap:swap', contractRecord(b));
  m.mount();
  await flush();
  assert.deepEqual(m.reads, [[a, 0], [b, 0]]);
  assert.deepEqual(m.notices.map(([id, type, , ms]) => [id, type, ms]), [[b, 'success', 0]]);
  m.unmount();
});

test('the bounded receipt pool frees a slot at the deadline for a queued ready receipt', async () => {
  const hashes = ['a', 'b', 'c', 'd'].map(hex);
  const m = monitor({ wallets: ['1', '2', '3', '4'],
    read: id => id === hashes[3] ? contractReceipt(id) : new Promise(() => {}) });
  hashes.forEach((id, index) => m.journals.set(`send:${index + 1}`, sendRecord(String(index + 1), id)));
  m.mount();
  await m.time.advance(3499);
  assert.deepEqual(m.reads, hashes.slice(0, 3).map(id => [id, 0]));
  await m.time.advance(1);
  assert.deepEqual(m.notices.map(([id, type, , ms]) => [id, type, ms]), [[hashes[3], 'success', 3500]]);
  m.unmount();
});

test('receipt work discovered after a hung rental starts is not blocked by it', async () => {
  const txId = hex('c');
  const m = monitor({ rental: true, rentalStatus: () => new Promise(() => {}), read: contractReceipt });
  m.mount();
  await flush();
  m.journals.set('operation:wallet:liquidity_execute:execute', contractRecord(txId));
  await m.time.advance(4500);
  assert.deepEqual(m.notices.map(([id]) => id), [txId]);
  m.unmount();
});

test('acknowledged broadcast wakes the monitor before the next scheduled scan', async () => {
  const txId = hex('a');
  const m = monitor({ read: contractReceipt });
  m.mount();
  await m.time.advance(100);
  m.journals.set('send:wallet', sendRecord('wallet', txId));
  m.acknowledgeBroadcast();
  await flush();
  assert.deepEqual(m.reads, [[txId, 100]]);
  assert.deepEqual(m.notices.map(([, type, , ms]) => [type, ms]), [['success', 100]]);
  m.unmount();
});

test('foreground return reads journals immediately without waiting for the next scan', async () => {
  const txId = hex('a');
  const m = monitor({ read: contractReceipt });
  m.appState('background');
  m.journals.set('send:wallet', sendRecord('wallet', txId));
  m.mount();
  await m.time.advance(100);
  assert.deepEqual(m.reads, []);
  m.appState('active');
  await flush();
  assert.deepEqual(m.reads, [[txId, 100]]);
  m.unmount();
});

test('an acknowledged final hash is observed immediately even while its approved job is active', async () => {
  const txId = hex('a');
  const m = monitor({ read: contractReceipt });
  m.mount();
  await m.time.advance(100);
  m.active.add('wallet:send_transfer');
  m.active.add('send:wallet');
  m.journals.set('send:wallet', sendRecord('wallet', txId));
  m.acknowledgeBroadcast(hex('b'));
  await flush();
  assert.deepEqual(m.reads, []);
  m.acknowledgeBroadcast(txId);
  await flush();
  assert.deepEqual(m.reads, [[txId, 100]]);
  assert.deepEqual(m.notices.map(([, type, , ms]) => [type, ms]), [['success', 100]]);
  m.unmount();
});

test('the fallback waits for the owning SEND job and does not publish after the journal changes', async () => {
  const txId = hex('a');
  let resolve;
  const m = monitor({ read: () => new Promise(done => { resolve = done; }) });
  m.active.add('send:wallet');
  m.journals.set('operation:wallet:send_transfer:execute', contractRecord(txId));
  m.mount();
  await flush();
  assert.deepEqual(m.reads, []);
  m.active.clear();
  await m.time.advance(4500);
  assert.deepEqual(m.reads, [[txId, 4500]]);
  m.journals.set('operation:wallet:send_transfer:execute', contractRecord(hex('b')));
  resolve(contractReceipt(txId));
  await flush();
  assert.deepEqual(m.notices, []);
  m.unmount();
});

test('a Swap execution lock does not delay the solid result of an unrelated Buy', async () => {
  const buy = hex('b');
  const m = monitor({ read: contractReceipt });
  m.active.add('contract:wallet:swap');
  m.journals.set('operation:wallet:direct_buy:execute', contractRecord(buy));
  m.mount();
  await flush();
  assert.deepEqual(m.reads, [[buy, 0]]);
  assert.equal(m.notices.length, 1);
  assert.ok(m.journals.has('operation:wallet:direct_buy:execute'));
  m.unmount();
});

test('a terminal receipt for outer and inner SEND journals yields a single notice across repeated scans and remount', async () => {
  const txId = hex('a');
  const m = monitor({ read: contractReceipt });
  m.journals.set('send:wallet', sendRecord('wallet', txId));
  m.journals.set('operation:wallet:send_transfer:execute', contractRecord(txId));
  m.mount();
  await m.time.advance(9000);
  m.unmount();
  m.mount();
  await flush();
  assert.deepEqual(m.calls.map(([id, type]) => [id, type]), [[txId, 'success']]);
  assert.deepEqual(m.reads.map(([id]) => id), [txId]);
  m.unmount();
});

test('aborts timed-out receipt reads and limits retries per foreground activation', async () => {
  const txId = hex('a');
  let aborts = 0;
  const m = monitor({ read: (_id, signal) => new Promise(() => {
    signal?.addEventListener('abort', () => aborts++);
  }) });
  m.journals.set('send:wallet', sendRecord('wallet', txId));
  m.mount();
  await m.time.advance(240_000);
  const tried = m.reads.length;
  await m.time.advance(60_000);
  assert.ok(tried > 1, 'timeouts remain retryable');
  assert.equal(m.reads.length, tried, 'do not retry forever in one foreground session');
  assert.equal(aborts, tried);
  m.appState('background');
  m.appState('active');
  await flush();
  assert.equal(m.reads.length, tried + 1, 'foreground return renews the retry budget');
  assert.deepEqual(m.notices, []);
  m.unmount();
});

test('a successful intermediate approval and a foreign final receipt do not announce success', async () => {
  const approval = hex('a'), final = hex('f');
  const m = monitor({ read: () => contractReceipt(approval) });
  m.journals.set('operation:wallet:swap:approval', contractRecord(approval));
  m.journals.set('operation:wallet:swap:swap', contractRecord(final));
  m.mount();
  await flush();
  assert.deepEqual(m.notices, []);
  m.unmount();
});

test('a matching terminal failure is reported as a chain failure once', async () => {
  const id = hex('a');
  const m = monitor({ read: hash => ({ id: hash, blockNumber: 42, receipt: { result: 'OUT_OF_ENERGY' } }) });
  m.journals.set('send:wallet', sendRecord('wallet', id));
  m.mount();
  await m.time.advance(9000);
  assert.deepEqual(m.calls, [[id, 'error', 'Operation: Send failed on TRON.']]);
  m.unmount();
});

test('only definitive solid results publish when Swap, Send and Buy finish in different polls', async () => {
  const swap = hex('a'), send = hex('b'), buy = hex('c');
  const replies = new Map([
    [swap, { ...contractReceipt(swap), receipt: { result: 'UNKNOWN' } }],
    [send, contractReceipt(send)],
    [buy, { ...contractReceipt(buy), blockNumber: 0 }],
  ]);
  const m = monitor({ read: id => replies.get(id) });
  m.journals.set('operation:wallet:swap:swap', contractRecord(swap));
  m.journals.set('send:wallet', sendRecord('wallet', send));
  m.journals.set('operation:wallet:direct_buy:execute', contractRecord(buy));
  m.mount();
  await flush();
  assert.deepEqual(m.calls.map(([id]) => id), [send]);
  replies.set(swap, { ...contractReceipt(swap), receipt: { result: 'REVERT' } });
  replies.set(buy, contractReceipt(buy));
  await m.time.advance(9000);
  assert.deepEqual(m.calls.map(([id, state]) => [id, state]).sort(),
    [[swap, 'error'], [send, 'success'], [buy, 'success']]);
  m.unmount();
});

test('a terminal result is retried when notice persistence fails, without losing the Buy receipt', async () => {
  const tx = hex('c');
  let attempts = 0;
  const m = monitor({ read: contractReceipt, publish: async () => {
    if (++attempts === 1) throw new Error('disk temporarily unavailable');
  } });
  m.journals.set('operation:wallet:direct_buy:execute', contractRecord(tx));
  m.mount();
  await flush();
  assert.equal(m.values.has(`seen-final-receipt:v1:wallet:${tx}`), false);
  await m.time.advance(9000);
  assert.deepEqual(m.calls.map(([id, type]) => [id, type]), [[tx, 'success']]);
  assert.equal(attempts, 2);
  m.unmount();
});

test('lock during the checkpoint write does not consume the retry for Buy history reconciliation', async () => {
  const tx = hex('c');
  const key = `seen-final-receipt:v1:wallet:${tx}`;
  let interrupted = false;
  const m = monitor({ read: contractReceipt, afterStorageWrite: written => {
    if (written === key && !interrupted) {
      interrupted = true;
      m.appState('background');
    }
  } });
  m.journals.set('operation:wallet:direct_buy:execute', contractRecord(tx));
  m.mount();
  await flush();
  assert.equal(interrupted, true);
  assert.equal(m.values.has(key), false);
  m.appState('active');
  await flush();
  assert.equal(m.values.get(key), 'confirmed');
  m.unmount();
});

test('rental delivery is silent; a verified pre-broadcast stop after delivery is not sent, not failed on TRON', async () => {
  const m = monitor({ rental: true });
  m.mount();
  await flush();
  assert.equal(m.refresh, 1);
  assert.deepEqual(m.notices, []);
  m.unmount();
  await m.recordStop();
  m.mount();
  await flush();
  assert.deepEqual(m.calls, [['rental:lease', 'error', 'Operation: Send was not sent. Check the original rental order.']]);
  m.unmount();
});

test('an active lease, superseded stop, or final SEND journal suppresses a not-sent notice', async () => {
  const m = monitor({ rental: true });
  m.active.add('wallet:send_transfer');
  m.mount();
  await m.recordStop();
  await flush();
  assert.deepEqual(m.notices, []);
  m.active.clear();
  await m.recordStop({ operationId: 'different-intent' });
  await m.time.advance(4500);
  assert.deepEqual(m.notices, []);
  m.journals.set('send:wallet', sendRecord('wallet', hex('a')));
  await m.recordStop();
  await m.time.advance(4500);
  assert.deepEqual(m.notices, []);
  m.unmount();
});

test('an explicitly stopped rental checks the original order, but a broker pause is not terminal', async () => {
  const paused = monitor({ rental: true, rentalStatus: 'paused' });
  paused.mount();
  await flush();
  assert.deepEqual(paused.notices, []);
  paused.unmount();
  const failed = monitor({ rental: true, rentalStatus: 'expired' });
  failed.mount();
  await flush();
  assert.deepEqual(failed.calls, [['rental:lease', 'error', 'Operation: Send was not sent. Check the original rental order.']]);
  failed.unmount();
});

test('the not-sent notice has localized copy in every operation-notice language', () => {
  const key = '{{operation}} was not sent. Check the original rental order.';
  const reconfirm = 'You left the app. Reopen and confirm the operation again.';
  for (const [locale, messages] of Object.entries(copy.OPERATION_NOTICE_COPY)) {
    assert.ok(messages[key]?.includes('{{operation}}'), locale);
    assert.ok(messages[reconfirm], locale);
    if (locale !== 'en') assert.notEqual(messages[key], key, locale);
    if (locale !== 'en') assert.notEqual(messages[reconfirm], reconfirm, locale);
  }
});
