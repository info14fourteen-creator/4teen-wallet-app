const { createHash } = require('node:crypto');
const { MAX_EXTRA_BANDWIDTH_SUN, energyFallbackCap } = require('./rental-fallback');
const { TronWeb, utils } = require('tronweb');
const { parseContractIntent, isRelayContractKind, getRelayContractCall } = require('./contract-intent');

// Same deployed contracts and command subset used by the mobile SUN planner.
const ROUTER = TronWeb.address.toHex('TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4').toLowerCase();
const PERMIT2 = TronWeb.address.toHex('TTJxU3P8rHycAyFY4kVtGNfmnMH4ezcuM9').toLowerCase();
const EXECUTE = TronWeb.sha3('execute(bytes,bytes[],uint256)').slice(2, 10);
const APPROVE = TronWeb.sha3('approve(address,uint256)').slice(2, 10);
const TRANSFER = TronWeb.sha3('transfer(address,uint256)').slice(2, 10);
const SWAP_COMMANDS = new Set([0x00, 0x08, 0x10, 0x12, 0x22, 0x24, 0x26]);
const PLANNER_COMMANDS = new Set([...SWAP_COMMANDS, 0x02, 0x04, 0x07, 0x0a, 0x0b, 0x0c]);
const MAX_TTL_MS = 8 * 60_000;
const MAX_CLOCK_SKEW_MS = 15_000;
const MAX_RAW_HEX = 2 * 4096;
const MAX_APPROVAL = BigInt(Number.MAX_SAFE_INTEGER);
const ABI = new utils.ethersUtils.AbiCoder();
const PERMIT_DOMAIN = { name: 'Permit2', chainId: 728126428, verifyingContract: '0x' + PERMIT2.slice(2) };
const PERMIT_TYPES = {
  PermitDetails: [{ name: 'token', type: 'address' }, { name: 'amount', type: 'uint160' },
    { name: 'expiration', type: 'uint48' }, { name: 'nonce', type: 'uint48' }],
  PermitSingle: [{ name: 'details', type: 'PermitDetails' }, { name: 'spender', type: 'address' },
    { name: 'sigDeadline', type: 'uint256' }],
};

class SwapRelayValidationError extends Error {
  constructor(reason) {
    super('Invalid swap relay envelope: ' + reason);
    this.name = 'SwapRelayValidationError';
    this.status = 400;
  }
}

function check(ok, reason) {
  if (!ok) throw new SwapRelayValidationError(reason);
}

function object(value, required, optional = []) {
  check(value && [null, Object.prototype].includes(Object.getPrototypeOf(value)) &&
    required.every(key => Object.hasOwn(value, key)) &&
    Reflect.ownKeys(value).every(key => (required.includes(key) || optional.includes(key)) &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value')), 'unexpected or missing fields');
  return value;
}

function identifier(value) {
  check(typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value), 'invalid identifier');
  return value;
}

function uint(value, min, reason) {
  check(Number.isSafeInteger(value) && value >= min, reason);
  return value === 0 ? 0 : value;
}

function inputUint(value, min, reason) {
  if (typeof value === 'string' && /^(0|[1-9]\d{0,15})$/.test(value)) value = Number(value);
  return uint(value, min, reason);
}

function time(value) {
  if (typeof value === 'string') {
    check(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value), 'invalid timestamp');
    const date = new Date(value);
    check(Number.isFinite(date.getTime()) &&
      date.toISOString() === (value.includes('.') ? value : value.replace('Z', '.000Z')), 'invalid timestamp');
    return date.getTime();
  }
  return uint(value, 1, 'invalid timestamp');
}

function hex(value, min, max = min) {
  check(typeof value === 'string' && value.length >= min && value.length <= max &&
    value.length % 2 === 0 && /^[\da-f]+$/i.test(value), 'invalid hex field');
  return value.toLowerCase();
}

function address(value) {
  check(typeof value === 'string' && (value.length === 34 || value.length === 42) &&
    TronWeb.isAddress(value), 'invalid address');
  const result = hex(TronWeb.address.toHex(value), 42);
  check(result.startsWith('41') && result !== '41' + '00'.repeat(20), 'invalid address');
  return result;
}

function abiArgs(types, data) {
  const input = '0x' + data;
  const decoded = ABI.decode(types, input);
  check(ABI.encode(types, decoded).toLowerCase() === input, 'noncanonical calldata');
  return decoded;
}

