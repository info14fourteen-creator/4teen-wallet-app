const test = require('node:test');
const assert = require('node:assert/strict');
const { TronWeb, utils } = require('tronweb');
const { swapTokenSpend } = require('./swap-spend');

const ABI = utils.ethersUtils.AbiCoder.defaultAbiCoder();
const hex = address => '0x' + TronWeb.address.toHex(address).slice(2);
const router = 'TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4';
const usdt = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const wtrx = 'TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR';
const fourteen = 'TMLXiCW2ZAkvjmn79ZXa4vdHX5BE3n9x4A';
const owner = TronWeb.address.fromPrivateKey('a'.repeat(64));
const [u, w, f] = [usdt, wtrx, fourteen].map(hex);
const native = '0x' + '00'.repeat(20);
const msgSender = '0x' + '00'.repeat(19) + '01';
const routerRecipient = '0x' + '00'.repeat(19) + '02';
const contractBalance = 1n << 255n;
const execute = '3593564c';
const zeroWord = '0x' + '00'.repeat(32);
const abi = (types, ...values) => ABI.encode(types, values);

const program = (commands, inputs) => abi(['bytes', 'bytes[]'], '0x' + commands, inputs);
const pull = (token, amount) => abi(['address', 'address', 'uint160'], token, routerRecipient, amount);
const permit = abi(['((address,uint160,uint48,uint48),address,uint256)', 'bytes'],
  [[w, 8_000_000n, 2_000_000_000, 0], hex(router), 2_000_000_000], '0x' + '42'.repeat(64) + '1b');
const swap = (path, amount, payer, hints) => abi(
  ['address', 'uint256', 'uint256', typeof path === 'string' ? 'bytes' : 'address[]', ...(hints ? ['uint256[]'] : []), 'bool'],
  routerRecipient, amount, 0n, path, ...(hints ? [hints] : []), payer);

function envelope(commands, inputs, options = {}) {
  const data = execute + abi(['bytes', 'bytes[]', 'uint256'], '0x' + commands, inputs, 2_000_000_000).slice(2);
  return { wallet: owner, steps: { swap: { raw_data: { contract: [{ type: 'TriggerSmartContract', parameter: {
    type_url: 'type.googleapis.com/protocol.TriggerSmartContract',
    value: { owner_address: TronWeb.address.toHex(owner), contract_address: TronWeb.address.toHex(router), data, ...options },
  } }] } } } };
}

function v4Single({ from = f, to = native, hook = native, settle = from, amount = 25_000_000n, payer = true,
  exactFill = true, takeInput = true } = {}) {
  // SUN's SDK uses SETTLE / CL_SWAP_EXACT_IN_SINGLE / TAKE[, TAKE]. The
  // mobile exact-fill 4TEEN↔TRX rewrite replaces both TAKEs with TAKE_ALL.
  const [currency0, currency1] = [from, to].sort();
  const swapInput = abi(['((address,address,address,uint24,bytes32),bool,uint128,uint128,bytes)'],
    [[currency0, currency1, hook, 500, zeroWord], from === currency0, 0n, 0n, native]);
  const settleInput = abi(['address', 'uint256', 'bool'], settle, amount, payer);
  if (exactFill) return program('0b060f', [settleInput, swapInput, abi(['address', 'address', 'uint256'], to, msgSender, 10n)]);
  const take = token => abi(['address', 'address', 'uint256'], token, routerRecipient, 0n);
  return program(takeInput ? '0b060e0e' : '0b060e', [settleInput, swapInput, take(to), ...(takeInput ? [take(from)] : [])]);
}

test('bounds the amount actually pulled, not the accompanying Permit2 allowance or router balance', () => {
  // WTRX -> TRX -> 4TEEN: pull WTRX, unwrap, then settle TRX out of the router balance.
  const unwrap = abi(['address', 'uint256'], routerRecipient, 0n);
  const v4 = v4Single({ from: native, to: f, amount: contractBalance, payer: false, exactFill: false, takeInput: false });
  const input = envelope('0a020c1204', [permit, pull(w, 3_000_000n), unwrap, v4,
    abi(['address', 'address', 'uint160'], f, msgSender, 10n)]);
  assert.deepEqual(swapTokenSpend(input), { [wtrx]: '3000000' });
});

