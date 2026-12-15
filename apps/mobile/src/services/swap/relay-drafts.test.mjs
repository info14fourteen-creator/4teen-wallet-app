import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { TronWeb, Trx, utils } from 'tronweb';
import * as relayDrafts from './relay-drafts.ts';
import { preparePermit, PERMIT2_TYPES } from './universal-route.ts';
const { prepareRelayEnvelope } = relayDrafts;

const router = 'TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4';
const permit2 = 'TTJxU3P8rHycAyFY4kVtGNfmnMH4ezcuM9';
const usdt = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const paymentAddress = 'TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR';
const hex = address => TronWeb.address.toHex(address).toLowerCase();
const tx = utils.transaction;
const coder = utils.ethersUtils.AbiCoder.defaultAbiCoder();
const value = tx => tx.raw_data.contract[0].parameter.value;

function recalculate(transaction) {
  const pb = tx.txJsonToPb(transaction);
  transaction.txID = tx.txPbToTxID(pb).slice(2);
  transaction.raw_data_hex = tx.txPbToRawDataHex(pb).toLowerCase();
  return transaction;
}

function fixture() {
  const key = randomBytes(32).toString('hex');
  const owner = TronWeb.address.fromPrivateKey(key);
  const now = Date.now();
  const tron = new TronWeb({ fullHost: 'https://no-network.invalid' });
  const trace = [];
  const state = { revision: 0, gate: false, minNodeExpiration: now + 55_000 };
  tron.fullNode.request = async path => assert.fail(`Unexpected network request: ${path}`);
  tron.trx.getCurrentRefBlockParams = async () => {
    trace.push('draft');
    return { ref_block_bytes: '1234', ref_block_hash: '0011223344556677',
      expiration: state.minNodeExpiration, timestamp: now };
  };
  const input = {
    id: 'fixture-operation', owner, tron, expiresAt: now + 40_000, order: null,
    feeBudgetSun: 20_000_000, bandwidthPriceSun: 1000,
    swap: {
      contractAddress: router, functionSelector: 'execute(bytes,bytes[],uint256)',
      parameters: [{ type: 'bytes', value: '0x1204' }, { type: 'bytes[]', value: ['0x1234', '0x56'] },
        { type: 'uint256', value: String(Math.floor((now + 60_000) / 1000)) }],
      callValue: 0, feeLimitSun: 600_000,
    },
    withApprovedSigning: async fn => {
      state.gate = true;
      try { return await fn(state.revision); } finally { state.gate = false; }
    },
    sign: async transaction => {
      assert.equal(state.gate, true);
      trace.push('sign');
      return { ...await tron.trx.sign(transaction, key), privateKey: 'must-not-be-serialized' };
    },
  };
  const approval = {
    contractAddress: usdt, functionSelector: 'approve(address,uint256)',
    parameters: [{ type: 'address', value: permit2 }, { type: 'uint256', value: '25000000' }],
    callValue: 0, feeLimitSun: 320_000,
  };
  const order = { id: 'fixture-order', paymentAddress, amountSun: 2_765_157,
    expiresAt: now + 35_000, energy: 400_000, bandwidth: 3200 };
  const withPermit = (swap = input.swap, permitExpiry = Number(swap.parameters[2].value), amount = '25000000') => {
    const { domain, message } = preparePermit(usdt, amount, router, 7n, permitExpiry);
    const signature = tron.trx._signTypedData(domain, PERMIT2_TYPES, message, key);
    const permit = coder.encode(['((address,uint160,uint48,uint48),address,uint256)', 'bytes'], [
      [[message.details.token, amount, permitExpiry, 7], message.spender, permitExpiry], signature,
    ]);
    return { ...swap, parameters: [
      { type: 'bytes', value: '0x0a1204' },
      { type: 'bytes[]', value: [permit, ...swap.parameters[1].value] },
      swap.parameters[2],
    ] };
  };
  return { now, input, order, approval, trace, state, withPermit, key };
}

