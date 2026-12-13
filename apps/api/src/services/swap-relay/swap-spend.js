const { TronWeb, utils } = require('tronweb');

const ABI = utils.ethersUtils.AbiCoder.defaultAbiCoder();
const ROUTER = TronWeb.address.toHex('TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4').toLowerCase();
const EXECUTE = '3593564c'; // execute(bytes,bytes[],uint256)
const NATIVE = '0x' + '00'.repeat(20);
const MSG_SENDER = '0x' + '00'.repeat(19) + '01';
const CONTRACT_BALANCE = 1n << 255n;
const MAX_OPS = 24;
const MAX_CALLDATA_HEX = 2 * 4096;
const PROGRAM = ['bytes', 'bytes[]'];
const TAKE = ['address', 'address', 'uint256'];
const PATH = ['address[]', 'bool'];
const FLAGGED_PATH = ['address[]', 'uint256[]', 'bool'];
// SUN SDK 1.2.0 exact-input layouts. Do not apply these to exact-output opcodes.
const EXACT_IN = new Map([
  ['00', ['bytes', 'bool']], // V3: packed address + (uint24 fee, address) per hop
  ['08', PATH], // V2
  ['10', PATH], // V1
  ['22', FLAGGED_PATH], // Stable
  ['24', FLAGGED_PATH], // PSM
  ['26', FLAGGED_PATH], // HTX Sun
]);
const ROUTER_BALANCE_ONLY = new Map([
  ['04', ['address', 'address', 'uint160']], // SWEEP
  ['0b', ['address', 'uint256']], // WRAP_ETH (TRX)
  ['0c', ['address', 'uint256']], // UNWRAP_WETH (WTRX)
]);

function requireKnown(condition) {
  if (!condition) throw new Error('Opaque SUN router spend');
}

function args(types, input) {
  const values = ABI.decode(types, input);
  requireKnown(ABI.encode(types, values).toLowerCase() === input.toLowerCase());
  return values;
}

function exactInSpend(op, input, add) {
  const types = EXACT_IN.get(op);
  const values = args(['address', 'uint256', 'uint256', ...types], input);
  const [, amount, , path, flags] = values;
  let token;
  if (op === '00') {
    const hexLength = path.length - 2;
    requireKnown(hexLength >= 86 && (hexLength - 40) % 46 === 0);
    token = path.slice(0, 42);
  } else {
    requireKnown(path.length >= 2 && (op !== '10' || path.length === 2) &&
      (types !== FLAGGED_PATH || flags.length === path.length - 1));
    token = path[0];
  }
  if (values.at(-1)) add(token, amount);
}

function v4Spend(input, add) {
  const [actions, inputs] = args(PROGRAM, input);
  // TradePlanner: SETTLE, CL exact-in (single or multi), TAKE output,
  // optionally TAKE input. The mobile 4TEEN/TRX exact-fill rewrite instead
  // uses SETTLE, CL exact-in single, TAKE_ALL output. Leave other programs opaque.
  requireKnown(/^0x0b(?:(?:06|07)0e(?:0e)?|060f)$/.test(actions) && inputs.length * 2 === actions.length - 2);
  const [currency, amount, payerIsUser] = args(['address', 'uint256', 'bool'], inputs[0]);
  let out;
  if (actions.slice(4, 6) === '06') {
    const [[pool, zeroForOne, amountIn]] = args(['((address,address,address,uint24,bytes32),bool,uint128,uint128,bytes)'], inputs[1]);
    const [currency0, currency1, hooks] = pool;
    requireKnown(hooks === NATIVE && amountIn === 0n && currency === (zeroForOne ? currency0 : currency1));
    out = zeroForOne ? currency1 : currency0;
  } else {
    const [[currencyIn, path, amountIn]] = args(['(address,(address,uint24,address,bytes,bytes32)[],uint128,uint128)'], inputs[1]);
    requireKnown(amountIn === 0n && currency === currencyIn && path.length >= 2 && path.every(hop => hop[2] === NATIVE));
    out = path.at(-1)[0];
  }
  const takeAll = actions.endsWith('0f');
  // The exact-fill mobile rewrite encodes three words for TAKE_ALL, unlike
  // the SDK's two-word ABI. Both are credit withdrawals, not wallet pulls.
  const mobileTakeAll = takeAll && inputs[2].length === 2 + 3 * 64;
  const [taken, recipient] = args(takeAll && !mobileTakeAll ? ['address', 'uint256'] : TAKE, inputs[2]);
  requireKnown(!mobileTakeAll || recipient === MSG_SENDER);
  requireKnown(taken === out && out !== currency);
  if (inputs.length === 4) requireKnown(args(TAKE, inputs[3])[0] === currency);
  if (payerIsUser) add(currency, amount);
}

/**
 * Gross TRC20 pulls from the wallet in a validated SUN swap envelope. Signatures,
 * native TRX, and the separate Approve transaction are handled by the caller.
 * {} means a known route with no wallet token debit; null is not a bound.
 */
function swapTokenSpend(envelope) {
  try {
    const contracts = envelope?.steps?.swap?.raw_data?.contract;
    requireKnown((envelope?.kind === undefined || envelope.kind === 'swap') &&
      Array.isArray(contracts) && contracts.length === 1 && contracts[0]?.type === 'TriggerSmartContract');
    const { contract_address, data } = contracts[0].parameter.value;
    requireKnown(typeof contract_address === 'string' && TronWeb.address.toHex(contract_address).toLowerCase() === ROUTER &&
      typeof data === 'string' && data.length <= MAX_CALLDATA_HEX && /^3593564c(?:[0-9a-f]{2}){96,}$/i.test(data));
    const [commands, inputs] = args([...PROGRAM, 'uint256'], '0x' + data.slice(EXECUTE.length));
    const ops = commands.slice(2).match(/../g);
    requireKnown(ops && ops.length <= MAX_OPS && ops.length === inputs.length);

    const debits = new Map();
    const add = (token, amount) => {
      // V4 OPEN_DELTA (zero) and CONTRACT_BALANCE cannot define a fixed user pull.
      requireKnown(token !== NATIVE && amount > 0n && amount !== CONTRACT_BALANCE);
      const address = TronWeb.address.fromHex('41' + token.slice(2));
      debits.set(address, (debits.get(address) ?? 0n) + amount);
    };
    for (const [i, op] of ops.entries()) {
      const input = inputs[i];
      if (op === '02') {
        const [token, , amount] = args(['address', 'address', 'uint160'], input); // PERMIT2_TRANSFER_FROM
        add(token, amount);
      } else if (op === '0a') {
        requireKnown(i === 0);
        // PERMIT2_PERMIT changes allowance, not what this call actually debits.
        args(['((address,uint160,uint48,uint48),address,uint256)', 'bytes'], input);
      } else if (EXACT_IN.has(op)) exactInSpend(op, input, add);
      else if (op === '12') v4Spend(input, add);
      else if (ROUTER_BALANCE_ONLY.has(op)) args(ROUTER_BALANCE_ONLY.get(op), input);
      else return null; // Also rejects flagged commands, subplans, and batches.
    }
    return Object.fromEntries([...debits].map(([token, amount]) => [token, amount.toString()]));
  } catch {
    return null;
  }
}

module.exports = { swapTokenSpend };
