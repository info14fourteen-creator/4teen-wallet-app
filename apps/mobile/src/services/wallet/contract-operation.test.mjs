import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as feeSimulation from './tron-fee.ts';
import * as confirmationPoll from './confirmation-poll.ts';
import * as transferFee from './transfer-fee.ts';
import * as approvedOperation from './approved-operation.ts';

function load(name, dependencies) {
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(new URL(name, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(source, { module, exports: module.exports, setTimeout: callback => queueMicrotask(callback), require: name => {
    assert.ok(dependencies[name], name); return dependencies[name];
  } });
  return module.exports;
}
function scenario(signing = approvedOperation) {
  const values = new Map();
  const events = [];
  const state = { buys: 0, sends: 0, signs: 0, drafts: 0, feeLimit: 0, energy: 1000, deliveredEnergy: 1000, deliveredBandwidth: 2000, fee: 100, estimateFails: false, constantFails: false, deliveryFails: false, confirmFails: false, writeFails: false, pending: null };
  const storage = { getItem: async k => values.get(k) ?? null,
    setItem: async (k,v) => { if (state.writeFails) throw Error('Disk'); values.set(k,v); }, removeItem: async k => values.delete(k) };
  const recorded = load('./recorded-transfer.ts', { '../../privacy/async-storage': storage, './confirmation-poll': confirmationPoll });
  const ledger = load('./operation-ledger.ts', { '../../privacy/async-storage': storage,
    './recorded-transfer': recorded, './transfer-fee': transferFee,
    '../swap/relay-client': { getActiveRelaySwap: async () => null } });
  const fee = load('./operation-fee.ts', {});
  const tronWeb = {
    transactionBuilder: {
      sendTrx: async () => ({ payment: true }),
      estimateEnergy: async () => { throw Error('Unexpected budget estimator'); },
      triggerConstantContract: async () => { if (state.constantFails) throw Error('constant call unavailable');
        return { result: { result: true }, energy_used: state.energy, energy_penalty: 0, transaction: { ret: [{}] } }; },
      triggerSmartContract: async (_a,_s,options) => { state.feeLimit = options.feeLimit; return { result: { result: true }, transaction: {
        txID: (++state.drafts).toString(16).padStart(64,'0'), raw_data: { fee_limit: options.feeLimit },
      } }; },
    },
    trx: { getBalance: async () => state.balance ?? 1000000,
      getAccountResources: async () => {
        if (state.pending && state.deliveredSnapshots?.length) {
          const snapshot = state.deliveredSnapshots.shift();
          if (snapshot instanceof Error) throw snapshot;
          return snapshot;
        }
        return { EnergyLimit: state.pending ? state.deliveredEnergy : (state.ownEnergy ?? 0), EnergyUsed: 0,
          freeNetLimit: state.pending ? state.deliveredBandwidth : (state.ownFree ?? 0), freeNetUsed: 0 };
      },
      sign: async tx => { state.signs++; return tx; }, sendRawTransaction: async () => {
        state.sends++; events.push('broadcast'); return { result: !state.rejectBroadcast };
      } },
  };
  const deps = {
    '../energy-resale': { getPendingEnergyRentalQuote: async () => state.pending,
      verifyDeliveredRental: async () => { if (!state.pending || state.deliveryFails) throw Error('Delivery pending'); return state.paymentHash; },
      rentEnergyForPurpose: async ({ quote: activeQuote }) => { if (!state.pending) state.buys++; state.pending = activeQuote; if(state.deliveryFails) throw Error('Delivery pending'); return { payment: { txId: 'a'.repeat(64) } }; } },
    '../../notice/receipt-monitor-events': {
      notifyReceiptBroadcastAcknowledged: () => events.push('wake'),
      recordPaidOperationStoppedBeforeBroadcast: async stop => events.push(stop),
    },
    './recorded-transfer': recorded, './operation-ledger': ledger, './operation-fee': fee, './confirmation-poll': confirmationPoll,
    './approved-operation': signing,
    '../swap/relay-client': { handoffContractOperation: input => state.handoff(input) },
    '../swap/universal-route': { MAX_SWAP_BANDWIDTH: 4096,
      resourceDeficits: (stages, available, payment = 0) => {
        let { staked, free } = available;
        const spend = bytes => staked >= bytes ? ((staked -= bytes), 0) : free >= bytes ? ((free -= bytes), 0) : bytes;
        const paymentBurnBytes = spend(payment);
        return { energy: Math.max(0, stages.reduce((sum, stage) => sum + stage.estimatedEnergy, 0) - available.energy),
          burnBandwidth: stages.reduce((sum, stage) => sum + spend(stage.estimatedBandwidth), 0), paymentBurnBytes };
      },
      simulateSwapCall: async () => ({ result: { result: !state.constantFails }, energy_used: state.energy,
        transaction: { ret: [{}] } }) },
    './tron-fee': feeSimulation,
    './resources': { getResourceUnitPricing: async () => ({ energySun: 1, bandwidthSun: 1 }),
      estimateSignedTransactionBandwidth: tx => tx.payment ? (state.paymentBytes ?? 268) : (state.bytes ?? 300) },
    './send': { waitForTransferConfirmation: async txId => { if(state.confirmFails) throw Error('Unknown receipt'); return { txId, receipt: { fee: state.fee } }; } },
  };
  const quote = { mode: 'tronix', amountSun: '1000', energyQuantity: 1000, bandwidthQuantity: 2000,
    orderId: 'order', wallet: 'wallet', purpose: 'direct_buy' };
  const approval = { operationId: 'test-operation', wallet: 'wallet', purpose: 'direct_buy', maxFeeSun: 10000, feeSun: 1100, paymentSun: 100, quote };
  const input = { tronWeb, privateKey: 'unused', wallet: 'wallet', approval, identity: 'buy:1', contractAddress: 'contract', functionSelector: 'buyTokens()' };
  const restart = () => load('./contract-operation.ts', deps);
  return { ...restart(), restart, state, input, ledger, values, events };
}

function relayInput(s, kind) {
  const intent = kind === 'direct_buy' ? { callValueSun: 12 } : {};
  return {
    ...s.input, callValue: intent.callValueSun ?? 0,
    identity: JSON.stringify(kind === 'direct_buy' ? ['buy', s.input.contractAddress, 12] : ['liquidity', s.input.contractAddress]),
    approval: { wallet: s.input.wallet, purpose: kind, operationId: kind,
      contractRelayPlan: { wallet: s.input.wallet, kind, id: kind, intent } },
  };
}

test('direct contract relay approvals overlap by kind but cannot race a legacy local execution', async () => {
  const s = scenario();
  const releases = new Map();
  const started = [];
  s.state.handoff = async ({ plan }) => {
    started.push(plan.kind);
    return new Promise(resolve => releases.set(plan.kind, resolve));
  };
  const buy = relayInput(s, 'direct_buy');
  const liquidity = relayInput(s, 'liquidity_execute');
  const first = s.executeContractOperation(buy).catch(error => error);
  const second = s.executeContractOperation(liquidity).catch(error => error);
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(started, ['direct_buy', 'liquidity_execute']);
    await assert.rejects(s.executeContractOperation(buy), /still processing/);
    await assert.rejects(s.executeContractOperation(s.input), /still processing/);
    assert.equal(s.ledger.isExecutingContract('wallet', 'direct_buy'), true);
    releases.get('direct_buy')({ txId: 'a'.repeat(64) });
    assert.equal((await first).txId, 'a'.repeat(64));
    assert.equal(s.ledger.isExecutingContract('wallet', 'direct_buy'), false);
    assert.equal(s.ledger.isExecutingContract('wallet', 'liquidity_execute'), true);
    await assert.rejects(s.executeContractOperation(s.input), /still processing/);
  } finally {
    for (const resolve of releases.values()) resolve({ txId: 'b'.repeat(64) });
    await Promise.all([first, second]);
  }
  assert.equal((await second).txId, 'b'.repeat(64));
  assert.equal(s.ledger.isExecutingContract('wallet'), false);
  assert.deepEqual([...s.values], [], 'accepted relays do not write a legacy operation ledger');
  assert.equal(s.state.sends, 0);
  s.ledger.setExecutingContract('wallet', true, 'direct_buy');
  await assert.rejects(s.executeContractOperation(liquidity), /still processing/);
});

test('wakes the monitor after the raw contract broadcast, not on a rejected broadcast', async () => {
  const ok = scenario();
  await ok.executeContractOperation(ok.input);
  assert.deepEqual(ok.events, ['broadcast', 'wake']);
  const rejected = scenario();
  rejected.state.rejectBroadcast = true;
  await assert.rejects(rejected.executeContractOperation(rejected.input), confirmationPoll.ConfirmationPendingError);
  assert.deepEqual(rejected.events, ['broadcast']);
});

test('an exhausted paid resource check records the exact unpaid-in-TRON action as not sent', async () => {
  const s = scenario();
  s.state.deliveredEnergy = 0;
  await assert.rejects(s.executeContractOperation(s.input), /has not been sent/);
  assert.equal(s.state.sends, 0);
  assert.deepEqual(s.events.map(x => ({ ...x })), [{
    wallet: 'wallet', purpose: 'direct_buy', orderId: 'order',
    operationId: 'test-operation', paymentTxId: 'a'.repeat(64),
  }]);
});

test('confirmed stage survives partial journal cleanup without a second broadcast', async () => {
  const s = scenario();
  const first = await s.executeContractOperation(s.input);
  s.values.delete('recorded-transfer:v1:operation:wallet:direct_buy:execute');
  assert.equal(await s.restart().executeContractOperation(s.input), first);
  assert.equal(s.state.sends, 1);
});

test('retry after completed cleanup returns the confirmed transaction', async () => {
  const s = scenario(); const first = await s.executeContractOperation(s.input);
  await s.ledger.finishOperationLedger('wallet', 'direct_buy');
  assert.equal(await s.restart().executeContractOperation(s.input), first);
  assert.equal(s.state.sends, 1); assert.equal(s.state.buys, 1);
});

test('insufficient balance including call value stops before rental payment', async () => {
  const s = scenario(); s.state.balance = 11099;
  await assert.rejects(s.executeContractOperation({ ...s.input, callValue: 10000 }), /balance/);
  assert.equal(s.state.buys, 0); assert.equal(s.state.sends, 0);
});

test('rental needs cash for the rental and payment, not the delegated Energy limit', async () => {
  const s = scenario();
  s.state.balance = 11100;
  await s.executeContractOperation({ ...s.input, callValue: 10000 });
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 1);
});

