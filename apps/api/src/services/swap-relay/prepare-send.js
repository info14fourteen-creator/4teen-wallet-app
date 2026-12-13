const { randomUUID } = require('node:crypto');
const { TronWeb, utils } = require('tronweb');
const { normalizeTransferIntent } = require('./validate');
const { normalizeTronixQuoteRequirements } = require('../tronixRent/quoteRequirements');

const KIND = 'send_transfer';
const MAX_TTL_MS = 8 * 60_000;
const MIN_TIME_LEFT_MS = 4_000;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const ABI_TRUE = '0'.repeat(63) + '1';
const TRANSFER_SELECTOR = 'a9059cbb';
const ID = /^[A-Za-z0-9_-]{1,128}$/;

function fail(message, status = 503) {
  throw Object.assign(new Error(message), { status });
}

async function read(action, message) {
  try {
    return await action();
  } catch {
    return fail(message);
  }
}

function uint(value, min = 0) {
  return Number.isSafeInteger(value) && value >= min;
}

function bounded(value) {
  if (value < 0n || value > MAX_SAFE) fail('Send fee or resource estimate is out of range');
  return Number(value);
}

function address(value) {
  if (typeof value !== 'string' || !/^(?:T[1-9A-HJ-NP-Za-km-z]{33}|41[\da-f]{40})$/i.test(value) ||
      !TronWeb.isAddress(value)) return null;
  const hex = TronWeb.address.toHex(value).toLowerCase();
  if (hex === '41' + '0'.repeat(40)) return null;
  return TronWeb.address.fromHex(hex);
}

function expiry(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return 0;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) &&
    date.toISOString() === (value.includes('.') ? value : value.replace('Z', '.000Z')) ? date.getTime() : 0;
}

function resourcePools(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.Error || value.error ||
      value.code || value.success === false) fail('Send account resources are unavailable');
  const fields = ['EnergyLimit', 'EnergyUsed', 'NetLimit', 'NetUsed', 'freeNetLimit', 'freeNetUsed'];
  const [e, eu, b, bu, f, fu] = fields.map(key => value[key] === undefined ? 0 : value[key]);
  if (![e, eu, b, bu, f, fu].every(n => uint(n))) fail('Invalid Send account resource snapshot');
  // Keep delegated quota signed: a newly rented amount must also cover any
  // outstanding usage above the current limit before it is usable.
  return { energy: e - eu, staked: b - bu, free: Math.max(0, f - fu) };
}

function price(params, key) {
  const matches = Array.isArray(params) ? params.filter(item => item?.key === key) : [];
  let value = matches[0]?.value;
  if (typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value)) value = Number(value);
  if (matches.length !== 1 || !uint(value, 1)) fail('Send chain fees are unavailable');
  return value;
}

async function simulate(tron, trigger) {
  const result = await read(() => tron.fullNode.request('wallet/triggerconstantcontract', {
    ...trigger, visible: false, call_value: 0,
  }, 'post'), 'Send simulation is unavailable');
  const ret = result?.transaction?.ret;
  const output = result?.constant_result;
  if (result?.result?.result !== true || result.result.message ||
      (result.result.code !== undefined && result.result.code !== 'SUCCESS') ||
      !Array.isArray(ret) || ret.length !== 1 || !ret[0] || typeof ret[0] !== 'object' || Array.isArray(ret[0]) ||
      (ret[0].ret !== undefined && !['SUCESS', 'SUCCESS'].includes(ret[0].ret)) ||
      (ret[0].contractRet !== undefined && ret[0].contractRet !== 'SUCCESS') ||
      !uint(result.energy_used, 1) || !uint(result.energy_penalty ?? 0) ||
      (result.energy_penalty ?? 0) > result.energy_used ||
      !Array.isArray(output) || output.length !== 1 || !['', ABI_TRUE].includes(output[0])) {
    fail('Token transfer failed simulation', 422);
  }
  // energy_used already contains energy_penalty.
  return result.energy_used;
}

