import test from 'node:test';
import assert from 'node:assert/strict';
import { utils } from 'tronweb';
import * as routes from './universal-route.ts';
import { buildUniversalCall, chooseNetRoute, selectFundedSwapRoute, resourceDeficits, swapRentalDeficits, measureSwapBandwidth, validateRoute, encodeUniversalTrade, simulationSucceeded, preparePermit } from './universal-route.ts';

const trx = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';
const usdt = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const quote = {
  tokens: [trx, usdt], symbols: ['TRX', 'USDT'], poolVersions: ['v4'], poolFees: ['500', '0'],
  poolKeys: [{ token0: trx, token1: usdt, hooks: trx, fee: 500, parameters: '0x' + '0'.repeat(58) + '0a0000' }],
  amountInRaw: '10000000', amountOutRaw: '2500000', outUsd: '2.5', containsUnverifiedHook: false,
};

test('the SUN V4 pool must accept the entire amount before any token approval or rental', async () => {
  const fourteen = 'TMLXiCW2ZAkvjmn79ZXa4vdHX5BE3n9x4A';
  const quoted = (from, to, amount, expected) => validateRoute({
    ...quote, tokens: [from, to], symbols: ['4TEEN', 'TRX'],
    poolKeys: [{ ...quote.poolKeys[0], token1: fourteen }],
    amountInRaw: amount, amountOutRaw: expected,
  }, from, to, amount);
  const fmt = n => n.toString(16).padStart(64, '0');
  const calls = [];
  const client = { fullNode: { request: async (path, body, verb) => {
    assert.equal(path, 'wallet/triggerconstantcontract');
    assert.equal(verb, 'post');
    assert.equal(body.contract_address, 'TSupQTJWWoVpUqA7KGVYb8dB97n3civwiJ');
    assert.equal(body.function_selector, 'quoteExactInputSingle(((address,address,address,uint24,bytes32),bool,uint128,bytes))');
    const [args] = utils.abi.decodeParams([], ['((address,address,address,uint24,bytes32),bool,uint128,bytes)'], '0x' + body.parameter);
    assert.equal(args[0][0], '0x' + '0'.repeat(40));
    assert.equal(args[0][2], '0x' + '0'.repeat(40));
    calls.push([args[1], String(args[2])]);
    if (args[2] === 10000000n) return { result: { result: false } };
    return { result: { result: true }, constant_result: [fmt(args[1] ? 9887363n : 100079n) + fmt(1n)] };
  } } };
  assert.equal(await routes.verifyFourteenRouteLiquidity?.(client, trx, quoted(fourteen, trx, '1000000', '100079')), true);
  assert.equal(await routes.verifyFourteenRouteLiquidity?.(client, trx, quoted(fourteen, trx, '10000000', '496769')), false);
  assert.equal(await routes.verifyFourteenRouteLiquidity?.(client, trx, quoted(trx, fourteen, '1000000', '9887363')), true);
  assert.deepEqual(calls, [[false, '1000000'], [false, '10000000'], [true, '1000000']]);
});

test('both 4TEEN directions revert a partial fill at vault settlement instead of retaining dust', () => {
  const fourteen = 'TMLXiCW2ZAkvjmn79ZXa4vdHX5BE3n9x4A';
  const router = 'TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4';
  const zero = '41' + '0'.repeat(40);
  const sender = '41' + '0'.repeat(39) + '1';
  for (const [from, to] of [[trx, fourteen], [fourteen, trx]]) {
    const route = validateRoute({ ...quote, tokens: [from, to],
      poolKeys: [{ ...quote.poolKeys[0], token1: fourteen }] }, from, to, '10000000');
    const { message } = preparePermit(fourteen, '10000000', router, 0n, 1900000000);
    const permit = from === trx ? undefined : { ...message, signature: '0x' + '11'.repeat(64) + '1b' };
    const call = buildUniversalCall(route, 50n, 1900000000, permit);
    assert.equal(call.parameters[0].value, permit ? '0x0a12' : '0x12');
    const inputs = call.parameters[1].value;
    const [actions, args] = utils.abi.decodeParams([], ['bytes','bytes[]'], inputs[permit ? 1 : 0]);
    assert.equal(actions, '0x0b060f');
    const [asset, paid, payerIsUser] = utils.abi.decodeParams([], ['address','uint256','bool'], args[0]);
    assert.equal(paid, 10000000n);
    assert.equal(payerIsUser, from !== trx);
    assert.equal(asset, from === trx ? zero : '417cb1bc8f9cd68c4035b224fb1d58b8acfa31696e');
    const [outputAsset, recipient, min] = utils.abi.decodeParams([], ['address','address','uint256'], args[2]);
    assert.equal(outputAsset, from === trx ? '417cb1bc8f9cd68c4035b224fb1d58b8acfa31696e' : zero);
    assert.equal(recipient, sender);
    assert.equal(min, 2487500n);
    assert.equal(args.length, 3, 'No action may settle leftover input on a partial fill');
  }
});