test('failed preflight leaves no empty intent that blocks a different transfer', async () => {
  const s = scenario(); s.state.balance = 0;
  await assert.rejects(s.executeContractOperation(s.input), /balance/);
  assert.equal(await s.ledger.readOperationLedger('wallet', 'direct_buy'), null);
  s.state.balance = 1000000;
  await s.restart().executeContractOperation({ ...s.input, identity: 'buy:2' });
  assert.equal(s.state.sends, 1);
});

test('uses verified constant-call Energy without estimateEnergy', async () => {
  const s = scenario();
  await s.executeContractOperation(s.input);
  assert.equal(s.state.sends, 1);
});

test('unavailable simulation never sends or reserves a rental', async () => {
  const s = scenario(); s.state.constantFails = true;
  await assert.rejects(s.executeContractOperation(s.input), /Energy|resources/);
  assert.equal(s.state.sends, 0);
  assert.equal(s.state.buys, 0);
  assert.equal(await s.ledger.readOperationLedger('wallet', 'direct_buy'), null);
});

test('resuming a confirmed operation restores the enclosing transaction journal', async () => {
  const s = scenario(); await s.executeContractOperation(s.input);
  let recorded;
  const txId = await s.restart().executeContractOperation({ ...s.input, beforeBroadcast: async hash => { recorded = hash; } });
  assert.equal(recorded, txId); assert.equal(s.state.sends, 1);
});

