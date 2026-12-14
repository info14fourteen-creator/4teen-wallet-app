const { randomUUID } = require('node:crypto');
const { TronWeb, utils } = require('tronweb');
const { normalizeTransferIntent } = require('./validate');
const { normalizeTronixQuoteRequirements } = require('../tronixRent/quoteRequirements');
const { readTransferSimulation } = require('./token-transfer-output');
const { remainingResources, remainingTrx } = require('./reservations');
const { MAX_EXTRA_BANDWIDTH_SUN, energyFallbackCap } = require('./rental-fallback');

const KIND = 'send_transfer';
const MAX_TTL_MS = 8 * 60_000;
const MIN_TIME_LEFT_MS = 4_000;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_PAYMENT_SUFFIX_SUN = 99_999n;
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

async function simulate(tron, trigger, transfer) {
  const result = await read(() => tron.fullNode.request('wallet/triggerconstantcontract', {
    ...trigger, visible: false, call_value: trigger.call_value ?? 0,
  }, 'post'), 'Send simulation is unavailable');
  const energy = transfer ? readTransferSimulation(result, trigger) : readContractSimulation(result, trigger);
  if (energy === null) fail('Operation failed simulation', 422);
  // energy_used already contains energy_penalty.
  return energy;
}

function readContractSimulation(result) {
  const entry = result?.transaction?.ret?.[0];
  const used = result?.energy_used;
  if (result?.result?.result !== true || result.result.message ||
      (result.result.code !== undefined && result.result.code !== 'SUCCESS') ||
      !Array.isArray(result?.transaction?.ret) || result.transaction.ret.length !== 1 ||
      !entry || typeof entry !== 'object' || Array.isArray(entry) ||
      (entry.ret !== undefined && !['SUCCESS', 'SUCESS'].includes(entry.ret)) ||
      (entry.contractRet !== undefined && entry.contractRet !== 'SUCCESS') ||
      !uint(used, 1) || !uint(result.energy_penalty ?? 0) || (result.energy_penalty ?? 0) > used) return null;
  return used;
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
async function prepareOperation(input, { tron, quoteRental, openRental, reservations = async () => [], now = Date.now }) {
  const kind = input?.kind;
  const transfer = kind === KIND;
  const typed = transfer ? null : require('./contract-intent');
  if (!transfer && !typed.isRelayContractKind(kind)) fail('Invalid operation kind', 400);
  const wallet = address(input.wallet);
  if (!wallet) fail('Invalid operation wallet', 400);
  const intent = transfer ? normalizeTransferIntent({ token: input.token, recipient: input.recipient, amountRaw: input.amountRaw })
    : typed.parseContractIntent(kind, input.intent);
  const call = transfer ? null : typed.getRelayContractCall(kind, intent);
  const contract = transfer ? intent.token : call.contract;
  const callValue = call?.callValue ?? 0;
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
    owner_address: toHex(wallet), contract_address: toHex(contract),
    data: transfer ? TRANSFER_SELECTOR + toHex(intent.recipient).slice(2).padStart(64, '0') +
      BigInt(intent.amountRaw).toString(16).padStart(64, '0') : call.data,
    ...(callValue && { call_value: callValue }),
  };
  const [total, params, snapshot, actualBalance, siblings] = await Promise.all([
    simulate(tron, trigger, transfer),
    read(() => tron.trx.getChainParameters(), 'Send chain fees are unavailable'),
    read(() => tron.trx.getAccountResources(wallet), 'Send account resources are unavailable'),
    read(() => tron.trx.getBalance(wallet), 'Send wallet balance is unavailable'),
    reservations(wallet),
  ]);
  if (siblings.some(row => row.kind === kind || !row.reservation))
    fail('An operation of this type or a legacy operation is in progress', 409);
  const balance = remainingTrx(actualBalance, siblings);
  if (!uint(balance)) fail('Invalid Send wallet balance');
  const pools = resourcePools(remainingResources(snapshot, siblings));
  const energyPriceSun = price(params, 'getEnergyFee');
  const bandwidthPriceSun = price(params, 'getTransactionFee');
  const maxFeeLimit = price(params, 'getMaxFeeLimit');
  const energy = await callerEnergy(tron, wallet, contract, total);
  const feeLimitSun = energy ? bounded(BigInt(energy) * BigInt(energyPriceSun)) : 1;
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
    if (BigInt(balance) < BigInt(callValue) + BigInt(result)) fail('Insufficient TRX for the operation budget', 409);
    return result;
  };
  const direct = () => ({
    burnBudgetSun: estimatedBurnSun, paymentBurnSun: 0,
    feeBudgetSun: requireFunds(baseBudget), expiresAt: deadline, quote: null,
  });
  const base = { kind, wallet, ...(transfer ? intent : { intent }), energy, bandwidth, energyPriceSun, bandwidthPriceSun,
    feeLimitSun, estimatedBurnSun };
  assertFresh(deadline);
  if (!estimatedBurnSun) return { ...base, ...direct(), id: randomUUID() };

  const paymentBytes = (time, amount) => signedBytes('TransferContract', {
    owner_address: trigger.owner_address, to_address: toHex(transfer ? intent.recipient : contract), amount,
  }, time);
  const paymentScenarios = (min, max) => Array.from({ length: max - min + 1 }, (_, i) => ({
    ...afterPayment(pools, min + i), bytes: min + i,
  }));
  // Size the payment before asking for a quote. A smaller encoding can consume
  // a bucket that a larger one would skip; max bytes alone would miss that case.
  const scenarios = paymentScenarios(paymentBytes(earliest, 1), paymentBytes(deadline, Number.MAX_SAFE_INTEGER));
  const request = Object.freeze({ wallet, purpose: kind,
    requiredEnergy: energy > 0 ? bounded(BigInt(energy) - BigInt(Math.min(energy, pools.energy))) : 0,
    requiredBandwidth: Math.max(...scenarios.map(p => bandwidthDeficit(p, bandwidth))),
  });
  // Existing builds reject nonzero execution burn for a rental; only offer
  // mixed pricing to clients that explicitly know how to show and sign it.
  const score = ({ offer, request }, time) => {
    const locked = checkedOffer(offer, request, time);
    const maxAmount = bounded(BigInt(locked.amount) + MAX_PAYMENT_SUFFIX_SUN);
    const costs = paymentScenarios(paymentBytes(earliest, locked.amount), paymentBytes(deadline, maxAmount))
      .map(p => BigInt(locked.amount) + (p.burns ? BigInt(p.bytes) * netFee : 0n) +
        (bandwidthDeficit({ ...p, staked: p.staked + locked.bandwidth }, bandwidth) ? BigInt(bandwidth) * netFee : 0n));
    // Order creation assigns the actual payment suffix. Rank by the
    // maximum possible total under the preview, not just the principal.
    const maximum = costs.reduce((highest, cost) => cost > highest ? cost : highest, 0n) + MAX_PAYMENT_SUFFIX_SUN;
    return { offer, request, locked, maximum };
  };
  let selected;
  if (input.allowNetworkBandwidth === true && request.requiredEnergy && request.requiredBandwidth) {
    const energyOnly = Object.freeze({ ...request, requiredBandwidth: 0 });
    const options = await Promise.allSettled([
      Promise.resolve().then(async () => {
        const offer = await quoteRental(request);
        return score({ offer, request }, assertFresh(deadline));
      }),
      Promise.resolve().then(async () => {
        const preview = await quoteRental(energyOnly);
        const candidate = score({ offer: preview, request: energyOnly }, assertFresh(deadline));
        if (candidate.locked.bandwidth !== 0) fail('Unexpected Bandwidth in Energy-only offer');
        return candidate;
      }),
    ]);
    selected = options.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
      .sort((a, b) => a.maximum < b.maximum ? -1 : a.maximum > b.maximum ? 1 : 0)[0];
    if (!selected || selected.maximum >= burnAt(minBandwidth)) return { ...base, ...direct(), id: randomUUID() };
  } else {
    let offer;
    try {
      offer = await quoteRental(request);
    } catch (error) {
      // Quoting cannot create or pay an order. Offer the separately priced
      // network fee for approval only when the broker is unavailable.
      if (![429, 502, 503, 504].includes(error?.status)) fail('Send rental preview is unavailable');
      assertFresh(deadline);
      return { ...base, ...direct(), id: randomUUID() };
    }
    selected = score({ offer, request }, assertFresh(deadline));
  }
  const { locked } = selected;
  const mixed = selected.request.requiredBandwidth === 0 && request.requiredBandwidth > 0;
  const maxPaymentAmount = bounded(BigInt(locked.amount) + MAX_PAYMENT_SUFFIX_SUN);
  const maxPaymentBytes = paymentBytes(deadline, maxPaymentAmount);
  const possiblePaymentBurn = paymentScenarios(paymentBytes(earliest, locked.amount), maxPaymentBytes)
    .map(p => p.burns ? BigInt(p.bytes) * netFee : 0n);
  const executionReserve = mixed ? BigInt(bandwidth) * netFee : 0n;
  const rentCosts = possiblePaymentBurn.map(cost => cost + BigInt(locked.amount) + executionReserve);
  if (rentCosts.every(cost => cost >= BigInt(estimatedBurnSun))) return { ...base, ...direct(), id: randomUUID() };
  if (!rentCosts.every(cost => cost < burnAt(minBandwidth))) fail('Send rental is not demonstrably cheaper than burn', 409);

  const paymentReserve = BigInt(maxPaymentBytes) * netFee;
  // Reserve the full fee in the aggregate ceiling, but do not authorize the
  // worker to burn for payment if doing so would eliminate the savings.
  requireFunds(baseBudget + BigInt(locked.amount) + paymentReserve);
  const rentalDeadline = Math.min(deadline, locked.until);
  assertFresh(rentalDeadline);
  const quote = await read(() => openRental(selected.offer, selected.request), 'Send rental could not be opened safely');
  const payee = address(quote?.paymentAddress);
  const paymentDeadline = Math.min(rentalDeadline, expiry(quote?.expiresAt));
  const exact = typeof quote?.amountSun === 'string' && /^[1-9]\d{0,15}$/.test(quote.amountSun) ? Number(quote.amountSun) : 0;
  if (!payee || payee === wallet || quote.wallet !== wallet || quote.purpose !== kind || quote.mode !== 'tronix' ||
      quote.paymentAddress !== payee || typeof quote.orderId !== 'string' || !ID.test(quote.orderId) ||
      quote.quoteId !== locked.quoteId || !uint(exact, locked.amount) || exact > maxPaymentAmount ||
      quote.energyQuantity !== locked.energy || quote.bandwidthQuantity !== locked.bandwidth) {
    fail('Opened Send rental does not match the winning offer');
  }
  assertFresh(paymentDeadline);
  // A payment that activates a TRON account uses a different fee schedule.
  const account = await read(() => tron.trx.getAccount(payee), 'Send rental payee account is unavailable');
  if (address(account?.address) !== payee) fail('Send rental payee is not an active account');
  assertFresh(paymentDeadline);
  // Derive the review display from the same exact sun amount as the payment.
  const exactBytes = paymentBytes(deadline, exact);
  const exactScenarios = paymentScenarios(paymentBytes(earliest, exact), exactBytes);
  if (exactScenarios.some(scenario => BigInt(exact) + executionReserve +
      (scenario.burns ? BigInt(scenario.bytes) * netFee : 0n) >= burnAt(minBandwidth)))
    return { ...base, ...direct(), id: randomUUID() }; // Unpaid quote; no user charge.
  const exactReserve = BigInt(exactBytes) * netFee;
  const paymentBurnSun = mixed && exactScenarios.every(scenario => !scenario.burns) ? 0 :
    BigInt(exact) + executionReserve + exactReserve < burnAt(minBandwidth) ? bounded(exactReserve) : 0;
  const feeBudgetSun = requireFunds(baseBudget + BigInt(exact) + exactReserve);
  const fallbackRoom = feeBudgetSun - exact - paymentBurnSun - Number(executionReserve);
  const bandwidthFallback = locked.bandwidth > 0
    ? Number(BigInt(MAX_EXTRA_BANDWIDTH_SUN) < BigInt(bandwidth) * netFee
      ? BigInt(MAX_EXTRA_BANDWIDTH_SUN) : BigInt(bandwidth) * netFee) : 0;
  const rentalFallbackSun = input.allowRentalFallback === true
    ? Math.max(0, Math.min(energyFallbackCap(exact) + bandwidthFallback, fallbackRoom)) : 0;
  const sun = quote.amountSun.padStart(7, '0');
  const fraction = sun.slice(-6).replace(/0+$/, '');
  const amountTrx = sun.slice(0, -6) + (fraction ? '.' + fraction : '');
  return {
    // The immutable broker deadline still caps the signed rental payment.
    // Do not also apply it to the execution, which may need to wait for
    // provider delivery and chain verification after that payment settles.
    ...base, burnBudgetSun: bounded(executionReserve), paymentBurnSun, feeBudgetSun, expiresAt: deadline, id: randomUUID(),
    ...(rentalFallbackSun > 0 && { rentalFallbackSun }),
    quote: { ...quote, amountTrx },
  };
}

async function prepareSend(input, deps) {
  if (input?.kind !== KIND) fail('Invalid Send operation kind', 400);
  return prepareOperation(input, deps);
}

module.exports = { prepareSend, prepareOperation, readContractSimulation };