test('official encoder produces a V4 command with a positive minimum', () => {
  const result = encodeUniversalTrade(validateRoute(quote, trx, usdt, '10000000'), 50n);
  assert.match(result.commands, /^0x12/i);
  assert.equal(result.minimumOut, 2487500n);
  assert.equal(result.commands.slice(2).length / 2, result.inputs.length);
});

test('reject wrong pair, unverified hooks, missing V4 pool key, or mismatched input', () => {
  for (const bad of [
    { ...quote, tokens: [usdt, trx] },
    { ...quote, containsUnverifiedHook: true },
    { ...quote, poolKeys: [null] },
    { ...quote, amountInRaw: '1' },
    { ...quote, poolKeys: [{ ...quote.poolKeys[0], token1: trx }] },
  ]) assert.throws(() => validateRoute(bad, trx, usdt, '10000000'));
});

test('accepts WTRX wrapping only between native TRX and the canonical WTRX', () => {
  const wtrx = 'TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR';
  const wrap = { ...quote, tokens: [trx, wtrx], symbols: ['TRX', 'WTRX'],
    poolVersions: ['wtrx'], poolFees: ['0', '0'], poolKeys: [null] };
  assert.doesNotThrow(() => validateRoute(wrap, trx, wtrx, '10000000'));
  assert.doesNotThrow(() => validateRoute({ ...wrap, tokens: [wtrx, trx] }, wtrx, trx, '10000000'));
  assert.throws(() => validateRoute({ ...wrap, tokens: [trx, usdt] }, trx, usdt, '10000000'), /wrap/i);
});

test('rental accounts for payment and for approval consuming staked Bandwidth first', () => {
  assert.deepEqual(resourceDeficits([
    { estimatedEnergy: 20000, estimatedBandwidth: 400 }, { estimatedEnergy: 95000, estimatedBandwidth: 650 },
  ], { energy: 25000, free: 600, staked: 0 }, 275),
  { energy: 90000, bandwidth: 1050, burnBandwidth: 650, paymentBurnBytes: 0 });
});

test('approve and swap fit after leasing Bandwidth once, without renting Energy twice', () => {
  const stages = [
    { estimatedEnergy: 99764, estimatedBandwidth: 345 },
    { estimatedEnergy: 147000, estimatedBandwidth: 1371 },
  ];
  const available = { energy: 246778, free: 600, staked: 0 };
  const required = swapRentalDeficits(stages, available, 350);
  assert.deepEqual(required, { bandwidth: 1716, burnBandwidth: 1371, energy: 0, paymentBurnBytes: 0 });
  assert.equal(resourceDeficits([stages[1]], {
    energy: available.energy - stages[0].estimatedEnergy,
    free: 250, staked: required.bandwidth - stages[0].estimatedBandwidth,
  }).burnBandwidth, 0);
  assert.equal(resourceDeficits([stages[1]], { energy: 147014, staked: 1366, free: 250 }).burnBandwidth, 1371);
});

test('report the cheapest required TRX if all valid Swap quotes exceed the balance', () => {
  const direct = { id: 'V1', minOutUsd: 20.1, feeSun: 12_230_000 };
  const routes = [direct, { id: 'V4', minOutUsd: 20.2, feeSun: 24_180_000 }];
  assert.deepEqual(selectFundedSwapRoute(routes, 0.25, 9_641_259, 0), {
    best: null, requiredSun: 12_230_000,
  });
  assert.equal(selectFundedSwapRoute(routes, 0.25, 12_230_000, 0).best, direct);
  assert.deepEqual(selectFundedSwapRoute([direct], 0.25, 12_230_000, 1), {
    best: null, requiredSun: 12_230_001,
  });
  assert.deepEqual(selectFundedSwapRoute([{ minOutUsd: NaN, feeSun: 0 }], 0.25, 12_230_000, 0), {
    best: null, requiredSun: null,
  });
});

