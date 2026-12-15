const { TronWeb, utils } = require('tronweb');

const MATCHING_SUFFIX_SUN = 99_999;
const LEGACY_PAYMENT_BYTES = 350;
const safe = (value, min = 0) => Number.isSafeInteger(value) && value >= min;
const unavailable = () => Object.assign(new Error('Rental Bandwidth could not be verified'), { status: 503 });

function readBandwidthPools(resources) {
  if (!resources || typeof resources !== 'object' || Array.isArray(resources) ||
      resources.Error || resources.error || resources.code || resources.success === false) throw unavailable();
  const [net, used, free, freeUsed] = ['NetLimit', 'NetUsed', 'freeNetLimit', 'freeNetUsed']
    .map(key => resources[key] ?? 0);
  if (![net, used, free, freeUsed].every(value => safe(value))) throw unavailable();
  return { staked: net - used, free: Math.max(0, free - freeUsed) };
}

function paymentBandwidthSizes({ owner, payee, time, minimumSun, maximumSun }) {
  if (![minimumSun, maximumSun, time].every(value => safe(value, 1)) || maximumSun < minimumSun ||
      !TronWeb.isAddress(owner) || !TronWeb.isAddress(payee)) throw unavailable();
  const size = (amount, timestamp, expiration) => {
    const value = { owner_address: TronWeb.address.toHex(owner), to_address: TronWeb.address.toHex(payee), amount };
    const raw_data = { ref_block_bytes: 'ffff', ref_block_hash: 'ff'.repeat(8), timestamp, expiration,
      contract: [{ type: 'TransferContract', parameter: { type_url: 'type.googleapis.com/protocol.TransferContract', value } }] };
    const pb = utils.transaction.txJsonToPb({ visible: false, raw_data });
    pb.addSignature(new Uint8Array(65));
    return pb.serializeBinary().length + 64;
  };
  // A minimum/maximum amount can straddle a protobuf varint boundary. So
  // can the header while the review is live. A smaller wire size can debit
  // a quota that a larger payment would skip, so evaluate every size.
  const min = size(minimumSun, Math.max(1, time - 60_000), Math.max(1, time - 60_000));
  const max = size(maximumSun, time + 8 * 60_000, time + 8 * 60_000);
  return Array.from({ length: max - min + 1 }, (_, i) => min + i);
}

function afterPayment({ staked, free }, bytes) {
  if (staked >= bytes) return { staked: staked - bytes, free, burned: 0 };
  if (free >= bytes) return { staked, free: free - bytes, burned: 0 };
  return { staked, free, burned: bytes };
}

function projectRentalBandwidth(pools, stages, sizes) {
  if (!Array.isArray(stages) || !stages.length || stages.length > 2 ||
      !stages.every(bytes => safe(bytes, 1) && bytes <= 4096)) throw unavailable();
  let requiredBandwidth = 0, paymentBandwidth = 0, paymentBurnBytes = 0;
  for (const bytes of sizes) {
    const rest = afterPayment(pools, bytes);
    paymentBandwidth = Math.max(paymentBandwidth, bytes);
    paymentBurnBytes = Math.max(paymentBurnBytes, rest.burned);
    const covers = units => {
      let staked = rest.staked + units, free = rest.free;
      for (const size of stages) {
        if (staked >= size) staked -= size;
        else if (free >= size) free -= size;
        else return false;
      }
      return true;
    };
    // The single-bucket fit is monotonic for up to two execution steps.
    let low = 0, high = stages.reduce((sum, size) => sum + size, 0) + Math.max(0, -rest.staked);
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (covers(mid)) high = mid;
      else low = mid + 1;
    }
    requiredBandwidth = Math.max(requiredBandwidth, low);
  }
  return { requiredBandwidth, paymentBandwidth, paymentBurnBytes };
}

function legacyRentalBandwidth(requested, pools, sizes) {
  const assumed = afterPayment({ ...pools, staked: Math.max(0, pools.staked) }, LEGACY_PAYMENT_BYTES);
  return Math.max(...sizes.map(bytes => {
    const real = afterPayment(pools, bytes);
    // Older clients send only their deficit, not the steps. If their free
    // bucket shrinks, cover its prior capacity in the delegated bucket; a
    // few missing free bytes can invalidate an entire execution step.
    return requested + Math.max(0, assumed.staked - real.staked) +
      (real.free < assumed.free ? assumed.free : 0);
  }));
}

async function quoteRentalWithPaymentBandwidth({ wallet, payee, time, requiredEnergy, requiredBandwidth, pools, stages, quote }) {
  let requested = { requiredEnergy, requiredBandwidth };
  for (let attempt = 0; attempt < 3; attempt++) {
    const offer = await quote(requested);
    const amount = Number(offer?.amountSun);
    if (!safe(amount, 1)) throw unavailable();
    const sizes = paymentBandwidthSizes({ owner: wallet, payee, time, minimumSun: amount,
      maximumSun: amount + MATCHING_SUFFIX_SUN });
    const projected = stages ? projectRentalBandwidth(pools, stages, sizes) : {
      requiredBandwidth: legacyRentalBandwidth(requiredBandwidth, pools, sizes),
      paymentBandwidth: Math.max(...sizes),
      paymentBurnBytes: Math.max(...sizes.map(bytes => afterPayment(pools, bytes).burned)),
    };
    if (offer.bandwidthAmount >= projected.requiredBandwidth) return { offer, ...projected };
    requested = { requiredEnergy, requiredBandwidth: projected.requiredBandwidth };
  }
  throw unavailable();
}

module.exports = { MATCHING_SUFFIX_SUN, LEGACY_PAYMENT_BYTES, readBandwidthPools, paymentBandwidthSizes,
  afterPayment, projectRentalBandwidth, legacyRentalBandwidth, quoteRentalWithPaymentBandwidth };
