const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const test = require('node:test');
const { TronWeb, utils } = require('tronweb');
const env = require('../../config/env');

const now = 1_800_000_000_000;
const router = 'TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4';
const permit2 = 'TTJxU3P8rHycAyFY4kVtGNfmnMH4ezcuM9';
const usdt = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const owner = utils.accounts.generateAccount();
const other = utils.accounts.generateAccount();
const address = value => TronWeb.address.toHex(value).toLowerCase();
const selector = method => TronWeb.sha3(method).slice(2, 10);
const encode = (method, types, args) => selector(method) + utils.abi.encodeParams(types, args).slice(2);
const deadline = (now + 120_000) / 1000;
const execute = (commands, inputs, until = deadline) =>
  encode('execute(bytes,bytes[],uint256)', ['bytes', 'bytes[]', 'uint256'], [commands, inputs, until]);
const approve = (spender, amount) => encode('approve(address,uint256)', ['address', 'uint256'], [spender, amount]);
const swapArgs = utils.abi.encodeParams(['address', 'uint256', 'uint256', 'bytes', 'bool'],
  [owner.address.base58, 50_000_000, 10_000_000, '0x' + address(usdt).slice(2) + '0001f4' + address(router).slice(2), true]);
function permitArgs(amount = 50_000_000, token = usdt, target = router, signer = owner) {
  const erc = value => '0x' + address(value).slice(2);
  const domain = { name: 'Permit2', chainId: 728126428, verifyingContract: erc(permit2) };
  const types = {
    PermitDetails: [{ name: 'token', type: 'address' }, { name: 'amount', type: 'uint160' },
      { name: 'expiration', type: 'uint48' }, { name: 'nonce', type: 'uint48' }],
    PermitSingle: [{ name: 'details', type: 'PermitDetails' }, { name: 'spender', type: 'address' },
      { name: 'sigDeadline', type: 'uint256' }],
  };
  const details = { token: erc(token), amount, expiration: deadline, nonce: 0 };
  const spender = erc(target);
  const message = { details, spender, sigDeadline: deadline };
  const signature = utils.typedData.signTypedData(domain, types, message, signer.privateKey);
  return utils.abi.encodeParams(['tuple(tuple(address,uint160,uint48,uint48),address,uint256)', 'bytes'],
    [[[details.token, amount, deadline, 0], spender, deadline], signature]);
}

function sign(type, value, { signer = owner, header = {}, changePb } = {}) {
  const raw_data = {
    ref_block_bytes: '1234',
    ref_block_hash: '0123456789abcdef',
    expiration: now + 90_000,
    timestamp: now - 1_000,
    ...(type === 'TriggerSmartContract' ? { fee_limit: 10_000_000 } : {}),
    ...header,
    contract: [{ type, parameter: { type_url: 'type.googleapis.com/protocol.' + type,
      value: { owner_address: owner.address.hex.toLowerCase(), ...value } } }],
  };
  const pb = utils.transaction.txJsonToPb({ raw_data, visible: false });
  changePb?.(pb.getRawData());
  const raw_data_hex = utils.transaction.txPbToRawDataHex(pb).toLowerCase();
  const txID = createHash('sha256').update(Buffer.from(raw_data_hex, 'hex')).digest('hex');
  return utils.crypto.signTransaction(signer.privateKey, { raw_data, raw_data_hex, txID, visible: false });
}

function payment({ to = other.address.base58, amount = 2_765_157, ...options } = {}) {
  return sign('TransferContract', { to_address: address(to), amount }, options);
}

function trigger({ target = router, data = execute('0x00', [swapArgs]), callValue = 0, flags = {}, ...options } = {}) {
  return sign('TriggerSmartContract', { contract_address: address(target), call_value: callValue, data, ...flags }, options);
}

