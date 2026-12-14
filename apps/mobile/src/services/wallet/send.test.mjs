import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as fees from './operation-fee.ts';
import { TronWeb as RealTronWeb } from 'tronweb';
import { pollTransactionReceipt } from './confirmation-poll.ts';
import * as feeSimulation from './tron-fee.ts';

const SENDER = 'TN95o1fsA7mNwJGYGedvf3y7DJZKLH6TCT';
const RECEIVER = 'TSbK3B9cgkVEYtipqZzeE9trChd8QmZkqp';

function load() {
  const state = { broadcasts: 0, resources: { EnergyLimit: 100000, NetLimit: 1000 }, info: {}, saved: false };
  const txId = 'a'.repeat(64);
  class TronWeb {
    static isAddress(value) { return [SENDER, RECEIVER].includes(value); }
    static address = RealTronWeb.address;
    constructor() {
      this.transactionBuilder = {
        sendTrx: async () => ({ txID: txId, raw_data_hex: 'aa'.repeat(200) }),
        triggerSmartContract: async (_address, _method, options) => { state.contractFeeLimit = options.feeLimit; return { result: { result: true }, transaction: { txID: txId, raw_data_hex: 'aa'.repeat(200) } }; },
        estimateEnergy: async () => { throw new Error('Unexpected budget estimator'); },
        triggerConstantContract: async () => {
          if (state.estimateFails) throw new Error('RPC unavailable');
          return { result: { result: true }, energy_used: state.energy ?? 65000,
            energy_penalty: state.penalty ?? 0, transaction: { ret: state.ret ?? [{}] } };
        },
      };
      this.trx = {
        sign: async tx => { state.signs = (state.signs ?? 0) + 1; return { ...tx, signature: ['bb'.repeat(65)] }; },
        getBalance: async () => 1000000000,
        getChainParameters: async () => [{ key: 'getEnergyFee', value: 420 }, { key: 'getTransactionFee', value: 1000 }],
        getUnconfirmedAccount: async () => ({ address: RECEIVER }),
        getAccountResources: async () => state.resources,
        sendRawTransaction: async tx => { assert.equal(state.saved, true); assert.equal(tx.txID, txId); state.broadcasts++; state.info = { id: txId, blockNumber: 42, receipt: { result: 'SUCCESS' } }; return { result: !state.rejectBroadcast, txid: txId }; },
        getTransactionInfo: async () => state.hangInfo ? new Promise(() => {}) : state.info,
        getUnconfirmedTransactionInfo: async () => state.includedInfo ?? {},
        getBlock: async () => state.includedBlock ?? null,
      };
    }
  }
  const deps = {
    '../swap/relay-client': { handoffTokenSend: async input => {
      state.handoffs = [...(state.handoffs ?? []), input];
      if (state.handoffError) throw state.handoffError;
      return { txId, acceptance: 'ambiguous' };
    } },
    './approved-operation': { withApprovedSigning: action => {
      state.gateCalls = (state.gateCalls ?? 0) + 1;
      state.beforeGate?.(state);
      return action(state.signingRevision ?? 0);
    } },
    '../../notice/receipt-monitor-events': { notifyReceiptBroadcastAcknowledged: () => { state.wakeAtBroadcast = state.broadcasts; } },
    './confirmation-poll': { pollTransactionReceipt },
    './contract-operation': { executeContractOperation: async () => { throw new Error('Unexpected contract operation'); } },
    tronweb: { TronWeb },
    '../../config/tron': { buildTrongridHeaders: () => ({}), TRONGRID_BASE_URL: 'unused' },
    '../tron/api': {
      FOURTEEN_CONTRACT: 'fourteen', TRX_TOKEN_ID: 'trx',
      getAccountResources: async () => ({ energyLimit: 100000, energyUsed: 0, bandwidthLimit: 1000, bandwidthUsed: 0 }),
      getTokenDetails: async (_wallet, tokenId) => ({ tokenId, address: state.tokenAddress ?? tokenId,
        decimals: 6, balanceRaw: state.tokenBalance ?? '1000000000', symbol: tokenId }),
    },
    './portfolio': { getWalletPortfolio: async () => ({}) },
    './storage': {
      getActiveWallet: async () => ({ address: state.activeAddress ?? SENDER, id: 'id', kind: 'private-key' }),
      getWalletById: async id => id === 'id' && !state.walletRemoved ? { address: state.originalAddress ?? SENDER, id, kind: 'private-key' } : null,
      getWalletSecret: async () => {
        state.onReadSecret?.();
        return { privateKey: state.privateKey ?? '1'.repeat(64) };
      },
    },
    './tron-fee': feeSimulation,
    './operation-fee': fees,
    '../../settings/display-currency': { getDisplayCurrency: async () => 'USD' },
    '../../ui/currency-format': { formatDisplayCurrency: String },
    '../../i18n': { translateNow: text => text },
  };
  const module = { exports: {} };
  function requireMock(name) { assert.ok(deps[name], name); return deps[name]; }
  const resources = { exports: {} };
  const sharedCode = ts.transpileModule(readFileSync(new URL('./resources.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(sharedCode, { module: resources, exports: resources.exports, require: requireMock });
  deps['./resources'] = resources.exports;
  const planner = { exports: {} };
  const plannerCode = ts.transpileModule(readFileSync(new URL('./send-planner.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(plannerCode, { module: planner, exports: planner.exports,
    require: name => name === 'tronweb' ? { TronWeb: RealTronWeb } : requireMock(name) });
  deps['./send-planner'] = planner.exports;
  const code = ts.transpileModule(readFileSync(new URL('./send.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, require: name => { assert.ok(deps[name], name); return deps[name]; }, setTimeout: fn => fn() });
  return { ...module.exports, state, txId, input: {
    tokenId: 'token', toAddress: RECEIVER, amount: '1', expectedWalletAddress: SENDER, requireResources: true,
    beforeBroadcast: async hash => { assert.equal(hash, txId); state.saved = true; },
  } };
}

function relaySend(h) {
  const privateKey = '1'.padStart(64, '0');
  const owner = 'TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HC';
  const token = 'TDvSsdrNM5eeXNL3czpa6AxLDHZA9nwe9K';
  const recipient = 'TKTX96CBxr5kvhjsDHcqoiPWZageGxoTW3';
  const amountRaw = '2500000';
  h.state.privateKey = privateKey;
  h.state.activeAddress = owner;
  h.state.originalAddress = owner;
  const review = { wallet: { address: owner, id: 'id', kind: 'private-key' }, requestedTokenId: token,
    recipientAddress: recipient, token: { tokenId: token, isNative: false, amountRaw, amount: '2.5', decimals: 6 },
    resources: { energyPriceSun: 100, bandwidthPriceSun: 1000 } };
  const intent = { kind: 'send_transfer', wallet: owner, token, recipient, amountRaw };
  const plan = { ...intent, id: 'a45d7eed-280a-4b20-8644-43801f82cb7d',
    energy: 65000, bandwidth: 350, energyPriceSun: 100, bandwidthPriceSun: 1000, feeLimitSun: 7500000,
    estimatedBurnSun: 6850000, burnBudgetSun: 6850000, paymentBurnSun: 0, feeBudgetSun: 7850000,
    expiresAt: Date.now() + 60_000, quote: null };
  return { review, prepared: { walletId: 'id', intent, plan }, privateKey };
}

test('hands the confirmed intent and exact cap off once without broadcasting or treating ambiguity as chain success', async () => {
  const h = load();
  const { review, prepared, privateKey } = relaySend(h);
  assert.deepEqual(await h.sendAssetTransfer({ mode: 'relay', review, prepared }), { txId: h.txId, acceptance: 'ambiguous' });
  assert.equal(h.state.handoffs.length, 1);
  const [input] = h.state.handoffs;
  assert.equal(input.owner, prepared.intent.wallet);
  assert.equal(input.token, prepared.intent.token);
  assert.equal(input.recipient, prepared.intent.recipient);
  assert.equal(input.amountRaw, '2500000');
  assert.equal(input.plan, prepared.plan);
  assert.equal(input.privateKey, privateKey);
  assert.equal(h.state.broadcasts, 0);
});

test('rejects mismatched keys or a changed active wallet before handoff', async () => {
  for (const change of [
    h => { h.state.privateKey = '2'.padStart(64, '0'); },
    h => { h.state.onReadSecret = () => { h.state.activeAddress = RECEIVER; }; },
  ]) {
    const h = load();
    const { review, prepared } = relaySend(h);
    change(h);
    await assert.rejects(h.sendAssetTransfer({ mode: 'relay', review, prepared }), /wallet changed|key does not belong/i);
    assert.equal(h.state.handoffs, undefined);
    assert.equal(h.state.broadcasts, 0);
  }
});

test('a handoff failure does not fall back to a local transfer or repeat the submission', async () => {
  const h = load();
  const { review, prepared } = relaySend(h);
  h.state.handoffError = new Error('relay unavailable');
  await assert.rejects(h.sendAssetTransfer({ mode: 'relay', review, prepared }), /relay unavailable/);
  assert.equal(h.state.handoffs.length, 1);
  assert.equal(h.state.broadcasts, 0);
});

test('a changed token contract or no longer spendable principal stops the approved token Send', async () => {
  for (const [state, error] of [
    [{ tokenAddress: RECEIVER }, /selected token changed/i],
    [{ tokenBalance: '2499999' }, /insufficient/i],
  ]) {
    const h = load();
    const { review, prepared } = relaySend(h);
    Object.assign(h.state, state);
    await assert.rejects(h.sendAssetTransfer({ mode: 'relay', review, prepared }), error);
    assert.equal(h.state.handoffs, undefined);
    assert.equal(h.state.broadcasts, 0);
  }
});

test('an approved send stays bound to the original wallet after navigation selects a second wallet', async () => {
  const h = load();
  h.state.activeAddress = RECEIVER;
  const bound = { ...h.input, expectedWalletId: 'id' };
  assert.equal((await h.estimateAssetTransfer(bound)).wallet.address, SENDER);
  assert.equal((await h.sendAssetTransfer(bound)).txId, h.txId);
  assert.equal(h.state.broadcasts, 1);
  h.state.walletRemoved = true;
  await assert.rejects(h.sendAssetTransfer(bound), /no longer available/i);
  assert.equal(h.state.broadcasts, 1);
});

test('preview uses exact simulated Energy and performs no signing', async () => {
  const s = load();
  s.state.energy = 130285;
  s.state.penalty = 100635;
  s.state.resources = { freeNetLimit: 412 };
  const review = await s.estimateAssetTransfer(s.input);
  assert.equal(review.resources.estimatedEnergy, 130285);
  assert.equal(review.resources.estimatedBurnSun, 130285 * 420);
  assert.equal(s.state.signs, undefined);
  assert.equal(s.state.broadcasts, 0);
  s.state.ret = [{ ret: 'FAILED' }];
  await assert.rejects(s.estimateAssetTransfer(s.input), /simulation failed/);
});

test('final contract transfer persists its hash before broadcast', async () => {
  const s = load();
  assert.equal((await s.sendAssetTransfer(s.input)).txId, s.txId);
  assert.equal(s.state.broadcasts, 1);
});

test('only an intermediate approval can advance on an included successful contract receipt', async () => {
  const s = load();
  s.state.includedInfo = { id: s.txId, blockNumber: 42, blockTimeStamp: 1000, receipt: { result: 'SUCCESS' } };
  s.state.includedBlock = { blockID: 'b'.repeat(64), block_header: { raw_data: { number: 42, timestamp: 1000 } },
    transactions: [{ txID: s.txId, ret: [{ contractRet: 'SUCCESS' }] }] };
  const options = { requireContractSuccess: true, maxWaitMs: 20, pollDelayMs: 1 };
  await assert.rejects(s.waitForTransferConfirmation(s.txId, undefined, options), /pending/);
  assert.equal((await s.waitForTransferConfirmation(s.txId, undefined, { ...options, allowIncludedSuccess: true })).receipt.blockNumber, 42);
  s.state.includedBlock.transactions[0].txID = 'c'.repeat(64);
  await assert.rejects(s.waitForTransferConfirmation(s.txId, undefined, { ...options, allowIncludedSuccess: true }), /pending/);
  assert.equal(s.state.broadcasts, 0);
});

test('wakes after an acknowledged journaled send only', async () => {
  for (const tokenId of ['trx', 'token']) {
    const s = load();
    await s.sendAssetTransfer({ ...s.input, tokenId });
    assert.equal(s.state.wakeAtBroadcast, 1);
    const rejected = load();
    rejected.state.rejectBroadcast = true;
    await assert.rejects(rejected.sendAssetTransfer({ ...rejected.input, tokenId }), /broadcast/);
    assert.equal(rejected.state.wakeAtBroadcast, undefined);
  }
});
test('payment cannot exceed the approved network fee using a stale resource cache', async () => {
  const s = load();
  s.state.resources = { EnergyLimit: 0, NetLimit: 0 };
  await assert.rejects(s.sendAssetTransfer({ ...s.input, tokenId: 'trx', requireResources: false, maxNetworkFeeSun: 0 }), /fee changed/);
  assert.equal(s.state.broadcasts, 0);
  assert.equal(s.state.saved, false);
});
test('rental deadline crossed during journaling blocks first broadcast', async () => {
  const s = load();
  let expired = false;
  await assert.rejects(s.sendAssetTransfer({ ...s.input, tokenId: 'trx', approvedSigningPurpose: 'swap',
    beforeApprovedSign() { if (expired) throw new Error('Quote expired'); },
    beforeBroadcast: async () => { s.state.saved = true; expired = true; },
  }), /Quote expired/);
  assert.equal(s.state.broadcasts, 0);
});
test('resource loss during a background pause blocks a guarded TRC20 transfer before signing', async () => {
  const s = load();
  s.state.beforeGate = state => {
    if (state.gateCalls === 2) {
      state.signingRevision = 1;
      state.resources = { EnergyLimit: 0, NetLimit: 0 };
    }
  };
  await assert.rejects(s.sendAssetTransfer({ ...s.input, approvedSigningPurpose: 'send_transfer' }), /not ready/);
  assert.equal(s.state.signs ?? 0, 0);
  assert.equal(s.state.broadcasts, 0);
});
test('contract burn uses live resources and rejects an insufficient approved fee', async () => {
  const s = load();
  s.state.resources = { EnergyLimit: 0, NetLimit: 0 };
  await assert.rejects(s.sendAssetTransfer({ ...s.input, requireResources: false, maxNetworkFeeSun: 1000000 }), /fee changed/);
  assert.equal(s.state.broadcasts, 0);
});
test('contract burn caps the transaction fee limit with bandwidth reserved', async () => {
  const s = load();
  s.state.resources = { EnergyLimit: 0, NetLimit: 0 };
  await s.sendAssetTransfer({ ...s.input, requireResources: false, maxNetworkFeeSun: 30000000 });
  assert.ok(s.state.contractFeeLimit <= 29000000);
  assert.equal(s.state.broadcasts, 1);
});
test('live resource shortfall overrides a stale sufficient cache and never burns', async () => {
  for (const tokenId of ['token', 'trx']) {
    const s = load();
    s.state.resources = { EnergyLimit: 0, NetLimit: 0 };
    await assert.rejects(s.sendAssetTransfer({ ...s.input, tokenId }), /not ready/);
    assert.equal(s.state.broadcasts, 0);
  }
});
test('unavailable Energy estimation cannot fall back to a guessed amount for guarded sends', async () => {
  const s = load();
  s.state.estimateFails = true;
  await assert.rejects(s.sendAssetTransfer(s.input), /Unable to verify/);
  assert.equal(s.state.broadcasts, 0);
});
test('changed wallet or failed durable write never broadcasts', async () => {
  for (const patch of [{ expectedWalletAddress: 'other' }, { beforeBroadcast: async () => { throw new Error('Disk'); } }]) {
    const s = load();
    await assert.rejects(s.sendAssetTransfer({ ...s.input, ...patch }), /wallet changed|Disk/);
    assert.equal(s.state.broadcasts, 0);
  }
});
test('confirmation accepts a mined success, rejects revert and retains pending uncertainty', async () => {
  const s = load();
  s.state.info = { id: s.txId, blockNumber: 42, receipt: { result: 'SUCCESS' } };
  assert.equal((await s.waitForTransferConfirmation(s.txId)).txId, s.txId);
  s.state.info.receipt.result = 'REVERT';
  await assert.rejects(s.waitForTransferConfirmation(s.txId), /REVERT/);
  s.state.info = {};
  await assert.rejects(s.waitForTransferConfirmation(s.txId, undefined, { maxWaitMs: 30, requestTimeoutMs: 10, pollDelayMs: 1 }), /pending/);
});

test('a hung node lookup returns a pending result without signing another transfer', async () => {
  const s = load();
  s.state.hangInfo = true;
  await assert.rejects(s.waitForTransferConfirmation(s.txId, undefined, {
    maxWaitMs: 30, requestTimeoutMs: 10, pollDelayMs: 1,
  }), /pending/);
  assert.equal(s.state.broadcasts, 0);
});

test('restart can rebroadcast the same unexpired signed transaction, never an expired one', async () => {
  const s = load();
  s.state.saved = true;
  const signed = { txID: s.txId, raw_data: { expiration: Date.now() + 60000 }, signature: ['signed'] };
  assert.equal((await s.waitForTransferConfirmation(s.txId, signed)).txId, s.txId);
  assert.equal(s.state.broadcasts, 1);
  s.state.info = {};
  signed.raw_data.expiration = 1;
  await assert.rejects(s.waitForTransferConfirmation(s.txId, signed, { maxWaitMs: 30, requestTimeoutMs: 10, pollDelayMs: 1 }), /pending/);
  assert.equal(s.state.broadcasts, 1);
});