async function callerEnergy(tron, wallet, token, total) {
  const contract = await read(() => tron.trx.getContract(token), 'Send token metadata is unavailable');
  const origin = address(contract?.origin_address);
  const percent = contract?.consume_user_resource_percent ?? 0;
  const limit = contract?.origin_energy_limit ?? 0;
  if (address(contract?.contract_address) !== token || !origin ||
      !uint(percent) || percent > 100 || !uint(limit)) fail('Invalid Send token resource policy');
  if (origin === wallet || percent === 100 || !limit) return total;
  const sponsor = resourcePools(await read(() => tron.trx.getAccountResources(origin), 'Send sponsor resources are unavailable'));
  const share = Number(BigInt(total) * BigInt(100 - percent) / 100n);
  return total - Math.min(share, limit, Math.max(0, sponsor.energy));
}

// Size the v2 schema locally: one contract, zero call value, no memo, owner
// permission, one 65-byte signature, plus java-tron's 64-byte result charge.
// The fake reference block is never returned or submitted. Explicit fee_limit
// is present at sizing time, even though constant simulation does not need it.
function signedBytes(type, value, time, feeLimitSun) {
  const pb = utils.transaction.txJsonToPb({ visible: false, raw_data: {
    ref_block_bytes: 'ffff', ref_block_hash: 'ff'.repeat(8),
    timestamp: time, expiration: time, ...(feeLimitSun && { fee_limit: feeLimitSun }),
    contract: [{ type, parameter: { type_url: 'type.googleapis.com/protocol.' + type, value } }],
  } });
  pb.addSignature(new Uint8Array(65));
  return pb.serializeBinary().length + 64;
}

function afterPayment(pools, bytes) {
  if (pools.staked >= bytes) return { ...pools, staked: pools.staked - bytes, burns: false };
  if (pools.free >= bytes) return { ...pools, free: pools.free - bytes, burns: false };
  return { ...pools, burns: true };
}

function bandwidthDeficit(pools, bytes) {
  return pools.free >= bytes ? 0 : bounded(BigInt(bytes) - BigInt(Math.min(bytes, pools.staked)));
}

function checkedOffer(offer, request, asOf) {
  const { energyAmount, bandwidthAmount } = normalizeTronixQuoteRequirements(request.requiredEnergy, request.requiredBandwidth);
  const { quoteId, receiverAddress, amountSun, expiresAt } = offer ?? {};
  const amount = typeof amountSun === 'string' && /^[1-9]\d{0,15}$/.test(amountSun) ? Number(amountSun) : 0;
  const until = expiry(expiresAt);
  if (typeof quoteId !== 'string' || !ID.test(quoteId) || address(receiverAddress) !== request.wallet ||
      (offer?.ready !== undefined && offer.ready !== true) ||
      !uint(amount, 1) || !uint(offer?.energyAmount, energyAmount) || !uint(offer?.bandwidthAmount, bandwidthAmount) ||
      (energyAmount === 0 && offer.energyAmount !== 0) ||
      until <= asOf + MIN_TIME_LEFT_MS) fail('No valid Send rental offer');
  return { quoteId, amount, amountSun, until, energy: offer.energyAmount, bandwidth: offer.bandwidthAmount };
}

/**
 * quoteRental(request) previews only. openRental(offer, request) opens the
 * exact eligible offer (no replacement) and returns the EnergyResaleQuote.
 * This module does not pay, sign or broadcast either transaction.
 */