const contractTargets = {
  token: 'TMLXiCW2ZAkvjmn79ZXa4vdHX5BE3n9x4A',
  controller: 'TF8yhohRfMxsdVRr7fFrYLh5fxK8sAFkeZ',
  liquidity: 'TF1HfU8fwr4h8pm3nKnf9id7y3FEpaUvWa',
};
const selector = name => TronWeb.sha3(name).slice(2, 10);
const contractDraftCases = [
  ['direct_buy', { callValueSun: 500_000 }, 'token', selector('buyTokens()'), 500_000],
  ['ambassador_registration', { slugHash: 'ab'.repeat(32) }, 'controller',
    selector('registerAsAmbassador(bytes32,bytes32)') + 'ab'.repeat(32) + '0'.repeat(64), 0],
  ['ambassador_withdraw', {}, 'controller', selector('withdrawRewards()'), 0],
  ['liquidity_execute', {}, 'liquidity', selector('bootstrapAndExecute()'), 0],
];

test('contract drafts sign only the configured target, exact calldata and typed call principal', async () => {
  assert.equal(typeof relayDrafts.prepareContractRelayEnvelope, 'function');
  for (const [kind, intent, target, calldata, principal] of contractDraftCases) {
    const { input, order, trace } = fixture();
    const envelope = await relayDrafts.prepareContractRelayEnvelope({
      ...input, kind, intent, feeLimitSun: 750_000, maxBandwidth: 600, order: principal ? order : null,
    }, contractTargets);
    assert.equal(envelope.kind, kind);
    assert.deepEqual(envelope.intent, intent);
    assert.deepEqual(Object.keys(envelope.steps), principal ? ['payment', 'swap'] : ['swap']);
    assert.equal(value(envelope.steps.swap).data, calldata);
    assert.equal(value(envelope.steps.swap).contract_address, hex(contractTargets[target]));
    assert.equal(value(envelope.steps.swap).call_value ?? 0, principal);
    assert.equal(envelope.steps.swap.raw_data.fee_limit, 750_000);
    assert.equal(Trx.ecRecover(envelope.steps.swap), input.owner);
    assert.deepEqual(trace, principal ? ['draft', 'draft', 'sign', 'sign'] : ['draft', 'sign']);
  }
});

test('contract draft tampering never reaches the signer', async () => {
  assert.equal(typeof relayDrafts.prepareContractRelayEnvelope, 'function');
  for (const change of [
    value => { value.contract_address = hex(router); },
    value => { value.data = selector('withdrawRewards()'); },
    value => { value.call_value = 500_001; },
    value => { value.call_token_value = 1; value.token_id = 1000001; },
    (_value, raw) => { raw.fee_limit++; },
  ]) {
    const { input, trace } = fixture();
    const builder = input.tron.transactionBuilder;
    const build = builder.triggerSmartContract.bind(builder);
    builder.triggerSmartContract = async (...args) => {
      const result = await build(...args);
      change(value(result.transaction), result.transaction.raw_data);
      recalculate(result.transaction);
      return result;
    };
    await assert.rejects(relayDrafts.prepareContractRelayEnvelope({
      ...input, kind: 'direct_buy', intent: { callValueSun: 500_000 }, feeLimitSun: 750_000, maxBandwidth: 600,
    }, contractTargets), /draft|does not match/i);
    assert.deepEqual(trace, ['draft']);
  }
});

test('prepares the full signed payment, approval and swap without submitting anything', async () => {
  const { input, approval, order, trace, withPermit } = fixture();
  const envelope = await prepareRelayEnvelope({ ...input, approval, order, swap: withPermit() });
  assert.deepEqual(trace, ['draft', 'draft', 'draft', 'sign', 'sign', 'sign']);
  assert.deepEqual(Object.keys(envelope).sort(), ['expiresAt', 'feeBudgetSun', 'id', 'order', 'steps', 'wallet']);
  assert.equal(envelope.id, input.id);
  assert.equal(envelope.wallet, input.owner);
  assert.equal(envelope.expiresAt, input.expiresAt);
  assert.equal(envelope.feeBudgetSun, input.feeBudgetSun);
  assert.deepEqual(envelope.order, order);
  const { payment, approval: approve, swap } = envelope.steps;
  assert.equal(value(payment).to_address, hex(paymentAddress));
  assert.equal(value(payment).amount, 2_765_157);
  assert.equal(value(approve).contract_address, hex(usdt));
  assert.equal(value(approve).data.slice(0, 8), '095ea7b3');
  const [spender, amount] = coder.decode(['address', 'uint256'], '0x' + value(approve).data.slice(8));
  assert.equal('41' + spender.slice(2).toLowerCase(), hex(permit2));
  assert.equal(amount, 25_000_000n);
  assert.equal(approve.raw_data.fee_limit, 320_000);
  assert.equal(value(swap).contract_address, hex(router));
  assert.equal(value(swap).data.slice(0, 8), '3593564c');
  assert.equal(swap.raw_data.fee_limit, 600_000);
  assert.equal(payment.raw_data.expiration, order.expiresAt);
  for (const signed of [payment, approve, swap]) {
    if (signed !== payment) assert.equal(signed.raw_data.expiration, input.expiresAt);
    assert.equal(Trx.ecRecover(signed), input.owner);
    assert.equal(Object.hasOwn(signed, 'privateKey'), false);
  }
});