function envelope({ order = null, steps = { swap: trigger() }, ...rest } = {}) {
  return { id: 'relay-1234', wallet: owner.address.base58, expiresAt: now + 120_000,
    feeBudgetSun: 30_000_000, order, steps, ...rest };
}
const rental = { id: 'ord_fixture', paymentAddress: other.address.base58, amountSun: '2765157',
  expiresAt: new Date(now + 100_000).toISOString(), energy: 130_000, bandwidth: 350 };
const validate = input => require('./validate').validateEnvelope(input, now);
const validateV2 = input => require('./validate').validateEnvelope(input, now, { version: 2 });
const rejects = input => assert.throws(() => validate(input), { name: 'SwapRelayValidationError' });

test('the optional rental top-up belongs to v2 and is capped by the rental and aggregate fee', () => {
  const input = envelope({ kind: 'swap', order: rental, steps: { payment: payment(), swap: trigger() },
    rentalFallbackSun: 138257 });
  assert.equal(validateV2(input).rentalFallbackSun, 138257);
  for (const invalid of [{ ...input, rentalFallbackSun: 2_138_258 },
    { ...input, order: { ...rental, bandwidth: 0 }, rentalFallbackSun: 138258 }, { ...input, rentalFallbackSun: 0 },
    { ...input, burnBudgetSun: 29_000_000 }, envelope({ kind: 'swap', rentalFallbackSun: 1 })]) {
    assert.throws(() => validateV2(invalid), { name: 'SwapRelayValidationError' });
  }
  rejects(envelope({ order: rental, steps: input.steps, rentalFallbackSun: 1 }));
});

test('v2 admission binds the additional network allowance to the existing one-time wallet proof', async t => {
  const { once } = require('node:events');
  const express = require('express');
  const runtime = require('./runtime');
  t.mock.method(runtime, 'enabled', () => true);
  t.mock.method(runtime, 'wakeSwapRelayWorker', () => {});
  const id = 'a'.repeat(36);
  const secret = '1'.repeat(64);
  const accepted = [];
  t.mock.method(runtime, 'getStore', () => ({
    accept: async value => {
      accepted.push(value.rentalFallbackSun);
      return { id, expires_at: value.expiresAt, swap_hash: value.steps.swap.txID, stage: 'payment', state: 'pending' };
    },
  }));
  t.mock.method(Date, 'now', () => now);
  const input = envelope({ id, kind: 'swap', order: rental, steps: { payment: payment(), swap: trigger() },
    rentalFallbackSun: 138257 });
  const payload = validateV2(input);
  const message = ['4TEEN Operation Relay v2', 'swap', id,
    createHash('sha256').update(secret).digest('hex'), payload.expiresAt, payload.feeBudgetSun, 0, 0,
    payload.order.id, payload.order.paymentAddress, payload.order.amountSun, payload.order.expiresAt,
    payload.order.energy, payload.order.bandwidth, payload.steps.payment.txID, '-', payload.steps.swap.txID,
    'rentalFallbackSun:138257'].join('\n');
  const tron = new TronWeb({ fullHost: 'http://127.0.0.1:1', privateKey: owner.privateKey });
  const proof = await tron.trx.signMessageV2(message);
  const app = express().use(express.json(), require('../../routes/swap-relay').operationRouter);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const submit = envelope => fetch(`http://127.0.0.1:${server.address().port}/jobs`, { method: 'POST',
    headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
    body: JSON.stringify({ envelope, proof }),
  });
  assert.equal((await submit({ ...input, rentalFallbackSun: 138258 })).status, 403);
  assert.equal((await submit(input)).status, 202);
  assert.deepEqual(accepted, [138257]);
});