test('one confirmed operation persists before broadcast and accounts rental plus network fee', async () => {
  const s=scenario(); await s.executeContractOperation(s.input);
  assert.equal(s.state.buys,1); assert.equal(s.state.sends,1);
  const ledger=await s.ledger.readOperationLedger('wallet','direct_buy');
  assert.equal(ledger.rentalReservedSun,1100); assert.equal(ledger.stages.execute.feeSun,100);
});
test('approved rental executes when delegated Energy replaces the burn reserve', async () => {
  const s = scenario();
  s.input.approval.maxFeeSun = 5000;
  await s.executeContractOperation(s.input);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 1);
  assert.ok(s.state.feeLimit >= s.state.energy);
});

test('liquidity waits for both resources under one rental and broadcasts only once', async () => {
  const s = scenario();
  const input = { ...s.input, identity: 'liquidity', functionSelector: 'bootstrapAndExecute()',
    approval: { ...s.input.approval, purpose: 'liquidity_execute',
      quote: { ...s.input.approval.quote, purpose: 'liquidity_execute' } } };
  s.state.deliveredBandwidth = 200;
  await assert.rejects(s.executeContractOperation(input), /Bandwidth.*not ready/);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.signs, 0);
  assert.equal(s.state.sends, 0);
  s.state.deliveredBandwidth = 300;
  await s.restart().executeContractOperation(input);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 1);
});

test('liquidity rents Bandwidth alone when the wallet already has enough Energy', async () => {
  const s = scenario();
  const input = { ...s.input, identity: 'liquidity', functionSelector: 'bootstrapAndExecute()',
    approval: { ...s.input.approval, purpose: 'liquidity_execute',
      quote: { ...s.input.approval.quote, purpose: 'liquidity_execute', energyQuantity: 0, bandwidthQuantity: 300 } } };
  s.state.ownEnergy = s.state.energy;
  await s.executeContractOperation(input);
  assert.equal(s.state.pending.energyQuantity, 0);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 1);
});

test('liquidity skips rental when the wallet already covers execution', async () => {
  const s = scenario();
  const input = { ...s.input, identity: 'liquidity', functionSelector: 'bootstrapAndExecute()',
    approval: { ...s.input.approval, purpose: 'liquidity_execute', quote: null, feeSun: 0, paymentSun: 0 } };
  s.state.ownEnergy = s.state.energy;
  s.state.ownFree = 300;
  await s.executeContractOperation(input);
  assert.equal(s.state.buys, 0);
  assert.equal(s.state.sends, 1);
});
test('rental cannot be paid when the remaining fee_limit cannot cover delegated Energy', async () => {
  const s = scenario(); s.input.approval.maxFeeSun = 3500;
  await assert.rejects(s.executeContractOperation(s.input), /budget/);
  assert.equal(s.state.buys, 0); assert.equal(s.state.sends, 0);
});
test('incomplete Energy delivery stops the final transaction after one rental payment', async () => {
  const s = scenario(); s.state.deliveredEnergy = 500;
  await assert.rejects(s.executeContractOperation(s.input), /not ready/);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 0);
});