test('sums all independent user pulls per token without number conversion or netting output', () => {
  const packedV3 = u + '0001f4' + f.slice(2) + '000bb8' + w.slice(2);
  const input = envelope('02000802', [pull(u, 9_007_199_254_740_993n), swap(packedV3, 17n, true),
    swap([u, f], 23n, true), pull(f, 42n)]);
  assert.deepEqual(swapTokenSpend({ ...input, kind: 'swap' }), {
    [usdt]: '9007199254741033', [fourteen]: '42',
  });
});

test('reads the user payer after the real SUN flagged path argument and supports V1 input', () => {
  for (const op of ['22', '24', '26']) {
    assert.deepEqual(swapTokenSpend(envelope(op, [swap([u, f], 10n, true, [1n])])), { [usdt]: '10' });
    assert.deepEqual(swapTokenSpend(envelope(op, [swap([u, f], contractBalance, false, [1n])])), {});
  }
  assert.deepEqual(swapTokenSpend(envelope('10', [swap([f, w], 90n, true)])), { [fourteen]: '90' });
});

test('bounds a 4TEEN sell and treats a native TRX buy as known zero token debit', () => {
  assert.deepEqual(swapTokenSpend(envelope('12', [v4Single()])), { [fourteen]: '25000000' });
  assert.deepEqual(swapTokenSpend(envelope('12', [v4Single({ from: native, to: f, payer: false })],
    { call_value: 25_000_000 })), {});
});

test('reads V4 exact-in multihop spend from SETTLE, not the swap OPEN_DELTA', () => {
  const input = abi(['(address,(address,uint24,address,bytes,bytes32)[],uint128,uint128)'],
    [u, [[native, 500, native, native, zeroWord], [f, 3000, native, native, zeroWord]], 0n, 0n]);
  const settle = abi(['address', 'uint256', 'bool'], u, 47n, true);
  const take = token => abi(['address', 'address', 'uint256'], token, routerRecipient, 0n);
  const plan = program('0b070e0e', [settle, input, take(f), take(u)]);
  const sweep = abi(['address', 'address', 'uint160'], f, msgSender, 10n);
  assert.deepEqual(swapTokenSpend(envelope('1204', [plan, sweep])), { [usdt]: '47' });
});

test('returns null instead of a partial debit for unknown, flagged or noncanonical calldata', () => {
  const input = pull(u, 100n);
  const validSwap = swap([u, f], 23n, true);
  const good = envelope('0208', [input, validSwap]);
  const value = good.steps.swap.raw_data.contract[0].parameter.value;
  for (const bad of [
    undefined, {}, { ...good, kind: 'send_transfer' },
    envelope('0208', [input, validSwap], { contract_address: TronWeb.address.toHex(fourteen) }),
    envelope('0208', [input, validSwap], { data: value.data + '00' }),
    envelope('0208', [input, validSwap], { data: 'a9059cbb' + value.data.slice(8) }),
    envelope('020804', [input, validSwap]),
    envelope('0221', [input, program('08', [validSwap])]),
    envelope('0288', [input, validSwap]),
    envelope('0208', [input, validSwap + '00'.repeat(32)]),
    envelope('0208', [input, swap([u, f], contractBalance, true)]),
    envelope('0200', [input, swap(u + '0001f4', 10n, true)]),
    envelope('0222', [input, swap([u, f], 10n, true, [1n, 2n])]),
    envelope('0208', [input, swap([native, f], 10n, true)]),
  ]) assert.equal(swapTokenSpend(bad), null);
});

test('leaves unresolved V4 actions, hooks and dynamic user settlements opaque', () => {
  const [actions, args] = ABI.decode(['bytes', 'bytes[]'], v4Single({ exactFill: false }));
  assert.equal(actions, '0x0b060e0e');
  for (const input of [
    v4Single({ hook: w }), v4Single({ settle: u }), v4Single({ amount: 0n }),
    v4Single({ amount: contractBalance }),
    program('0b060e126e', [...args, zeroWord]),
    program('0b060e0c', [...args.slice(0, 3), abi(['address', 'uint256'], u, 100n)]),
  ]) assert.equal(swapTokenSpend(envelope('0212', [pull(u, 1n), input])), null);
});