test('normalizes a swap-only envelope and preserves broadcast bytes without aliasing input', () => {
  const input = envelope({ wallet: owner.address.hex, expiresAt: new Date(now + 120_000).toISOString() });
  const result = validate(input);
  assert.equal(result.wallet, owner.address.base58);
  assert.equal(result.expiresAt, now + 120_000);
  assert.equal(result.createdAt, now - 1_000);
  assert.equal(result.order, null);
  assert.equal(result.steps.swap.txID, input.steps.swap.txID);
  assert.equal(result.steps.swap.raw_data_hex, input.steps.swap.raw_data_hex);
  assert.equal(result.steps.swap.raw_data.contract[0].parameter.value.contract_address, address(router));
  assert.notEqual(result.steps.swap.raw_data.contract[0].parameter.value, input.steps.swap.raw_data.contract[0].parameter.value);
  assert.ok(utils.transaction.txCheck(result.steps.swap));
});

test('normalizes an exact locked rental and an exact approval bound to its swap Permit2 command', () => {
  const approval = trigger({ target: usdt, data: approve(permit2, 50_000_000) });
  const swap = trigger({ data: execute('0x0a00', [permitArgs(), swapArgs]) });
  const good = validate(envelope({ order: rental, steps: { payment: payment(), approval, swap } }));
  assert.equal(good.order.amountSun, 2_765_157);
  assert.equal(good.order.expiresAt, now + 100_000);
  assert.equal(good.steps.approval.txID, approval.txID);
  assert.ok(utils.transaction.txCheck(good.steps.payment));
});

test('normalizes visible addresses and hex case back into an equivalent broadcastable transaction', () => {
  const tx = trigger();
  tx.visible = true;
  tx.txID = tx.txID.toUpperCase();
  tx.raw_data_hex = tx.raw_data_hex.toUpperCase();
  tx.raw_data.contract[0].parameter.value.owner_address = owner.address.base58;
  tx.raw_data.contract[0].parameter.value.contract_address = router;
  const result = validate(envelope({ steps: { swap: tx } })).steps.swap;
  assert.equal(result.visible, false);
  assert.equal(result.txID, tx.txID.toLowerCase());
  assert.ok(utils.transaction.txCheck(result));
});

test('rejects split orders and payments and independently signed recipient or amount mismatches', () => {
  const swap = trigger();
  rejects(envelope({ order: rental, steps: { swap } }));
  rejects(envelope({ steps: { payment: payment(), swap } }));
  rejects(envelope({ order: rental, steps: { payment: payment({ amount: 2_765_158 }), swap } }));
  rejects(envelope({ order: rental, steps: { payment: payment({ to: owner.address.base58 }), swap } }));
});

test('rejects a forged TXID, JSON divergence and wrong signer or owner', () => {
  const swap = trigger();
  rejects(envelope({ steps: { swap: { ...swap, txID: 'a'.repeat(64) } } }));
  const divergent = structuredClone(swap);
  divergent.raw_data.fee_limit++;
  rejects(envelope({ steps: { swap: divergent } }));
  rejects(envelope({ steps: { swap: trigger({ signer: other }) } }));
  rejects(envelope({ wallet: other.address.base58, steps: { swap } }));
  rejects(envelope({ steps: { swap: { ...swap, signature: [...swap.signature, ...swap.signature] } } }));
});

test('rejects correctly signed protobuf with hidden memo or a second contract', () => {
  rejects(envelope({ steps: { swap: trigger({ changePb: raw => raw.setData(Uint8Array.of(1)) }) } }));
  rejects(envelope({ steps: { swap: trigger({ changePb: raw => raw.addContract(raw.getContractList()[0]) }) } }));
});

test('rejects extra properties, non-owner permission and non-TRX call values', () => {
  for (const field of ['ret', 'metadata']) {
    rejects(envelope({ steps: { swap: { ...trigger(), [field]: [] } } }));
  }
  const tx = trigger();
  tx.raw_data.contract[0].Permission_id = 2;
  rejects(envelope({ steps: { swap: tx } }));
  rejects(envelope({ steps: { swap: trigger({ flags: { token_id: 1000001, call_token_value: 1 } }) } }));
  rejects(envelope({ metadata: {} }));
  rejects(envelope({ steps: { swap: trigger(), refund: payment() } }));
});