test('a small Energy shortfall proceeds only within the separately approved fallback', async () => {
  const s = scenario();
  s.state.deliveredEnergy = 978;
  s.input.approval = { ...s.input.approval, purpose: 'swap', rentalFallbackSun: 50 };
  await s.executeContractOperation({ ...s.input, stage: 'swap' });
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 1);
});

test('the Swap tolerance does not replace an existing approved residual fee for other operations', async () => {
  const s = scenario();
  s.state.deliveredEnergy = 978;
  s.input.approval.maxExecutionBurnSun = 25;
  await s.executeContractOperation(s.input);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 1);
});

test('a one-byte Bandwidth gap cannot authorize a full Bandwidth charge above the approved fallback', async () => {
  const s = scenario();
  s.state.deliveredBandwidth = 299;
  s.input.approval = { ...s.input.approval, purpose: 'swap', rentalFallbackSun: 50 };
  await assert.rejects(s.executeContractOperation({ ...s.input, stage: 'swap' }), /Bandwidth/);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 0);
});

test('a resource shortfall above 5% blocks a swap even if the approved fallback could pay for it', async () => {
  const s = scenario();
  s.state.deliveredEnergy = 940;
  s.input.approval = { ...s.input.approval, purpose: 'swap', rentalFallbackSun: 100 };
  s.input.approval.quote = { ...s.input.approval.quote, amountSun: '3000' };
  s.input.approval.feeSun = 3100;
  await assert.rejects(s.executeContractOperation({ ...s.input, stage: 'swap' }), /Energy/);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 0);
});
test('incomplete Bandwidth delivery stops the final transaction after one rental payment', async () => {
  const s = scenario(); s.state.deliveredBandwidth = 100;
  await assert.rejects(s.executeContractOperation(s.input), /Bandwidth/);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 0);
});

for (const purpose of ['send_transfer', 'direct_buy', 'ambassador_registration', 'ambassador_withdraw', 'liquidity_execute', 'swap']) {
  test(`${purpose}: delivery visible on a later TRON read continues with exactly one rental and one broadcast`, async () => {
    const s = scenario();
    s.input.approval.purpose = purpose;
    s.state.deliveredSnapshots = [new Error('TRON timeout'), {}, { EnergyLimit: 1000, NetLimit: 299, freeNetLimit: 99 }];
    await s.executeContractOperation({ ...s.input, stage: purpose === 'swap' ? 'swap' : undefined });
    assert.equal(s.state.buys, 1);
    assert.equal(s.state.sends, 1);
  });
}

test('a quote that cannot cover the actual signed transfer bytes stops before rental payment', async () => {
  const s = scenario();
  s.input.approval.purpose = 'send_transfer';
  s.input.approval.quote.bandwidthQuantity = 349;
  s.state.bytes = 350;
  await assert.rejects(s.executeContractOperation(s.input), /Bandwidth.*No rental payment/);
  assert.equal(s.state.buys, 0);
  assert.equal(s.state.sends, 0);
});

test('rental preflight deducts the payment from the quota TRON actually uses', async () => {
  const s = scenario();
  s.state.ownFree = 500;
  s.state.bytes = 345;
  s.state.paymentBytes = 268;
  s.input.approval.quote.bandwidthQuantity = 113;
  // Free has 232 left after payment; staked gets 113. The two cannot combine.
  await assert.rejects(s.executeContractOperation(s.input), /Bandwidth.*No rental payment/);
  assert.equal(s.state.buys, 0);
  assert.equal(s.state.signs, 0);
  s.input.approval.quote.bandwidthQuantity = 345;
  await s.executeContractOperation(s.input);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 1);
});

test('a stale quote that cannot cover the live Energy estimate stops before rental payment', async () => {
  const s = scenario();
  s.state.energy = 1010;
  await assert.rejects(s.executeContractOperation(s.input), /Energy.*No rental payment/);
  assert.equal(s.state.buys, 0);
  assert.equal(s.state.sends, 0);
});