test('without a 4TEEN USD price, rank funded routes by minimum token output then fee', () => {
  const high = { id: 'more output', minOutUsd: 0, minOutRaw: 9_000_002n, feeSun: 4_000_000 };
  const same = { ...high, id: 'same output, lower fee', feeSun: 3_000_000 };
  const cheap = { ...high, id: 'less output', minOutRaw: 9_000_001n, feeSun: 2_000_000 };
  assert.equal(selectFundedSwapRoute([high, same, cheap], 0, 5_000_000, 1_000_000, 'token-output').best, same);
  assert.equal(selectFundedSwapRoute([high, same, cheap], 0, 3_000_000, 1_000_000, 'token-output').best, cheap);
  assert.deepEqual(selectFundedSwapRoute([high, same, cheap, { ...cheap, feeSun: 0, minOutRaw: 0n }],
    0, 2_000_000, 1_000_000, 'token-output'), { best: null, requiredSun: 3_000_000 });
});

test('Bandwidth reserve alone does not create a paid rental', () => {
  const stages = [{ estimatedEnergy: 99764, estimatedBandwidth: 345 }];
  assert.deepEqual(swapRentalDeficits(stages, { energy: 99764, staked: 345, free: 0 }, 350),
    { bandwidth: 0, burnBandwidth: 0, energy: 0, paymentBurnBytes: 0 });
});

test('measure signed size from the real unsigned envelope, and reject an invalid build', async () => {
  const call = { contractAddress: usdt, functionSelector: 'approve(address,uint256)', callValue: 0,
    parameters: [{ type: 'address', value: trx }, { type: 'uint256', value: '22000000' }] };
  const calls = [];
  const tron = { transactionBuilder: { triggerSmartContract: async (...params) => {
    calls.push(params);
    return { result: { result: true }, transaction: { raw_data_hex: '11'.repeat(211) } };
  } } };
  assert.equal(await measureSwapBandwidth(tron, trx, call, 180_000_000), 345);
  assert.deepEqual(calls, [[usdt, call.functionSelector, { callValue: 0, feeLimit: 180_000_000 },
    call.parameters, trx]]);
  await assert.rejects(measureSwapBandwidth({ transactionBuilder: {
    triggerSmartContract: async () => ({ result: { result: false } }),
  } }, trx, call, 180_000_000), /Unable to verify/);
});

test('TRON transport success does not mask a reverted transaction', () => {
  assert.equal(simulationSucceeded({result: {result: true}, transaction: {ret: [{ret: 'FAILED'}]}}), false);
  assert.equal(simulationSucceeded({result: {result: true}, transaction: {ret: [{}]}}), true);
});

test('token input carries an exact amount Permit2 authorization and no TRX call value', () => {
  const router = 'TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4';
  const tokenInput = validateRoute({ ...quote, tokens: [usdt, trx], symbols: ['USDT', 'TRX'] },
    usdt, trx, '10000000');
  const { domain, message } = preparePermit(usdt, '10000000', router, 7n, 1900000000);
  assert.equal(domain.chainId, 728126428);
  assert.deepEqual(message.details, {
    token: '0xa614f803b6fd780986a42c78ec9c7f77e6ded13c',
    amount: '10000000', nonce: '7', expiration: '1900000000',
  });
  assert.equal(message.sigDeadline, '1900000000');
  const call = buildUniversalCall(tokenInput, 50n, 1900000000, {
    ...message, signature: '0x' + '11'.repeat(64) + '1b',
  });
  assert.equal(call.callValue, 0);
  assert.equal(call.functionSelector, 'execute(bytes,bytes[],uint256)');
  assert.match(call.parameters[0].value, /^0x0a12/);
});

test('choose lower gross output when rental and payment more than offset it', () => {
  const routes = [
    { id: 'gross winner', minOutUsd: 10, feeSun: 4_000_000 },
    { id: 'net winner', minOutUsd: 9.95, feeSun: 2_000_000 },
    { id: 'unpriced', minOutUsd: 11, feeSun: NaN },
  ];
  assert.equal(chooseNetRoute(routes, 0.25)?.id, 'net winner');
});