test('rejects a different target, selector, non-swap program, and malformed or noncanonical ABI', () => {
  rejects(envelope({ steps: { swap: trigger({ target: other.address.base58 }) } }));
  rejects(envelope({ steps: { swap: trigger({ data: approve(permit2, 50) }) } }));
  rejects(envelope({ steps: { swap: trigger({ data: execute('0x04', [swapArgs]) }) } }));
  rejects(envelope({ steps: { swap: trigger({ data: execute('0x0008', [swapArgs]) }) } }));
  rejects(envelope({ steps: { swap: trigger({ data: execute('0x00', [swapArgs]) + '00'.repeat(32) }) } }));
});

test('rejects expired or unbounded authorization and expiry beyond payment, envelope or router deadline', () => {
  rejects(envelope({ expiresAt: now }));
  rejects(envelope({ expiresAt: now + 3_600_000 }));
  rejects(envelope({ expiresAt: now + 80_000 }));
  rejects(envelope({ steps: { swap: trigger({ header: { expiration: now } }) } }));
  rejects(envelope({ steps: { swap: trigger({ data: execute('0x00', [swapArgs], (now + 80_000) / 1000) }) } }));
  rejects(envelope({ order: { ...rental, expiresAt: now + 80_000 }, steps: { payment: payment(), swap: trigger() } }));
});

test('rejects unbounded, different or unbound approval and the wrong Permit2 spender', () => {
  const swap = trigger({ data: execute('0x0a00', [permitArgs(), swapArgs]) });
  for (const data of [approve(permit2, 0), approve(permit2, 49_999_999), approve(router, 50_000_000),
    approve(permit2, (1n << 256n) - 1n)]) {
    rejects(envelope({ steps: { approval: trigger({ target: usdt, data }), swap } }));
  }
  const approval = trigger({ target: usdt, data: approve(permit2, 50_000_000) });
  rejects(envelope({ steps: { approval, swap: trigger() } }));
  rejects(envelope({ steps: { approval, swap: trigger({ data: execute('0x0a00', [permitArgs(50_000_000, router), swapArgs]) }) } }));
  rejects(envelope({ steps: { approval, swap: trigger({ data: execute('0x0a00', [permitArgs(50_000_000, usdt, permit2), swapArgs]) }) } }));
  rejects(envelope({ steps: { approval: trigger({ target: usdt, data: approve(permit2, 50_000_000), callValue: 1 }), swap } }));
});

test('rejects a well-formed Permit2 approval for a different signer even with a valid outer swap signature', () => {
  const approval = trigger({ target: usdt, data: approve(permit2, 50_000_000) });
  const swap = trigger({ data: execute('0x0a00', [permitArgs(50_000_000, usdt, router, other), swapArgs]) });
  rejects(envelope({ steps: { approval, swap } }));
});

test('requires safe signed integers and enough fee budget for rental plus contract ceilings', () => {
  rejects(envelope({ feeBudgetSun: 0.5 }));
  rejects(envelope({ feeBudgetSun: 9_999_999 }));
  rejects(envelope({ order: rental, feeBudgetSun: 12_765_156, steps: { payment: payment(), swap: trigger() } }));
  rejects(envelope({ steps: { swap: trigger({ header: { fee_limit: -1 } }) } }));
  rejects(envelope({ steps: { swap: trigger({ callValue: -1 }) } }));
  const fractional = trigger();
  fractional.raw_data.contract[0].parameter.value.call_value = 0.5;
  rejects(envelope({ steps: { swap: fractional } }));
});

