import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as confirmation from '../services/wallet/confirmation-poll.ts';

const compile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;
const receipts = {};
new Function('require', 'exports', compile('../services/wallet/operation-receipts.ts'))(name => {
  assert.equal(name, './confirmation-poll');
  return confirmation;
}, receipts);
const code = compile('./use-operation-receipt-monitor.ts');

async function monitor({ failure = false, hasFinalHash = false } = {}) {
  const values = new Map();
  const notices = [];
  const wallet = { address: 'wallet', kind: 'seed', id: 'wallet-id' };
  const quote = { orderId: 'lease', mode: 'tronix', purpose: 'send_transfer', wallet: wallet.address };
  const finalHash = 'a'.repeat(64);
  let refresh = 0;
  class RentalDeliveryFailedError extends Error {}
  const deps = {
    react: { useEffect: fn => fn(), useRef: value => ({ current: value }) },
    'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } },
    './notice-provider': { useNotice: () => ({ showOperationResult: (...args) => notices.push(args),
      showNotice: (...args) => notices.push(args) }) },
    '../i18n': { useI18n: () => ({ t: text => text }) },
    '../privacy/deletion-barrier': { isLocalDeletionInProgress: () => false },
    '../privacy/async-storage': { getAllKeys: async () => ['recorded-transfer:v1:rental:wallet:lease',
        ...(hasFinalHash ? ['recorded-transfer:v1:send:wallet'] : [])],
      getItem: async key => values.get(key) ?? null, setItem: async (key, value) => values.set(key, value) },
    '../services/wallet/send': { readSolidTransferReceipt: async () => null },
    '../services/energy-resale': { getPendingEnergyRentalQuote: async purpose => purpose === 'send_transfer' ? quote : null,
      readRecordedRental: async () => ({ txId: 'b'.repeat(64) }), RentalDeliveryFailedError,
      recoverRecordedRentalOnReturn: async () => {
        if (failure) throw new RentalDeliveryFailedError('delivery failed');
        return 'b'.repeat(64);
      } },
    '../services/tron/api': { clearWalletRuntimeCaches() {} },
    '../services/wallet/storage': { listWallets: async () => [wallet] },
    '../services/wallet/operation-ledger': { isExecutingContract: () => false },
    '../services/wallet/recorded-transfer': { isRecordedTransferActive: () => false,
      getRecordedTransfer: async key => hasFinalHash && key === 'send:wallet'
        ? { txId: finalHash, identity: JSON.stringify(['wallet', 'token', 'recipient', '1']) } : null },
    '../services/wallet/approved-operation': { isApprovedOperationActive: () => false },
    '../services/wallet/operation-receipts': receipts,
    '../wallet/wallet-session': { useWalletSession: () => ({ triggerWalletDataRefresh: () => refresh++ }) },
  };
  const exports = {};
  new Function('require', 'exports', 'setInterval', code)(name => {
    assert.ok(deps[name], name);
    return deps[name];
  }, exports, () => 0);
  exports.useOperationReceiptMonitor(true, '/wallet');
  await new Promise(resolve => setImmediate(resolve));
  return { notices, refresh, outcome: values.get('seen-rental-outcome:v1:wallet:lease') };
}

test('a rental delivery refreshes the wallet silently; it is not a transfer result', async () => {
  const result = await monitor();
  assert.equal(result.outcome, 'delivered');
  assert.equal(result.refresh, 1);
  assert.deepEqual(result.notices, []);
});

test('a recorded final SEND takes precedence over intermediate rental updates', async () => {
  const result = await monitor({ hasFinalHash: true });
  assert.deepEqual(result.notices, []);
});

test('a failed rental still notifies when no final transfer was sent', async () => {
  const result = await monitor({ failure: true });
  assert.equal(result.outcome, 'failed');
  assert.deepEqual(result.notices[0].slice(0, 2), ['rental:lease', 'error']);
});