test('an explicitly resumed paid SEND cannot create a replacement payment if its payment proof is missing', async () => {
  const s = scenario();
  const approval = { ...s.input.approval, purpose: 'send_transfer', quote: { ...s.input.approval.quote, purpose: 'send_transfer' } };
  const input = { ...s.input, approval, identity: 'exact-send' };
  s.state.deliveryFails = true;
  await assert.rejects(s.executeContractOperation(input), /pending/);
  s.state.pending = null;
  s.state.deliveryFails = false;
  const resumePaidRental = { operationId: approval.operationId, orderId: approval.quote.orderId, paymentTxId: 'a'.repeat(64) };
  await assert.rejects(s.restart().executeContractOperation({ ...input, resumePaidRental }), /reconciliation|pending/);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 0);
  s.state.pending = approval.quote;
  s.state.paymentHash = resumePaidRental.paymentTxId;
  await s.restart().executeContractOperation({ ...input, resumePaidRental });
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 1);
});

test('an expired approval after delivery cannot sign a contract or pay the rental twice', async () => {
  const s = scenario();
  let checks = 0;
  await assert.rejects(s.executeContractOperation({ ...s.input, beforeContractSign() {
    if (++checks === 2) throw new Error('Quote expired');
  } }), /Quote expired/);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 0);
  await s.restart().executeContractOperation(s.input);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 1);
});
test('restart after a lost receipt confirms the same transaction without signing or spending again', async () => {
  const s=scenario(); s.state.confirmFails=true;
  await assert.rejects(s.executeContractOperation(s.input),/confirmation is pending/);
  s.state.confirmFails=false;
  await s.restart().executeContractOperation(s.input);
  assert.equal(s.state.sends,1); assert.equal(s.state.signs,1); assert.equal(s.state.buys,1);
});
test('a superseded paid swap cannot broadcast again after the renewed swap is finished', async () => {
  const s = scenario();
  const quote = { ...s.input.approval.quote, purpose: 'swap' };
  const initial = { ...s.input.approval, purpose: 'swap', quote, operationId: 'original-swap' };
  const identity = JSON.stringify(['swap', 'wallet', 'usdt', '5', '3', { toTokenId: 'trx', id: 'old' }]);
  s.state.pending = quote;
  s.state.deliveredBandwidth = 4096;
  s.state.deliveryFails = true;
  const first = { ...s.input, approval: initial, identity, stage: 'swap' };
  await assert.rejects(s.executeContractOperation(first), /pending/);
  assert.equal(s.state.sends, 0);
  s.state.deliveryFails = false;
  const renewed = { ...first, identity: JSON.stringify(['swap', 'wallet', 'usdt', '5', '3', { toTokenId: 'trx', id: 'new' }]),
    approval: { ...initial, operationId: 'renewed-swap', reuseRentalFromOperationId: 'original-swap' } };
  const txId = await s.executeContractOperation(renewed);
  await s.ledger.finishOperationLedger('wallet', 'swap', txId);
  await assert.rejects(s.executeContractOperation(first), /quote was replaced/i);
  assert.equal(await s.executeContractOperation(renewed), txId);
  assert.equal(s.state.sends, 1);
});
test('unknown delivery never falls through to burn or repays the provider', async () => {
  const s=scenario(); s.state.deliveryFails=true;
  await assert.rejects(s.executeContractOperation(s.input),/pending/);
  await assert.rejects(s.restart().executeContractOperation(s.input),/pending/);
  assert.equal(s.state.buys,1); assert.equal(s.state.sends,0);
});
test('database write failure blocks every financial action', async () => {
  const s=scenario(); s.state.writeFails=true;
  await assert.rejects(s.executeContractOperation(s.input),/Disk/);
  assert.equal(s.state.buys,0); assert.equal(s.state.sends,0);
});
test('if approved rent plus execution does not fit, stop before payment or broadcast', async () => {
  const s=scenario(); s.input.approval.maxFeeSun=3000;
  await assert.rejects(s.executeContractOperation(s.input), /budget/);
  assert.equal(s.state.buys,0); assert.equal(s.state.sends,0);
});

test('a full Permit2 simulation above the quoted Swap Energy returns the measured amount before payment', async () => {
  const s = scenario();
  const quote = { ...s.input.approval.quote, purpose: 'swap', energyQuantity: 147000 };
  const approval = { ...s.input.approval, purpose: 'swap', quote, maxFeeSun: 280000, rentalFallbackSun: 50 };
  s.state.energy = 195000;
  await assert.rejects(s.executeContractOperation({ ...s.input, approval, stage: 'swap' }), error => {
    assert.equal(error.name, 'SwapEnergyRequoteError');
    assert.equal(error.energyUsed, 195000);
    return true;
  });
  assert.equal(s.state.buys, 0);
  assert.equal(s.state.signs, 0);
  assert.equal(s.state.sends, 0);
  assert.equal(await s.ledger.readOperationLedger('wallet', 'swap'), null);
});