test('v2 Send accepts only the exact approved TRC20 transfer and v1 remains Swap only', () => {
  const recipient = other.address.base58;
  const data = encode('transfer(address,uint256)', ['address', 'uint256'], [recipient, 1_250_000]);
  const transfer = trigger({ target: usdt, data });
  const params = { token: usdt, recipient, amountRaw: '1250000' };
  const send = envelope({ steps: { swap: transfer }, kind: 'send_transfer', intent: params });
  rejects(send);
  const v2 = body => require('./validate').validateEnvelope(body, now, { version: 2 });
  const prepared = v2(send);
  assert.equal(prepared.kind, 'send_transfer');
  assert.equal(prepared.steps.swap.raw_data_hex, transfer.raw_data_hex);
  assert.deepEqual(prepared.intent, params);
  for (const bad of [
    { ...send, intent: { ...params, amountRaw: '1250001' } },
    { ...send, intent: { ...params, recipient: owner.address.base58 } },
    { ...send, intent: { ...params, token: router } },
    { ...send, steps: { swap: trigger({ target: usdt, data, callValue: 1 }) } },
    { ...send, steps: { swap: transfer, approval: trigger() } },
    { ...send, steps: { swap: payment() } },
    { ...send, steps: { swap: trigger({ target: usdt, data: approve(permit2, 100) }) } },
  ]) assert.throws(() => v2(bad), { name: 'SwapRelayValidationError' });
});

const bootstrapper = 'TF1HfU8fwr4h8pm3nKnf9id7y3FEpaUvWa';
const slugHash = 'ab'.repeat(32);
const registrationData = '3c465932' + slugHash + '00'.repeat(32);
const contractFixtures = [
  ['direct_buy', { callValueSun: 42 }, env.FOURTEEN_TOKEN_CONTRACT, 'd0febe4c', 42],
  ['ambassador_registration', { slugHash }, env.FOURTEEN_CONTROLLER_CONTRACT, registrationData, 0],
  ['ambassador_withdraw', {}, env.FOURTEEN_CONTROLLER_CONTRACT, 'c7b8981c', 0],
  ['liquidity_execute', {}, bootstrapper, '5d65cc8b', 0],
];

test('v2 accepts the four canonical contract calls and v1 remains Swap only', () => {
  for (const [kind, intent, target, data, callValue] of contractFixtures) {
    const swap = trigger({ target, data, callValue });
    const order = kind === 'direct_buy' ? rental : null;
    const steps = order ? { payment: payment(), swap } : { swap };
    const body = envelope({ kind, intent, order, steps });
    const accepted = validateV2(body);
    assert.equal(accepted.kind, kind);
    assert.deepEqual(accepted.intent, intent);
    assert.notEqual(accepted.intent, intent);
    assert.equal(accepted.steps.swap.raw_data_hex, swap.raw_data_hex);
    assert.ok(utils.transaction.txCheck(accepted.steps.swap));
    assert.equal(Boolean(accepted.steps.payment), Boolean(order));
    rejects(body);
  }
  const swapOnly = validateV2(envelope({ kind: 'swap' }));
  assert.equal(swapOnly.kind, 'swap');
  assert.equal(Object.hasOwn(swapOnly, 'intent'), false);
});

test('contract intent parser accepts only exact canonical shapes', () => {
  const { isRelayContractKind, parseContractIntent } = require('./contract-intent');
  for (const [kind, intent] of contractFixtures) {
    assert.equal(isRelayContractKind(kind), true);
    assert.deepEqual(parseContractIntent(kind, intent), intent);
    for (const bad of [null, undefined, [], { ...intent, slug: 'do-not-send' },
      Object.assign(Object.create({ inherited: true }), intent)]) {
      assert.throws(() => parseContractIntent(kind, bad), { status: 400 });
    }
  }
  assert.deepEqual(parseContractIntent('direct_buy', { callValueSun: Number.MAX_SAFE_INTEGER }),
    { callValueSun: Number.MAX_SAFE_INTEGER });
  for (const callValueSun of [0, -1, 0.5, '42', Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => parseContractIntent('direct_buy', { callValueSun }), { status: 400 });
  }
  const accessor = { get callValueSun() { assert.fail('intent accessor must not be read'); } };
  assert.throws(() => parseContractIntent('direct_buy', accessor), { status: 400 });
  for (const badHash of [slugHash.toUpperCase(), '0x' + slugHash, slugHash + '\n', 'g'.repeat(64), slugHash.slice(1), 42]) {
    assert.throws(() => parseContractIntent('ambassador_registration', { slugHash: badHash }), { status: 400 });
  }
  for (const kind of ['toString', 'swap', 'send_transfer', undefined]) {
    assert.equal(isRelayContractKind(kind), false);
    assert.throws(() => parseContractIntent(kind, {}), { status: 400 });
  }
});