async function prepareSend(input, { tron, quoteRental, openRental, now = Date.now }) {
  if (input?.kind !== KIND) fail('Invalid Send operation kind', 400);
  const wallet = address(input.wallet);
  if (!wallet) fail('Invalid Send wallet', 400);
  const intent = normalizeTransferIntent({ token: input.token, recipient: input.recipient, amountRaw: input.amountRaw });
  const start = now();
  const deadline = start + MAX_TTL_MS;
  if (!uint(start, 1) || !uint(deadline, 1)) fail('Invalid Send preparation time');
  const assertFresh = until => {
    const current = now();
    if (!uint(current, start) || until <= current + MIN_TIME_LEFT_MS) fail('Send preparation expired');
    return current;
  };
  const toHex = value => TronWeb.address.toHex(value).toLowerCase();
  const trigger = {
    owner_address: toHex(wallet), contract_address: toHex(intent.token),
    data: TRANSFER_SELECTOR + toHex(intent.recipient).slice(2).padStart(64, '0') +
      BigInt(intent.amountRaw).toString(16).padStart(64, '0'),
  };
  const [total, params, snapshot, balance] = await Promise.all([
    simulate(tron, trigger),
    read(() => tron.trx.getChainParameters(), 'Send chain fees are unavailable'),
    read(() => tron.trx.getAccountResources(wallet), 'Send account resources are unavailable'),
    read(() => tron.trx.getBalance(wallet), 'Send wallet balance is unavailable'),
  ]);
  if (!uint(balance)) fail('Invalid Send wallet balance');
  const pools = resourcePools(snapshot);
  const energyPriceSun = price(params, 'getEnergyFee');
  const bandwidthPriceSun = price(params, 'getTransactionFee');
  const maxFeeLimit = price(params, 'getMaxFeeLimit');
  const energy = await callerEnergy(tron, wallet, intent.token, total);
  const feeLimitSun = bounded(BigInt(Math.max(1, energy)) * BigInt(energyPriceSun));
  if (feeLimitSun > maxFeeLimit) fail('Send fee limit exceeds the chain maximum', 422);
  const earliest = Math.max(1, start - MAX_TTL_MS);
  const bandwidth = signedBytes('TriggerSmartContract', trigger, deadline, feeLimitSun);
  const minBandwidth = signedBytes('TriggerSmartContract', trigger, earliest, feeLimitSun);
  const netFee = BigInt(bandwidthPriceSun);
  const energyBurn = BigInt(Math.max(0, energy - Math.max(0, pools.energy))) * BigInt(energyPriceSun);
  const burnAt = bytes => energyBurn + (bandwidthDeficit(pools, bytes) ? BigInt(bytes) * netFee : 0n);
  const estimatedBurnSun = bounded(burnAt(bandwidth));
  const baseBudget = BigInt(feeLimitSun) + BigInt(bandwidth) * netFee;
  const requireFunds = budget => {
    const result = bounded(budget);
    if (balance < result) fail('Insufficient TRX for the Send fee budget', 409);
    return result;
  };
  const direct = () => ({
    burnBudgetSun: estimatedBurnSun, paymentBurnSun: 0,
    feeBudgetSun: requireFunds(baseBudget), expiresAt: deadline, quote: null,
  });
  const base = { kind: KIND, wallet, ...intent, energy, bandwidth, energyPriceSun, bandwidthPriceSun,
    feeLimitSun, estimatedBurnSun };
  assertFresh(deadline);
  if (!estimatedBurnSun) return { ...base, ...direct(), id: randomUUID() };

  const paymentBytes = (time, amount) => signedBytes('TransferContract', {
    owner_address: trigger.owner_address, to_address: toHex(intent.recipient), amount,
  }, time);
  const paymentScenarios = (min, max) => Array.from({ length: max - min + 1 }, (_, i) => ({
    ...afterPayment(pools, min + i), bytes: min + i,
  }));
  // Size the payment before asking for a quote. A smaller encoding can consume
  // a bucket that a larger one would skip; max bytes alone would miss that case.
  const scenarios = paymentScenarios(paymentBytes(earliest, 1), paymentBytes(deadline, Number.MAX_SAFE_INTEGER));
  const request = Object.freeze({ wallet, purpose: KIND,
    requiredEnergy: energy > 0 ? bounded(BigInt(energy) - BigInt(Math.min(energy, pools.energy))) : 0,
    requiredBandwidth: Math.max(...scenarios.map(p => bandwidthDeficit(p, bandwidth))),
  });
  const offer = await read(() => quoteRental(request), 'Send rental preview is unavailable');
  const locked = checkedOffer(offer, request, assertFresh(deadline));
  const maxPaymentAmount = bounded(BigInt(locked.amount) + 99_999n);
  const maxPaymentBytes = paymentBytes(deadline, maxPaymentAmount);
  const possiblePaymentBurn = paymentScenarios(paymentBytes(earliest, locked.amount), maxPaymentBytes)
    .map(p => p.burns ? BigInt(p.bytes) * netFee : 0n);
  const rentCosts = possiblePaymentBurn.map(cost => cost + BigInt(locked.amount));
  if (rentCosts.every(cost => cost > BigInt(estimatedBurnSun))) return { ...base, ...direct(), id: randomUUID() };
  if (!rentCosts.every(cost => cost < burnAt(minBandwidth))) fail('Send rental is not demonstrably cheaper than burn', 409);

  const paymentReserve = BigInt(maxPaymentBytes) * netFee;
  // Reserve the full fee in the aggregate ceiling, but do not authorize the
  // worker to burn for payment if doing so would eliminate the savings.
  requireFunds(baseBudget + BigInt(locked.amount) + paymentReserve);
  const rentalDeadline = Math.min(deadline, locked.until);
  assertFresh(rentalDeadline);
  const quote = await read(() => openRental(offer, request), 'Send rental could not be opened safely');
  const payee = address(quote?.paymentAddress);
  const expiresAt = Math.min(rentalDeadline, expiry(quote?.expiresAt));
  const exact = typeof quote?.amountSun === 'string' && /^[1-9]\d{0,15}$/.test(quote.amountSun) ? Number(quote.amountSun) : 0;
  if (!payee || payee === wallet || quote.wallet !== wallet || quote.purpose !== KIND || quote.mode !== 'tronix' ||
      quote.paymentAddress !== payee || typeof quote.orderId !== 'string' || !ID.test(quote.orderId) ||
      quote.quoteId !== locked.quoteId || !uint(exact, locked.amount) || exact > maxPaymentAmount ||
      quote.energyQuantity !== locked.energy || quote.bandwidthQuantity !== locked.bandwidth) {
    fail('Opened Send rental does not match the winning offer');
  }
  assertFresh(expiresAt);
  // A payment that activates a TRON account uses a different fee schedule.
  const account = await read(() => tron.trx.getAccount(payee), 'Send rental payee account is unavailable');
  if (address(account?.address) !== payee) fail('Send rental payee is not an active account');
  assertFresh(expiresAt);
  // Derive the review display from the same exact sun amount as the payment.
  const exactBytes = paymentBytes(deadline, exact);
  const exactScenarios = paymentScenarios(paymentBytes(earliest, exact), exactBytes);
  if (exactScenarios.some(scenario => BigInt(exact) + (scenario.burns ? BigInt(scenario.bytes) * netFee : 0n) >= burnAt(minBandwidth)))
    return { ...base, ...direct(), id: randomUUID() }; // Unpaid quote; no user charge.
  const exactReserve = BigInt(exactBytes) * netFee;
  const paymentBurnSun = BigInt(exact) + exactReserve < burnAt(minBandwidth) ? bounded(exactReserve) : 0;
  const feeBudgetSun = requireFunds(baseBudget + BigInt(exact) + exactReserve);
  const sun = quote.amountSun.padStart(7, '0');
  const fraction = sun.slice(-6).replace(/0+$/, '');
  const amountTrx = sun.slice(0, -6) + (fraction ? '.' + fraction : '');
  return {
    ...base, burnBudgetSun: 0, paymentBurnSun, feeBudgetSun, expiresAt, id: randomUUID(),
    quote: { ...quote, amountTrx },
  };
}

module.exports = { prepareSend };
