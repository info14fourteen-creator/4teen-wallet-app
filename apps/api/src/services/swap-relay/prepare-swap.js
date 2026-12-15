const { TronWeb, utils } = require('tronweb');
const { callerEnergy, signedBytes } = require('./chain');
const { normalizeTransferIntent } = require('./validate');
const { LEGACY_PAYMENT_BYTES, paymentBandwidthSizes } = require('./rental-bandwidth');
const env = require('../../config/env');

const router = 'TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4';
const permit2 = 'TTJxU3P8rHycAyFY4kVtGNfmnMH4ezcuM9';
const ABI = utils.ethersUtils.AbiCoder.defaultAbiCoder();
const TYPES = ['bytes', 'bytes[]', 'uint256'];
const toHex = address => TronWeb.address.toHex(address).toLowerCase();
const integer = (value, min = 0) => Number.isSafeInteger(value) && value >= min;
const error = (message, status = 422) => Object.assign(new Error(message), { status });
const subsidyFallbackMultiplier = 4.4; // Only used when the node omits the chain's configured dynamic ceiling.
const maxBandwidth = 4096;

function decodeCall(data, now) {
  if (typeof data !== 'string' || !/^3593564c(?:[a-f0-9]{2}){96,4080}$/i.test(data)) throw error('Invalid swap calldata', 400);
  const hex = '0x' + data.slice(8).toLowerCase();
  const [commands, values, deadline] = ABI.decode(TYPES, hex);
  if (ABI.encode(TYPES, [commands, values, deadline]).toLowerCase() !== hex ||
      values.length * 2 !== commands.length - 2 || !values.length || values.length > 24 ||
      deadline * 1000n <= BigInt(now) || deadline * 1000n > BigInt(now + 8 * 60_000))
    throw error('Invalid swap route or deadline', 400);
  return { commands: commands.slice(2), values, deadline };
}

function draft(wallet, contract, data, callValue, feeLimit, now) {
  const value = { owner_address: toHex(wallet), contract_address: toHex(contract), data, ...(callValue && { call_value: callValue }) };
  const raw_data = { ref_block_bytes: 'ffff', ref_block_hash: 'ff'.repeat(8),
    timestamp: now, expiration: now + 8 * 60_000, fee_limit: feeLimit,
    contract: [{ type: 'TriggerSmartContract', parameter: { type_url: 'type.googleapis.com/protocol.TriggerSmartContract', value } }] };
  const pb = utils.transaction.txJsonToPb({ visible: false, raw_data });
  return { raw_data, raw_data_hex: utils.transaction.txPbToRawDataHex(pb) };
}

function successful(result) {
  const ret = result?.transaction?.ret;
  return result?.result?.result === true && !result.result.message && Array.isArray(ret) && ret.length === 1 &&
    ret[0] && (!ret[0].ret || ['SUCCESS', 'SUCESS'].includes(ret[0].ret)) &&
    (!ret[0].contractRet || ret[0].contractRet === 'SUCCESS') && integer(result.energy_used, 1);
}
async function simulate(tron, tx) {
  const body = { ...tx.raw_data.contract[0].parameter.value, call_value: tx.raw_data.contract[0].parameter.value.call_value ?? 0,
    visible: false };
  const full = await tron.fullNode.request('wallet/triggerconstantcontract', body, 'post');
  if (full?.result?.result === true && !full.result.message && full.transaction?.ret === undefined &&
      full.constant_result?.length === 1 && /^(?:0x)?$/.test(full.constant_result[0] ?? 'missing')) {
    return tron.solidityNode.request('walletsolidity/triggerconstantcontract', body, 'post');
  }
  return full;
}

