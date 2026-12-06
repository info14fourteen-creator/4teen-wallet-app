import type { EnergyResaleQuote } from '../energy-resale';

export function readSavedTransferIntent(identity: string) {
  try {
    const value = JSON.parse(identity);
    if (!Array.isArray(value) || value[0] !== 'send' ||
        typeof value[1] !== 'string' || !value[1] || typeof value[2] !== 'string' || !value[2] ||
        typeof value[3] !== 'string' || !/^\d+$/.test(value[3]) || BigInt(value[3]) <= 0n) return null;
    return { tokenId: value[1] as string, recipient: value[2] as string, amountRaw: value[3] as string };
  } catch { return null; }
}

export function matchesSavedTransferIntent(identity: string, intent: NonNullable<ReturnType<typeof readSavedTransferIntent>>) {
  const saved = readSavedTransferIntent(identity);
  return !!saved && saved.tokenId === intent.tokenId && saved.recipient === intent.recipient &&
    BigInt(saved.amountRaw) === BigInt(intent.amountRaw);
}

export function canDetachTransferRental(
  quote: Pick<EnergyResaleQuote, 'orderId' | 'wallet' | 'paymentAddress' | 'amountSun'>,
  order: { orderId?: unknown; receiverAddress?: unknown; paymentAddress?: unknown;
    paymentAmountSun?: unknown; paymentTxHash?: unknown; paymentStatus?: unknown;
    fulfillmentStatus?: unknown; fulfillmentPaused?: unknown },
  recordedHash: string | null,
) {
  if (!quote.orderId || order.orderId !== quote.orderId || order.receiverAddress !== quote.wallet ||
      order.paymentAddress !== quote.paymentAddress || String(order.paymentAmountSun) !== quote.amountSun) return false;
  if (!recordedHash) {
    return !order.paymentTxHash && ['expired', 'cancelled'].includes(String(order.paymentStatus));
  }
  if (!/^[a-f0-9]{64}$/i.test(recordedHash) || order.paymentTxHash !== recordedHash) return false;
  if (order.paymentStatus === 'refunded') return true;
  return order.paymentStatus === 'confirmed' &&
    (order.fulfillmentStatus === 'completed' || order.fulfillmentPaused === true);
}

export function practicalTransferRental(input: {
  energyShortfall: number; energyPriceSun: number; estimatedBandwidth: number;
  bandwidthShortfall: number; bandwidthStakedAvailable: number;
}) {
  const energyCost = Math.ceil(input.energyShortfall * input.energyPriceSun);
  // Avoid turning rounding dust into a 64,000-Energy rental. This small, explicit
  // network fee is still capped and confirmed on the review screen.
  const isDust = energyCost <= 100_000;
  return {
    energy: isDust ? 0 : input.energyShortfall,
    bandwidth: input.bandwidthShortfall > 0
      ? Math.max(0, input.estimatedBandwidth - input.bandwidthStakedAvailable) : 0,
    uncoveredEnergySun: isDust ? energyCost : 0,
  };
}

export function bandwidthRentalAfterPayment({ transferBytes, paymentBytes, free, staked }: {
  transferBytes: number; paymentBytes: number; free: number; staked: number;
}) {
  // TRON chooses one quota per transaction. If neither covers the payment it
  // burns TRX and preserves both quotas for the next transaction.
  if (staked >= paymentBytes) staked -= paymentBytes;
  else if (free >= paymentBytes) free -= paymentBytes;
  return Math.max(free, staked) >= transferBytes ? 0 : Math.max(0, transferBytes - staked);
}

export const RENTAL_PAYMENT_BYTES = 350;

export function contractRentalDeficit(input: {
  energyShortfall: number; bandwidthShortfall: number; estimatedBandwidth: number;
  available: { bandwidthFreeAvailable?: number; bandwidthStakedAvailable?: number };
}) {
  if (!input.energyShortfall && !input.bandwidthShortfall) return { requiredEnergy: 0, requiredBandwidth: 0 };
  const free = input.available.bandwidthFreeAvailable ?? 0;
  const staked = input.available.bandwidthStakedAvailable ?? 0;
  const transfer = input.estimatedBandwidth;
  const afterPayment = (delegated: number) => {
    const stakedWithRental = staked + delegated;
    const [remainingFree, remainingStaked] = stakedWithRental >= RENTAL_PAYMENT_BYTES
      ? [free, stakedWithRental - RENTAL_PAYMENT_BYTES]
      : free >= RENTAL_PAYMENT_BYTES ? [free - RENTAL_PAYMENT_BYTES, stakedWithRental] : [free, stakedWithRental];
    return Math.max(remainingFree, remainingStaked);
  };
  // Resources can be delivered before the fee is final, so consider both execution orders.
  const beforeDelivery = bandwidthRentalAfterPayment({ transferBytes: transfer, paymentBytes: RENTAL_PAYMENT_BYTES, free, staked });
  let requiredBandwidth = Math.max(input.bandwidthShortfall, beforeDelivery);
  while (afterPayment(requiredBandwidth) < transfer) requiredBandwidth++;
  return { requiredEnergy: input.energyShortfall, requiredBandwidth };
}

export function calculateTransferFeeSun(
  transferBurnSun: number,
  quote: Pick<EnergyResaleQuote, 'amountSun'> & Partial<Pick<EnergyResaleQuote, 'amountTrx'>> | null,
  paymentBurnSun?: number,
): number {
  const networkFee = quote ? paymentBurnSun : transferBurnSun;
  if (!Number.isSafeInteger(networkFee) || Number(networkFee) < 0) {
    throw new Error('Unable to calculate transaction fee. Refresh before approval.');
  }
  if (quote && !/^\d+$/.test(quote.amountSun)) throw new Error('Invalid transaction fee.');
  if (quote?.amountTrx !== undefined) {
    if (!/^\d+(\.\d{1,6})?$/.test(quote.amountTrx)) throw new Error('Invalid transaction fee.');
    const [whole, fraction = ''] = quote.amountTrx.split('.');
    if (BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0')) !== BigInt(quote.amountSun)) {
      throw new Error('Transaction fee does not match the payment amount.');
    }
  }
  const total = (quote ? BigInt(quote.amountSun) : 0n) + BigInt(networkFee!);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Invalid transaction fee.');
  return Number(total);
}