test('a no-rental swap above the reviewed Energy ceiling requests a new review before signing', async () => {
  const s = scenario();
  const approval = { ...s.input.approval, purpose: 'swap', quote: null, maxFeeSun: 6000 };
  s.state.energy = 3000;
  s.state.ownEnergy = 3000;
  await assert.rejects(s.executeContractOperation({ ...s.input, approval, stage: 'swap' }), error => {
    assert.equal(error.name, 'SwapEnergyRequoteError');
    assert.equal(error.energyUsed, 3000);
    assert.equal(error.keepPaidRental, false);
    return true;
  });
  assert.deepEqual([s.state.buys, s.state.signs, s.state.sends], [0, 0, 0]);
  assert.equal(await s.ledger.readOperationLedger('wallet', 'swap'), null);
});

test('after paid delivery an increased Swap Energy ceiling preserves the lease for review without a second charge', async () => {
  const s = scenario();
  const quote = { ...s.input.approval.quote, purpose: 'swap', energyQuantity: 1000 };
  const approval = { ...s.input.approval, purpose: 'swap', quote, maxFeeSun: 7000 };
  let reads = 0;
  await assert.rejects(s.executeContractOperation({ ...s.input, approval, stage: 'swap',
    refreshSwapParameters: async () => {
      if (++reads === 2) s.state.energy = 3000;
      return [];
    },
  }), error => {
    assert.equal(error.name, 'SwapEnergyRequoteError');
    assert.equal(error.energyUsed, 3000);
    assert.equal(error.keepPaidRental, true);
    return true;
  });
  assert.deepEqual([s.state.buys, s.state.signs, s.state.sends], [1, 0, 0]);
  assert.equal((await s.ledger.readOperationLedger('wallet', 'swap')).approval.quote.orderId, quote.orderId);
});

test('Swap does not pay for a rental that is too small even when the fee ceiling would fit', async () => {
  const s = scenario();
  const quote = { ...s.input.approval.quote, purpose: 'swap', energyQuantity: 147000 };
  const approval = { ...s.input.approval, purpose: 'swap', quote, maxFeeSun: 281000, rentalFallbackSun: 50 };
  s.state.energy = 195000;
  await assert.rejects(s.executeContractOperation({ ...s.input, approval, stage: 'swap' }),
    error => error.name === 'SwapEnergyRequoteError' && error.energyUsed === 195000);
  assert.equal(s.state.buys, 0);
  assert.equal(s.state.sends, 0);
});

test('the re-quoted full Swap can rent once and broadcast once, within the newly approved charges', async () => {
  const s = scenario();
  s.state.energy = s.state.deliveredEnergy = 195000;
  s.state.balance = 1100;
  const quote = { ...s.input.approval.quote, purpose: 'swap', energyQuantity: 195000 };
  const approval = { ...s.input.approval, purpose: 'swap', quote, maxFeeSun: 230000, rentalFallbackSun: 50 };
  const input = { ...s.input, approval, stage: 'swap' };
  const txId = await s.executeContractOperation(input);
  assert.equal(await s.restart().executeContractOperation(input), txId);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 1);
});
test('different operation cannot reuse a paid or pending intent', async () => {
  const s=scenario(); await s.executeContractOperation(s.input);
  await assert.rejects(s.executeContractOperation({...s.input,identity:'buy:2'}),/Previous/);
  assert.equal(s.state.sends,1);
});
test('swap stages consume the same budget, not a fresh ceiling per call', async () => {
  const s=scenario(); s.input.approval.quote=null; s.input.approval.maxFeeSun=5000; s.input.approval.feeSun=5000;
  s.state.fee=2500;
  await s.executeContractOperation({...s.input,stage:'approval'});
  await assert.rejects(s.executeContractOperation({...s.input,stage:'swap'}),/budget/);
  assert.equal(s.state.sends,1);
});

test('failed Universal Router simulation cannot rent resources or broadcast', async () => {
  const s = scenario();
  s.input.approval.purpose = 'swap';
  s.state.constantFails = true;
  await assert.rejects(s.executeContractOperation({ ...s.input, stage: 'swap' }), /simulation failed/);
  assert.equal(s.state.buys, 0);
  assert.equal(s.state.sends, 0);
});

test('Swap checks caller Energy, not sponsored Energy, on the final broadcast', async () => {
  const s = scenario();
  const address = 'TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4';
  const origin = 'TMLXiCW2ZAkvjmn79ZXa4vdHX5BE3n9x4A';
  s.input.tronWeb.address = { toHex: x => x, fromHex: x => x };
  s.input.tronWeb.trx.getContract = async () => ({ contract_address: address, origin_address: origin,
    consume_user_resource_percent: 1, origin_energy_limit: 1_000_000 });
  const resources = s.input.tronWeb.trx.getAccountResources;
  s.input.tronWeb.trx.getAccountResources = async address => address === origin ? { EnergyLimit: 1_000_000 } : resources(address);
  s.state.energy = 498_682;
  s.state.ownEnergy = 5_000;
  s.state.ownFree = 500;
  const approval = { ...s.input.approval, purpose: 'swap', quote: null, paymentSun: 0,
    feeSun: 0, maxExecutionBurnSun: 0, maxFeeSun: 12_000 };
  await s.executeContractOperation({ ...s.input, approval, stage: 'swap', contractAddress: address });
  assert.equal(s.state.sends, 1);
  assert.equal(s.state.buys, 0);
  assert.equal(s.state.feeLimit, 4_987, 'only the proven caller share is authorized if sponsorship changes in flight');
});