test('keeps a shorter node deadline and does not invent optional steps', async () => {
  const { input, now, state } = fixture();
  state.minNodeExpiration = now + 30_000;
  const output = await prepareRelayEnvelope(input);
  assert.equal(output.order, null);
  assert.equal(output.expiresAt, state.minNodeExpiration);
  assert.deepEqual(Object.keys(output.steps), ['swap']);
});

test('builds only the exact token transfer and optional rental under the one device approval', async () => {
  const { input, order, trace } = fixture();
  const intent = { token: usdt, recipient: paymentAddress, amountRaw: '1250000' };
  const call = { contractAddress: usdt, functionSelector: 'transfer(address,uint256)',
    parameters: [{ type: 'address', value: paymentAddress }, { type: 'uint256', value: '1250000' }],
    callValue: 0, feeLimitSun: 3_600_000 };
  const result = await prepareRelayEnvelope({ ...input, order, swap: call, transfer: intent });
  assert.deepEqual(trace, ['draft', 'draft', 'sign', 'sign']);
  assert.equal(result.kind, 'send_transfer');
  assert.deepEqual(result.intent, intent);
  assert.equal(value(result.steps.swap).contract_address, hex(usdt));
  assert.equal(value(result.steps.swap).data, 'a9059cbb' + coder.encode(['address', 'uint256'],
    ['0x' + hex(paymentAddress).slice(2), 1_250_000]).slice(2));
  assert.equal(result.steps.approval, undefined);
  await assert.rejects(prepareRelayEnvelope({ ...input, order, swap: call, transfer: { ...intent, amountRaw: '1250001' } }));
});

test('refuses an unpaired existing order without drafting a second payment', async () => {
  const { input, order, trace, now } = fixture();
  const expiredQuote = { ...order, expiresAt: now - 1_000 };
  await assert.rejects(prepareRelayEnvelope({ ...input, order: expiredQuote, paymentRequired: false }), /order|payment/i);
  assert.deepEqual(trace, []);
});

test('extends approval and swap only on opt-in without changing their TAPOS or calls', async () => {
  const { input, approval, order, now, state, withPermit } = fixture();
  const deadline = Math.floor((now + 5 * 60_000) / 1000);
  input.swap.parameters[2].value = String(deadline);
  input.expiresAt = deadline * 1000;
  const original = [];
  const builder = input.tron.transactionBuilder;
  const build = builder.triggerSmartContract.bind(builder);
  builder.triggerSmartContract = async (...args) => {
    const result = await build(...args);
    original.push(result.transaction);
    return result;
  };
  const base = { ...input, approval, order, swap: withPermit() };
  const normal = await prepareRelayEnvelope(base);
  assert.equal(normal.expiresAt, state.minNodeExpiration);
  assert.equal(normal.steps.approval.raw_data.expiration, state.minNodeExpiration);
  assert.equal(normal.steps.swap.raw_data.expiration, state.minNodeExpiration);
  const extended = await prepareRelayEnvelope({ ...base, extendExecutionExpiry: true });
  assert.equal(extended.expiresAt, deadline * 1000);
  assert.equal(extended.steps.payment.raw_data.expiration, order.expiresAt);
  assert.equal(extended.steps.payment.txID, normal.steps.payment.txID);
  for (const [i, step] of ['approval', 'swap'].entries()) {
    const signed = extended.steps[step];
    const draft = original[i + 2];
    assert.equal(signed.raw_data.expiration, extended.expiresAt);
    assert.deepEqual({ ...signed.raw_data, expiration: draft.raw_data.expiration }, draft.raw_data);
    assert.notEqual(signed.txID, draft.txID);
    assert.equal(Trx.ecRecover(signed), input.owner);
  }
});