function canonicalStep(input, type, owner, now, expiresAt) {
  const tx = object(input, ['txID', 'raw_data_hex', 'signature', 'raw_data'], ['visible']);
  check(tx.visible === undefined || typeof tx.visible === 'boolean', 'invalid visibility');
  const rawHex = hex(tx.raw_data_hex, 2, MAX_RAW_HEX);
  const txID = hex(tx.txID, 64);
  check(createHash('sha256').update(Buffer.from(rawHex, 'hex')).digest('hex') === txID, 'transaction ID mismatch');
  check(Array.isArray(tx.signature) && tx.signature.length === 1, 'one owner signature is required');
  const signature = hex(tx.signature[0], 130);
  check(['00', '01', '1b', '1c'].includes(signature.slice(-2)), 'invalid owner signature recovery ID');
  const raw = object(tx.raw_data, ['ref_block_bytes', 'ref_block_hash', 'expiration', 'timestamp', 'contract'], ['fee_limit']);
  const expiration = uint(raw.expiration, 1, 'invalid chain expiration');
  const timestamp = uint(raw.timestamp, 1, 'invalid chain timestamp');
  check(expiration > now && expiration <= expiresAt && expiration > timestamp &&
    expiration - timestamp <= MAX_TTL_MS && timestamp <= now + MAX_CLOCK_SKEW_MS, 'chain expiration outside authorization');
  const payment = type === 'TransferContract';
  const feeLimit = uint(raw.fee_limit === undefined && payment ? 0 : raw.fee_limit, payment ? 0 : 1, 'invalid fee limit');
  check(!payment || feeLimit === 0, 'unexpected payment fee limit');
  check(Array.isArray(raw.contract) && raw.contract.length === 1, 'exactly one contract is required');
  const contract = object(raw.contract[0], ['type', 'parameter'], ['Permission_id']);
  check(contract.type === type && (contract.Permission_id === undefined || contract.Permission_id === 0), 'unexpected contract or permission');
  const parameter = object(contract.parameter, ['value', 'type_url']);
  const type_url = 'type.googleapis.com/protocol.' + type;
  check(parameter.type_url === type_url, 'unexpected contract type URL');
  const source = payment
    ? object(parameter.value, ['owner_address', 'to_address', 'amount'])
    : object(parameter.value, ['owner_address', 'contract_address', 'data'], ['call_value', 'call_token_value', 'token_id']);
  const owner_address = address(source.owner_address);
  check(owner_address === owner, 'transaction owner mismatch');
  check(payment || ((source.token_id === undefined || source.token_id === 0) &&
    (source.call_token_value === undefined || source.call_token_value === 0)), 'unexpected TRC10 call value');
  const value = payment
    ? { owner_address, to_address: address(source.to_address), amount: uint(source.amount, 1, 'invalid payment amount') }
    : { owner_address, contract_address: address(source.contract_address), data: hex(source.data, 8, MAX_RAW_HEX),
      call_value: uint(source.call_value === undefined ? 0 : source.call_value, 0, 'invalid call value') };

  const clean = {
    txID, raw_data_hex: rawHex, signature: [signature], visible: false,
    raw_data: {
      ref_block_bytes: hex(raw.ref_block_bytes, 4), ref_block_hash: hex(raw.ref_block_hash, 16),
      expiration, timestamp, ...(!payment && { fee_limit: feeLimit }),
      contract: [{ type, parameter: { value, type_url } }],
    },
  };
  // The two representations must describe identical signed bytes. Re-encoding
  // whitelisted JSON also rejects unknown/duplicate fields lost by protobuf
  // decoding, extra contracts, memo, and noncanonical wire encodings.
  check(utils.transaction.txCheck(clean), 'signed protobuf does not match canonical transaction');
  check(utils.crypto.ecRecover(txID, signature).toLowerCase() === owner, 'owner signature mismatch');
  const decoded = utils.deserializeTx.deserializeTransaction(type, rawHex).contract[0].parameter.value;
  clean.raw_data.contract[0].parameter.value = payment
    ? { owner_address: decoded.owner_address.toLowerCase(), to_address: decoded.to_address.toLowerCase(), amount: decoded.amount }
    : { owner_address: decoded.owner_address.toLowerCase(), contract_address: decoded.contract_address.toLowerCase(),
      data: decoded.data.toLowerCase(), call_value: decoded.call_value };
  return clean;
}