test('loss of sponsorship after rental never buys again or broadcasts above the approved budget', async () => {
  const s = scenario();
  const address = 'TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4', origin = 'TMLXiCW2ZAkvjmn79ZXa4vdHX5BE3n9x4A';
  s.input.tronWeb.address = { toHex: x => x, fromHex: x => x };
  s.input.tronWeb.trx.getContract = async () => ({ contract_address: address, origin_address: origin,
    consume_user_resource_percent: 1, origin_energy_limit: 1_000_000 });
  const resources = s.input.tronWeb.trx.getAccountResources;
  s.input.tronWeb.trx.getAccountResources = async address => address === origin
    ? { EnergyLimit: s.state.pending ? 0 : 1_000_000 } : resources(address);
  s.state.energy = 498_682;
  s.state.ownEnergy = 5_000;
  s.state.ownFree = 268;
  const quote = { ...s.input.approval.quote, purpose: 'swap', energyQuantity: 0 };
  const approval = { ...s.input.approval, purpose: 'swap', quote, maxFeeSun: 12_000 };
  await assert.rejects(s.executeContractOperation({ ...s.input, approval, stage: 'swap', contractAddress: address }),
    error => error.name === 'SwapEnergyRequoteError' && error.energyUsed === 498_682 && error.keepPaidRental === true);
  assert.deepEqual([s.state.buys, s.state.signs, s.state.sends], [1, 0, 0]);
});

test('delegated swap requires TRX for rental and call value, not the Energy ceiling again', async () => {
  const s = scenario();
  s.input.approval.purpose = 'swap';
  s.input.callValue = 400;
  s.state.balance = 1500;
  await s.executeContractOperation({ ...s.input, stage: 'swap' });
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 1);
});

test('swap cannot buy a rental if paying it would leave too little TRX for call value', async () => {
  const s = scenario();
  s.input.approval.purpose = 'swap';
  s.input.callValue = 401;
  s.state.balance = 1500;
  await assert.rejects(s.executeContractOperation({ ...s.input, stage: 'swap' }), /balance/);
  assert.equal(s.state.buys, 0);
});

for (const [purpose, selector] of [
  ['direct_buy', 'buyTokens()'],
  ['ambassador_registration', 'register(string)'],
  ['ambassador_withdraw', 'withdraw()'],
  ['liquidity_execute', 'execute()'],
]) {
  test(`${purpose}: wait for Energy and Bandwidth, then resume the same approved order`, async () => {
    const s = scenario();
    const approval = { ...s.input.approval, purpose, quote: { ...s.input.approval.quote, purpose } };
    const input = { ...s.input, approval, identity: purpose, functionSelector: selector };
    s.state.deliveryFails = true;
    await assert.rejects(s.executeContractOperation(input), /Delivery pending/);
    assert.equal(s.state.sends, 0);
    s.state.deliveryFails = false;
    s.state.deliveredBandwidth = 299;
    await assert.rejects(s.restart().executeContractOperation(input), /Bandwidth/);
    assert.equal(s.state.sends, 0);
    s.state.deliveredBandwidth = 300;
    await s.restart().executeContractOperation(input);
    assert.equal(s.state.buys, 1);
    assert.equal(s.state.sends, 1);
  });
}

test('first-use Swap waits for both resources and does not pay a second time for the swap after approve', async () => {
  const s = scenario();
  s.state.ownFree = 268;
  s.state.deliveredEnergy = 2000;
  const quote = { ...s.input.approval.quote, purpose: 'swap', energyQuantity: 2000 };
  const approval = { ...s.input.approval, purpose: 'swap', quote, maxFeeSun: 15000 };
  const common = { ...s.input, approval, identity: 'new-swap',
    swapAfterApproval: { estimatedEnergy: 1000, estimatedBandwidth: 300 } };
  s.state.deliveryFails = true;
  await assert.rejects(s.executeContractOperation({ ...common, stage: 'approval' }), /Delivery pending/);
  assert.equal(s.state.sends, 0);
  s.state.deliveryFails = false;
  await s.restart().executeContractOperation({ ...common, stage: 'approval' });
  await s.restart().executeContractOperation({ ...common, stage: 'swap' });
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 2);
});