test('bounds execution expiry by the inline Permit2 deadline even with opt-in extension', async () => {
  const { input, approval, now, withPermit } = fixture();
  input.swap.parameters[2].value = String(Math.floor((now + 5 * 60_000) / 1000));
  input.expiresAt = now + 5 * 60_000;
  const permitDeadline = Math.floor((now + 2 * 60_000) / 1000);
  const result = await prepareRelayEnvelope({ ...input, approval,
    swap: withPermit(input.swap, permitDeadline), extendExecutionExpiry: true });
  assert.equal(result.expiresAt, permitDeadline * 1000);
  assert.equal(result.steps.approval.raw_data.expiration, result.expiresAt);
  assert.equal(result.steps.swap.raw_data.expiration, result.expiresAt);
});

test('mobile proof and first-use Permit2 envelope are accepted by the HTTP relay, without chain writes', async () => {
  const require = createRequire(import.meta.url);
  // Release-only mobile checkouts intentionally don't include the latest
  // API. Point this integration test at the exact server revision under QA.
  const api = process.env.WALLET_RELAY_TEST_API_SRC ||
    fileURLToPath(new URL('../../../../api/src/', import.meta.url));
  const entry = resolve(api, 'services/swap-relay/runtime.js');
  const originalPath = require.resolve(entry);
  const mobile = fixture();
  const { input, approval, order, withPermit } = mobile;
  const id = randomUUID();
  const secret = 'ae'.repeat(32);
  const envelope = await prepareRelayEnvelope({ ...input, id, approval, order, swap: withPermit(),
    extendExecutionExpiry: true });
  envelope.burnBudgetSun = 0;
  envelope.paymentBurnSun = 350_000;
  const h = createHash('sha256').update(secret).digest('hex');
  const q = envelope.order;
  const proofText = ['4TEEN Swap Relay v1', id, h, String(envelope.expiresAt), String(envelope.feeBudgetSun),
    '0', '350000', q.id, q.paymentAddress, q.amountSun, q.expiresAt, q.energy, q.bandwidth,
    envelope.steps.payment.txID, envelope.steps.approval.txID, envelope.steps.swap.txID].join('\n');
  const proof = await input.tron.trx.signMessageV2(proofText, mobile.key);
  const accepted = [];
  const actual = require(entry);
  require.cache[originalPath].exports = { enabled: () => true, wakeSwapRelayWorker: () => {}, getStore: () => ({
    accept: async (saved, access) => {
      assert.equal(access, secret);
      accepted.push(saved);
      return { id, state: 'pending', stage: 'payment', expires_at: new Date(saved.expiresAt),
        swap_hash: saved.steps.swap.txID };
    },
  }) };
  const routePath = require.resolve(resolve(api, 'routes/swap-relay.js'));
  delete require.cache[routePath];
  const router = require(routePath);
  const handler = router.stack.find(layer => layer.route?.path === '/jobs').route.stack[0].handle;
  try {
    const send = async body => {
      const result = {};
      const res = { status(code) { result.code = code; return this; },
        sendStatus(code) { result.code = code; }, json(json) { result.json = json; } };
      await handler({ body, get: () => `Bearer ${secret}` }, res);
      return result;
    };
    const submitted = await send({ envelope, proof });
    assert.equal(submitted.code, 202);
    assert.equal(submitted.json.txId, envelope.steps.swap.txID);
    assert.equal(accepted.length, 1);
    const drift = await send({ envelope: { ...envelope, paymentBurnSun: 500_000 }, proof });
    assert.equal(drift.code, 403);
    assert.equal(accepted.length, 1);
  } finally {
    require.cache[originalPath].exports = actual;
    delete require.cache[routePath];
  }
});