function validateSwap(swap, owner) {
  const { contract_address, data, call_value } = swap.raw_data.contract[0].parameter.value;
  check(contract_address === ROUTER && data.startsWith(EXECUTE), 'expected SUN router execute');
  const [commands, inputs, deadline] = abiArgs(['bytes', 'bytes[]', 'uint256'], data.slice(8));
  const ops = [...Buffer.from(commands.slice(2), 'hex')];
  check(ops.length === inputs.length && ops.every(op => PLANNER_COMMANDS.has(op)) &&
    ops.some(op => SWAP_COMMANDS.has(op)) && inputs.every(input => input.length > 2), 'invalid swap command sequence');
  const chainExpiry = BigInt(swap.raw_data.expiration);
  check(chainExpiry <= deadline * 1000n, 'chain expiration exceeds router deadline');
  const permitIndex = ops.indexOf(0x0a);
  if (permitIndex === -1) return null;
  check(permitIndex === 0 && !ops.slice(1).includes(0x0a) && !call_value, 'unexpected Permit2 command');
  const [[details, spender, sigDeadline], signature] = abiArgs(
    ['tuple(tuple(address,uint160,uint48,uint48),address,uint256)', 'bytes'], inputs[permitIndex].slice(2)
  );
  const [token, amount, expiration, nonce] = details;
  check(spender.toLowerCase() === '0x' + ROUTER.slice(2) && amount > 0n && amount <= MAX_APPROVAL &&
    chainExpiry <= expiration * 1000n && chainExpiry <= sigDeadline * 1000n &&
    expiration <= deadline && sigDeadline <= deadline && signature.length === 132, 'invalid swap Permit2 bounds');
  const asset = address('41' + token.slice(2));
  check(asset !== PERMIT2 && asset !== ROUTER, 'invalid Permit2 token');
  const signer = utils.typedData.verifyTypedData(PERMIT_DOMAIN, PERMIT_TYPES,
    { details: { token, amount, expiration, nonce }, spender, sigDeadline }, signature);
  check(signer.toLowerCase() === '0x' + owner.slice(2), 'Permit2 signer mismatch');
  return { token: asset, amount };
}

function validateApproval(approval, permit) {
  const { contract_address, data, call_value } = approval.raw_data.contract[0].parameter.value;
  check(permit && contract_address === permit.token && !call_value && data.startsWith(APPROVE), 'approval is not bound to swap input');
  const [spender, amount] = abiArgs(['address', 'uint256'], data.slice(8));
  check(spender.toLowerCase() === '0x' + PERMIT2.slice(2) && amount === permit.amount, 'approval must match the exact Permit2 allowance');
}

function normalizeTransferIntent(input) {
  const { token, recipient, amountRaw } = object(input, ['token', 'recipient', 'amountRaw']);
  const asset = address(token);
  check(asset !== ROUTER && asset !== PERMIT2, 'invalid transfer token');
  check(typeof amountRaw === 'string' && /^[1-9]\d{0,77}$/.test(amountRaw) &&
    BigInt(amountRaw) < 2n ** 256n, 'invalid transfer amount');
  return { token: TronWeb.address.fromHex(asset), recipient: TronWeb.address.fromHex(address(recipient)), amountRaw };
}

function validateTransfer(tx, intent) {
  const { contract_address, data, call_value } = tx.raw_data.contract[0].parameter.value;
  check(contract_address === address(intent.token) && !call_value && data.startsWith(TRANSFER), 'expected token transfer');
  const [recipient, amount] = abiArgs(['address', 'uint256'], data.slice(8));
  check(recipient.toLowerCase() === '0x' + address(intent.recipient).slice(2) &&
    amount === BigInt(intent.amountRaw), 'different transfer recipient or amount');
}