test('returning unlocked after approve broadcasts the same swap once and refreshes the suspended transaction', async () => {
  const s = scenario();
  s.state.ownFree = 268;
  s.state.deliveredEnergy = 2000;
  const quote = { ...s.input.approval.quote, purpose: 'swap', energyQuantity: 2000 };
  const approval = { ...s.input.approval, purpose: 'swap', quote, maxFeeSun: 15000 };
  const common = { ...s.input, approval, identity: 'one-confirmation-swap',
    swapAfterApproval: { estimatedEnergy: 1000, estimatedBandwidth: 300 } };
  let gateReached;
  let releaseRPC;
  const waitingForRPC = new Promise(resolve => { gateReached = resolve; });
  const heldRPC = new Promise(resolve => { releaseRPC = resolve; });
  const build = s.input.tronWeb.transactionBuilder.triggerSmartContract;
  let suspendNextBuild = true;
  let swapDrafts = 0;
  s.input.tronWeb.transactionBuilder.triggerSmartContract = async (...args) => {
    if (args[1] === 'swap()') {
      swapDrafts++;
      if (suspendNextBuild) {
        suspendNextBuild = false;
        gateReached();
        await heldRPC;
      }
    }
    return build(...args);
  };
  const job = approvedOperation.startApprovedOperation('wallet', 'swap', async () => {
    await s.executeContractOperation({ ...common, stage: 'approval', functionSelector: 'approve()' });
    return s.executeContractOperation({ ...common, stage: 'swap', functionSelector: 'swap()' });
  }, () => {});
  await waitingForRPC;
  approvedOperation.pauseApprovedSigning();
  approvedOperation.setApprovedSigningWalletLocked(true);
  releaseRPC();
  try {
    const flush = () => new Promise(resolve => setImmediate(resolve));
    await flush();
    assert.deepEqual([s.state.buys, s.state.signs, s.state.sends], [1, 1, 1]);
    approvedOperation.resumeApprovedSigning();
    await flush();
    assert.deepEqual([s.state.buys, s.state.signs, s.state.sends], [1, 1, 1]);
  } finally {
    approvedOperation.resumeApprovedSigning();
    approvedOperation.setApprovedSigningWalletLocked(false);
  }
  await job.done;
  assert.equal(swapDrafts, 2, 'the draft prepared before suspension must not be signed');
  assert.deepEqual([s.state.buys, s.state.signs, s.state.sends], [1, 2, 2]);
});

for (const cases of ['no rental', 'short quoted Energy', 'short quoted Bandwidth', 'short delivered Bandwidth']) {
  test(`first-use Swap does not sign Approve if there is ${cases} for both steps`, async () => {
    const s = scenario();
    s.state.ownFree = 268;
    const quote = { ...s.input.approval.quote, purpose: 'swap',
      energyQuantity: cases === 'short quoted Energy' ? 1000 : 2000,
      bandwidthQuantity: cases === 'short quoted Bandwidth' ? 300 : 600 };
    s.state.deliveredBandwidth = cases === 'short delivered Bandwidth' ? 300 : 600;
    s.state.deliveredEnergy = 2000;
    const approval = { ...s.input.approval, purpose: 'swap', quote: cases === 'no rental' ? null : quote, maxFeeSun: 15000 };
    await assert.rejects(s.executeContractOperation({ ...s.input, approval, identity: 'new-swap', stage: 'approval',
      swapAfterApproval: { estimatedEnergy: 1000, estimatedBandwidth: 300 } }), /cover|not ready|rental/i);
    assert.equal(s.state.signs, 0);
    assert.equal(s.state.sends, 0);
    assert.equal(s.state.buys, cases === 'short delivered Bandwidth' ? 1 : 0);
  });
}

test('paid Swap refreshes its time-bound calldata after delayed delivery and never rents again', async () => {
  const s = scenario();
  const quote = { ...s.input.approval.quote, purpose: 'swap' };
  const approval = { ...s.input.approval, purpose: 'swap', quote };
  const sequence = [];
  let version = 0;
  const oldBuild = s.input.tronWeb.transactionBuilder.triggerSmartContract;
  s.input.tronWeb.transactionBuilder.triggerSmartContract = (...args) => {
    sequence.push(Number(args[3][0].value));
    return oldBuild(...args);
  };
  const input = { ...s.input, approval, stage: 'swap', parameters: [{ type: 'uint256', value: '0' }],
    refreshSwapParameters: async () => {
      if (++version === 2) assert.equal(s.state.buys, 1, 'refresh occurs after the paid delivery');
      return [{ type: 'uint256', value: String(version) }];
    } };
  const txId = await s.executeContractOperation(input);
  assert.equal(await s.restart().executeContractOperation(input), txId);
  assert.deepEqual(sequence, [1, 2]);
  assert.equal(version, 2);
  assert.equal(s.state.buys, 1);
  assert.equal(s.state.sends, 1);
});

test('an increase above the approved network-burn estimate cannot sign or send a direct Buy', async () => {
  const s = scenario();
  const approval = { ...s.input.approval, quote: null, feeSun: 1000, paymentSun: 0 };
  await assert.rejects(s.executeContractOperation({ ...s.input, approval }), /fee changed/);
  assert.equal(s.state.buys, 0);
  assert.equal(s.state.sends, 0);
});