test('contract call builder uses configured targets and a fixed liquidity bootstrapper', t => {
  const { getRelayContractCall } = require('./contract-intent');
  const previous = [env.FOURTEEN_TOKEN_CONTRACT, env.FOURTEEN_CONTROLLER_CONTRACT];
  t.after(() => { [env.FOURTEEN_TOKEN_CONTRACT, env.FOURTEEN_CONTROLLER_CONTRACT] = previous; });
  const token = other.address.base58;
  const controller = usdt;
  env.FOURTEEN_TOKEN_CONTRACT = address(token);
  env.FOURTEEN_CONTROLLER_CONTRACT = controller;
  for (const [kind, intent, , data, callValue] of contractFixtures) {
    const contract = kind === 'direct_buy' ? token : kind === 'liquidity_execute' ? bootstrapper : controller;
    assert.deepEqual(getRelayContractCall(kind, intent), { contract, data, callValue });
    const swap = trigger({ target: contract, data, callValue });
    assert.equal(validateV2(envelope({ kind, intent, steps: { swap } })).kind, kind);
  }
  env.FOURTEEN_TOKEN_CONTRACT = '41' + '00'.repeat(20);
  assert.throws(() => getRelayContractCall('direct_buy', { callValueSun: 42 }));
});

test('v2 rejects signed contract calls with the wrong target, calldata, value, or approval', () => {
  const invalid = input => assert.throws(() => validateV2(input), { name: 'SwapRelayValidationError', status: 400 });
  for (const [kind, intent, target, data, callValue] of contractFixtures) {
    const tx = (overrides = {}) => trigger({ target, data, callValue, ...overrides });
    const job = envelope({ kind, intent, steps: { swap: tx() } });
    invalid({ ...job, intent: { ...intent, slug: 'do-not-send' } });
    invalid({ ...job, pin: 'do-not-send' });
    const noIntent = { ...job };
    delete noIntent.intent;
    invalid(noIntent);
    invalid({ ...job, steps: { swap: tx(), approval: trigger({ target: usdt, data: approve(permit2, 50) }) } });
    invalid({ ...job, steps: { swap: tx(), payment: payment() } });
    invalid({ ...job, steps: { swap: tx({ target: other.address.base58 }) } });
    invalid({ ...job, steps: { swap: tx({ data: approve(permit2, 50) }) } });
    invalid({ ...job, steps: { swap: tx({ data: data + '00' }) } });
    invalid({ ...job, steps: { swap: tx({ callValue: callValue + 1 }) } });
    invalid({ ...job, steps: { swap: tx({ flags: { token_id: 1000001, call_token_value: 1 } }) } });
  }
  const registration = envelope({ kind: 'ambassador_registration', intent: { slugHash },
    steps: { swap: trigger({ target: env.FOURTEEN_CONTROLLER_CONTRACT, data: registrationData }) } });
  invalid({ ...registration, intent: { slugHash: 'cd'.repeat(32) } });
  invalid({ ...registration, steps: { swap: trigger({ target: env.FOURTEEN_CONTROLLER_CONTRACT,
    data: registrationData.slice(0, -2) + '01' }) } });
});