function validateEnvelope(input, now = Date.now(), { version = 1 } = {}) {
  try {
    uint(now, 1, 'invalid validation time');
    const body = object(input, ['id', 'wallet', 'expiresAt', 'order', 'feeBudgetSun', 'steps',
      ...(version === 2 ? ['kind'] : [])], ['createdAt', 'burnBudgetSun', 'paymentBurnSun',
      ...(version === 2 ? ['intent', 'rentalFallbackSun'] : [])]);
    const send = version === 2 && body.kind === 'send_transfer';
    const contract = version === 2 && isRelayContractKind(body.kind);
    check(version === 1 || send || contract || body.kind === 'swap', 'invalid operation kind');
    check(Object.hasOwn(body, 'intent') === (send || contract), 'unexpected or missing intent');
    const intent = send ? normalizeTransferIntent(body.intent) : contract ? parseContractIntent(body.kind, body.intent) : undefined;
    const id = identifier(body.id);
    const owner = address(body.wallet);
    const expiresAt = time(body.expiresAt);
    check(expiresAt > now && expiresAt - now <= MAX_TTL_MS, 'authorization expired or unbounded');
    const feeBudgetSun = inputUint(body.feeBudgetSun, 1, 'invalid fee budget');
    const burnBudgetSun = inputUint(body.burnBudgetSun ?? 0, 0, 'invalid burn budget');
    const paymentBurnSun = inputUint(body.paymentBurnSun ?? 0, 0, 'invalid payment burn budget');
    check(burnBudgetSun <= feeBudgetSun && paymentBurnSun <= feeBudgetSun, 'burn budget exceeds fee ceiling');
    const given = object(body.steps, ['swap'], send || contract ? ['payment'] : ['payment', 'approval']);
    let order = null;
    const steps = {};
    let cost = 0n;
    check((body.order !== null) === Object.hasOwn(given, 'payment'), 'rental order and payment must be paired');
    if (body.order !== null) {
      const quote = object(body.order, ['id', 'paymentAddress', 'amountSun', 'expiresAt', 'energy', 'bandwidth']);
      const payee = address(quote.paymentAddress);
      order = { id: identifier(quote.id), paymentAddress: TronWeb.address.fromHex(payee),
        amountSun: inputUint(quote.amountSun, 1, 'invalid order amount'), expiresAt: time(quote.expiresAt),
        energy: uint(quote.energy, 0, 'invalid order energy'), bandwidth: uint(quote.bandwidth, 0, 'invalid order bandwidth') };
      check(payee !== owner && (order.energy > 0 || order.bandwidth > 0), 'invalid rental order');
      steps.payment = canonicalStep(given.payment, 'TransferContract', owner, now, Math.min(expiresAt, order.expiresAt));
      const { amount, to_address } = steps.payment.raw_data.contract[0].parameter.value;
      check(amount === order.amountSun && to_address === payee, 'payment does not match rental order');
      cost += BigInt(amount);
    }
    const rentalFallbackSun = Object.hasOwn(body, 'rentalFallbackSun')
      ? uint(body.rentalFallbackSun, 1, 'invalid rental fallback') : undefined;
    if (rentalFallbackSun !== undefined) {
      check(order && rentalFallbackSun <= energyFallbackCap(order.amountSun) +
        (order.bandwidth > 0 ? MAX_EXTRA_BANDWIDTH_SUN : 0) &&
        BigInt(order.amountSun) + BigInt(paymentBurnSun) + BigInt(burnBudgetSun) + BigInt(rentalFallbackSun)
          <= BigInt(feeBudgetSun), 'rental fallback exceeds fee ceiling');
    }
    const swap = canonicalStep(given.swap, 'TriggerSmartContract', owner, now, expiresAt);
    let permit = null;
    if (send) validateTransfer(swap, intent);
    else if (contract) {
      const call = getRelayContractCall(body.kind, intent);
      const { contract_address, data, call_value } = swap.raw_data.contract[0].parameter.value;
      check(contract_address === address(call.contract) && data === call.data && call_value === call.callValue,
        'contract call does not match intent');
    } else permit = validateSwap(swap, owner);
    if (Object.hasOwn(given, 'approval')) {
      steps.approval = canonicalStep(given.approval, 'TriggerSmartContract', owner, now, expiresAt);
      validateApproval(steps.approval, permit);
      cost += BigInt(steps.approval.raw_data.fee_limit);
    }
    steps.swap = swap;
    cost += BigInt(steps.swap.raw_data.fee_limit);
    // This is only the signed floor for budgeting: the worker must reserve
    // Bandwidth/other network charges before any dispatch.
    check(cost <= BigInt(feeBudgetSun), 'signed costs exceed fee budget');
    const createdAt = Object.hasOwn(body, 'createdAt')
      ? time(body.createdAt) : Math.min(...Object.values(steps).map(tx => tx.raw_data.timestamp));
    check(createdAt < expiresAt && expiresAt - createdAt <= MAX_TTL_MS &&
      createdAt <= now + MAX_CLOCK_SKEW_MS, 'invalid creation time');
    return { id, wallet: TronWeb.address.fromHex(owner), createdAt, expiresAt, order, feeBudgetSun,
      ...(version === 2 ? { kind: body.kind } : {}), ...(intent && { intent }),
      ...(Object.hasOwn(body, 'burnBudgetSun') ? { burnBudgetSun } : {}),
      ...(rentalFallbackSun !== undefined && { rentalFallbackSun }),
      ...(Object.hasOwn(body, 'paymentBurnSun') ? { paymentBurnSun } : {}), steps };
  } catch (error) {
    if (error instanceof SwapRelayValidationError) throw error;
    // Dependency errors may echo raw bytes/signatures/calldata; do not retain them.
    throw new SwapRelayValidationError('invalid transaction encoding or signature');
  }
}

module.exports = { validateEnvelope, normalizeTransferIntent };
