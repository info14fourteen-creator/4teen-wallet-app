import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUniversalCall, chooseNetRoute, resourceDeficits, validateRoute, encodeUniversalTrade, simulationSucceeded, preparePermit } from './universal-route.ts';

const trx = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';
const usdt = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const quote = {
  tokens: [trx, usdt], symbols: ['TRX', 'USDT'], poolVersions: ['v4'], poolFees: ['500', '0'],
  poolKeys: [{ token0: trx, token1: usdt, hooks: trx, fee: 500, parameters: '0x' + '0'.repeat(58) + '0a0000' }],
  amountInRaw: '10000000', amountOutRaw: '2500000', outUsd: '2.5', containsUnverifiedHook: false,
};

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

test('rental accounts for payment and for approval consuming staked Bandwidth first', () => {
  assert.deepEqual(resourceDeficits([
    { estimatedEnergy: 20000, estimatedBandwidth: 400 }, { estimatedEnergy: 95000, estimatedBandwidth: 650 },
  ], { energy: 25000, free: 600, staked: 0 }, 275),
  { energy: 90000, bandwidth: 1050, burnBandwidth: 650, paymentBurnBytes: 0 });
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