async function prepareSwapBudget(input, { tron, reservations = async () => [], now = Date.now }) {
  const time = now();
  const { wallet, calldata, sizedCalldata, callValue, usesPermit, approval, route } = input ?? {};
  if (typeof wallet !== 'string' || !TronWeb.isAddress(wallet) || !integer(callValue) || typeof usesPermit !== 'boolean' ||
      !integer(route?.hops, 1) || route.hops > 5 || typeof route.includesV4 !== 'boolean' ||
      (usesPermit && callValue) || (approval && !usesPermit)) throw error('Invalid swap request', 400);
  const owner = TronWeb.address.fromHex(toHex(wallet));
  const unsigned = decodeCall(calldata, time);
  const sized = decodeCall(sizedCalldata, time);
  const ops = unsigned.commands.match(/../g);
  if (!ops.every(op => ['00','02','04','07','08','0b','0c','10','12','22','24','26'].includes(op)) ||
      !ops.some(op => ['00','08','10','12','22','24','26'].includes(op)) ||
      sized.deadline !== unsigned.deadline || sized.commands !== (usesPermit ? '0a' : '') + unsigned.commands ||
      !unsigned.values.every((value, i) => value === sized.values[i + Number(usesPermit)]) ||
      (usesPermit && !/^0x[0-9a-f]{512,1024}$/i.test(sized.values[0] ?? ''))) throw error('Invalid swap sizing route', 400);
  const params = await tron.trx.getChainParameters();
  const read = key => Number(params.find(item => item.key === key)?.value);
  const energyPriceSun = read('getEnergyFee'), bandwidthPriceSun = read('getTransactionFee'), networkLimit = read('getMaxFeeLimit');
  if (![energyPriceSun, bandwidthPriceSun, networkLimit].every(value => integer(value, 1))) throw error('Unavailable TRON rates', 503);
  const dynamic = read('getDynamicEnergyMaxFactor');
  const maximumMultiplier = integer(dynamic) ? 1 + dynamic / 10000 : subsidyFallbackMultiplier;
  const sizedTx = draft(owner, router, sizedCalldata, callValue, networkLimit, time);
  const previewTx = draft(owner, router, calldata, callValue, networkLimit, time);
  const approvalTx = approval && (() => {
    const intent = normalizeTransferIntent({ token: approval.token, recipient: permit2, amountRaw: approval.amountRaw });
    const calldata = '095ea7b3' + ABI.encode(['address', 'uint256'], ['0x' + toHex(permit2).slice(2), intent.amountRaw]).slice(2);
    return draft(owner, intent.token, calldata, 0, networkLimit, time);
  })();
  const [preview, approved] = await Promise.all([simulate(tron, previewTx), approvalTx && simulate(tron, approvalTx)]);
  const missingPermit = /^(?:0x)?(?:d81b2f2e|f96fb071)/i.test(preview?.constant_result?.[0] ?? '');
  if (!successful(preview) && !(usesPermit && missingPermit)) throw error('Swap route failed simulation');
  if (approvalTx && !successful(approved)) throw error('Approval failed simulation');
  const total = successful(preview) ? preview.energy_used + (usesPermit ? 32_000 : 0) :
    Math.max(Number(preview.energy_used) || 0,
      Math.ceil(((ops.includes('12') || route.includesV4 ? 270_000 : 115_000) + 45_000 * (route.hops - 1)) * maximumMultiplier)) + 32_000;
  const job = { wallet: owner };
  const [energy, approvalEnergy] = await Promise.all([
    callerEnergy(tron, job, previewTx, total),
    approvalTx ? callerEnergy(tron, job, approvalTx, approved.energy_used) : null,
  ]);
  const bandwidth = signedBytes(sizedTx), approvalBandwidth = approvalTx ? signedBytes(approvalTx) : null;
  let feeLimitSun = energy * energyPriceSun;
  const approvalFeeLimitSun = approvalTx ? approvalEnergy * energyPriceSun : null;
  let paymentBandwidth = 0;
  if (!integer(energy, 1) || !integer(feeLimitSun, 1) || feeLimitSun > networkLimit || bandwidth > maxBandwidth ||
      (approvalTx && (!integer(approvalEnergy, 1) || !integer(approvalFeeLimitSun, 1) || approvalFeeLimitSun > networkLimit ||
        approvalBandwidth > maxBandwidth))) throw error('Swap exceeds TRON resource limits');
  if (input.rental && !integer(input.packageBudgetSun, 1)) throw error('Missing rental spend ceiling');
  if (input.packageBudgetSun !== undefined) {
    const rental = input.rental;
    if (!integer(input.packageBudgetSun, 1) || (rental &&
      (!integer(rental.energyQuantity) || !integer(rental.amountSun, 1)))) throw error('Invalid swap ceiling');
    if (rental) paymentBandwidth = Math.max(...paymentBandwidthSizes({
      owner, payee: env.OPERATOR_WALLET, time, minimumSun: rental.amountSun, maximumSun: rental.amountSun,
    }));
    // Installed releases still verify the budget response with their old
    // ceiling. Keep that ceiling for their response, not for rental sizing.
    const paymentCeiling = rental && input.exactPaymentBandwidth !== true
      ? Math.max(LEGACY_PAYMENT_BYTES, paymentBandwidth) : paymentBandwidth;
    const remaining = input.packageBudgetSun - (rental?.amountSun ?? 0) - (approvalFeeLimitSun ?? 0) -
      (bandwidth + (approvalBandwidth ?? 0) + paymentCeiling) * bandwidthPriceSun;
    if (!integer(remaining, feeLimitSun)) throw error('Insufficient swap fee ceiling');
    if (rental || approvalTx) {
      const [live, siblings] = await Promise.all([tron.trx.getAccountResources(owner), reservations(owner)]);
      const available = require('./reservations').remainingResources(live, siblings);
      if (!available || available.Error || ![available.EnergyLimit ?? 0, available.EnergyUsed ?? 0].every(value => integer(value)))
        throw error('Unavailable swap resources', 503);
      const covered = (Math.max(0, (available.EnergyLimit ?? 0) - (available.EnergyUsed ?? 0) +
        (rental?.energyQuantity ?? 0)) - (approvalEnergy ?? 0)) * energyPriceSun;
      if (!integer(covered, feeLimitSun)) throw error('The approved rental cannot cover the swap');
      feeLimitSun = Math.min(covered, remaining, networkLimit);
    } else {
      feeLimitSun = Math.min(remaining, networkLimit);
    }
  }
  return { energy, bandwidth, approvalEnergy, approvalBandwidth, feeLimitSun, approvalFeeLimitSun,
    energyPriceSun, bandwidthPriceSun, networkLimit, paymentBandwidth };
}

module.exports = { prepareSwapBudget };
