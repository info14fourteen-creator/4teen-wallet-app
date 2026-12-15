import { getEnergyResaleQuote, getManagedSwapRentalPreview } from '../energy-resale';
import { calculateTransferFeeSun } from '../wallet/transfer-fee';

const RENTAL_DURATION_SECONDS = 3600;
const MIN_ENERGY = 64_000;
// TronixRent appends a bounded matching suffix when it creates the order.
const MAX_MATCHING_SUFFIX_SUN = 99_999;

type SwapRentalPrice = { amountSun: number; previewQuoteId?: string; paymentBandwidth?: number; paymentBurnBytes?: number };

export async function priceSwapRental(wallet: string, energy: number, bandwidth: number,
  bandwidthStages?: number[]): Promise<SwapRentalPrice | null> {
  const managed = await getManagedSwapRentalPreview(wallet, energy, bandwidth, bandwidthStages);
  if (managed !== undefined) {
    if (!managed) return null;
    if (!/^q_[\da-f-]{36}$/i.test(managed.quoteId) || managed.receiverAddress !== wallet ||
        !(managed.energyAmount >= energy) || !(managed.bandwidthAmount >= bandwidth) ||
        !(Date.parse(managed.expiresAt) > Date.now())) {
      throw new Error('Unable to verify delivery of both resources.');
    }
    const amountSun = calculateTransferFeeSun(0, managed, 0);
    if (amountSun <= 0) throw new Error('Invalid rental price.');
    const { paymentBandwidth, paymentBurnBytes } = managed;
    if (bandwidthStages && (typeof paymentBandwidth !== 'number' || !Number.isSafeInteger(paymentBandwidth) ||
        paymentBandwidth <= 0 || paymentBandwidth > 4096 || typeof paymentBurnBytes !== 'number' ||
        !Number.isSafeInteger(paymentBurnBytes) || paymentBurnBytes < 0 || paymentBurnBytes > paymentBandwidth)) return null;
    return { amountSun, previewQuoteId: managed.quoteId, paymentBandwidth, paymentBurnBytes };
  }
  if (bandwidthStages) return null; // Public quotes cannot verify the payment's impact on the wallet's quota.
  const response = await fetch('https://tronix.rent/v1/energy/quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      receiverAddress: wallet,
      energyAmount: energy > 0 ? Math.max(MIN_ENERGY, energy) : 0,
      bandwidthAmount: bandwidth,
      durationSeconds: RENTAL_DURATION_SECONDS,
    }),
  });
  if (response.status === 503) return null;
  if (!response.ok) throw new Error('Unable to verify the rental price.');
  const { ok, result } = await response.json();
  if (ok !== true || !result || result.receiverAddress !== wallet || result.ready !== true ||
      !(Number(result.energyAmount) >= energy) || !(Number(result.bandwidthAmount) >= bandwidth)) {
    throw new Error('Unable to verify delivery of both resources.');
  }
  const amount = calculateTransferFeeSun(0, result, 0);
  if (amount <= 0) throw new Error('Invalid rental price.');
  return { amountSun: amount };
}

export async function lockSwapRental(wallet: string, energy: number, bandwidth: number, price: SwapRentalPrice) {
  const quote = await getEnergyResaleQuote({ purpose: 'swap', wallet,
    requiredEnergy: energy, requiredBandwidth: bandwidth,
    metadata: price.previewQuoteId ? { previewQuoteId: price.previewQuoteId } : undefined });
  if (!quote || quote.mode !== 'tronix' || quote.wallet !== wallet || quote.purpose !== 'swap' ||
      !quote.orderId || !quote.expiresAt || !(Date.parse(quote.expiresAt) > Date.now()) ||
      (price.previewQuoteId ? quote.quoteId !== price.previewQuoteId || !Number.isSafeInteger(quote.rentalPeriodSeconds) ||
        (quote.rentalPeriodSeconds ?? 0) < 600 || (quote.rentalPeriodSeconds ?? 0) > 3600
        : quote.rentalPeriodSeconds !== RENTAL_DURATION_SECONDS) ||
      !(quote.energyQuantity >= energy) || !(Number(quote.bandwidthQuantity ?? 0) >= bandwidth)) {
    throw new Error('Rental price changed. Refresh before approval.');
  }
  const exact = calculateTransferFeeSun(0, quote, 0);
  if (exact < price.amountSun || exact > price.amountSun + MAX_MATCHING_SUFFIX_SUN) {
    throw new Error('Rental price changed. Refresh before approval.');
  }
  return quote;
}