test('will not sign an approval without the matching inline Permit2 token and exact amount', async () => {
  const { input, approval, trace, withPermit } = fixture();
  await assert.rejects(prepareRelayEnvelope({ ...input, approval }), /approval|permit/i);
  await assert.rejects(prepareRelayEnvelope({ ...input, approval,
    swap: withPermit(input.swap, Number(input.swap.parameters[2].value), '25000001') }), /approval|permit/i);
  assert.deepEqual(trace, []);
});

test('execution and payment respect their independent router and eight-minute limits', async () => {
  const { input, order, now, state } = fixture();
  state.minNodeExpiration = now + 55_000;
  input.expiresAt = now + 12 * 60_000;
  input.swap.parameters[2].value = String(Math.floor((now + 10 * 60_000) / 1000));
  const output = await prepareRelayEnvelope({
    ...input, order: { ...order, expiresAt: now + 60_000 }, extendExecutionExpiry: true,
  });
  assert.ok(output.expiresAt >= now + 8 * 60_000 - 1000);
  assert.ok(output.expiresAt <= now + 8 * 60_000);
  assert.equal(output.steps.swap.raw_data.expiration, output.expiresAt);
  assert.equal(output.steps.payment.raw_data.expiration, state.minNodeExpiration);
  const shortRouter = Math.floor((now + 34_000) / 1000);
  input.swap.parameters[2].value = String(shortRouter);
  const short = await prepareRelayEnvelope({ ...input, order, extendExecutionExpiry: true });
  assert.equal(short.expiresAt, shortRouter * 1000);
  assert.ok(short.steps.payment.raw_data.expiration <= short.expiresAt);
});

test('does not extend an expired node draft', async () => {
  const { input, now, state, trace } = fixture();
  state.minNodeExpiration = now - 100;
  await assert.rejects(prepareRelayEnvelope({ ...input, extendExecutionExpiry: true }), /expir|draft/i);
  assert.deepEqual(trace, ['draft']);
});

test('rejects insufficient validity left before signing', async () => {
  const { input, trace, now } = fixture();
  await assert.rejects(prepareRelayEnvelope({ ...input, expiresAt: now + 5000 }), /expir|validity/i);
  assert.deepEqual(trace, []);
});

test('refuses a draft with a valid hash but changed contract calldata', async () => {
  const { input, trace } = fixture();
  const builder = input.tron.transactionBuilder;
  const build = builder.triggerSmartContract.bind(builder);
  builder.triggerSmartContract = async (...args) => {
    const result = await build(...args);
    value(result.transaction).data += '00';
    recalculate(result.transaction);
    return result;
  };
  await assert.rejects(prepareRelayEnvelope(input), /call|draft/i);
  assert.deepEqual(trace, ['draft']);
});

test('rejects an approval for a different spender before drafting', async () => {
  const { input, approval, trace } = fixture();
  approval.parameters[0].value = router;
  await assert.rejects(prepareRelayEnvelope({ ...input, approval }), /approval/i);
  assert.deepEqual(trace, []);
});

test('enforces both the signed Bandwidth limit and total funding ceiling before signing', async () => {
  const { input, trace } = fixture();
  await assert.rejects(prepareRelayEnvelope({ ...input, swap: { ...input.swap, maxBandwidth: 100 } }), /bandwidth/i);
  assert.deepEqual(trace, ['draft']);
  await assert.rejects(prepareRelayEnvelope({ ...input, feeBudgetSun: input.swap.feeLimitSun }), /budget/i);
  assert.deepEqual(trace, ['draft', 'draft']);
});

test('does not return an envelope if signing authorization changes between steps', async () => {
  const { input, order, state, trace } = fixture();
  const sign = input.sign;
  await assert.rejects(prepareRelayEnvelope({ ...input, order, sign: async tx => {
    const result = await sign(tx);
    state.revision++;
    return result;
  } }), /signing|approval/i);
  assert.deepEqual(trace, ['draft', 'draft', 'sign']);
});

test('rejects a signer result with different transaction bytes', async () => {
  const { input } = fixture();
  await assert.rejects(prepareRelayEnvelope({ ...input, sign: async unsigned => {
    const signed = await input.sign(unsigned);
    signed.raw_data.expiration--;
    return recalculate(signed);
  } }), /sign|draft/i);
});
