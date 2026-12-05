import { getEnergyResaleQuote } from '../energy-resale';
import { calculateTransferFeeSun } from '../wallet/transfer-fee';

const RENTAL_DURATION_SECONDS = 3600;
const MIN_ENERGY = 64_000;
// TronixRent appends a bounded matching suffix when it creates the order.
const MAX_MATCHING_SUFFIX_SUN = 99_999;

export async function priceSwapRental(wallet: string, energy: number, bandwidth: number) {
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
  return amount;
}

export async function lockSwapRental(wallet: string, energy: number, bandwidth: number, price: number) {
  const quote = await getEnergyResaleQuote({ purpose: 'swap', wallet,
    requiredEnergy: energy, requiredBandwidth: bandwidth });
  if (!quote || quote.mode !== 'tronix' || quote.wallet !== wallet || quote.purpose !== 'swap' ||
      !quote.orderId || !quote.expiresAt || !(Date.parse(quote.expiresAt) > Date.now()) ||
      quote.rentalPeriodSeconds !== RENTAL_DURATION_SECONDS ||
      !(quote.energyQuantity >= energy) || !(Number(quote.bandwidthQuantity ?? 0) >= bandwidth)) {
    throw new Error('Rental price changed. Refresh before approval.');
  }
  const exact = calculateTransferFeeSun(0, quote, 0);
  if (exact < price || exact > price + MAX_MATCHING_SUFFIX_SUN) {
    throw new Error('Rental price changed. Refresh before approval.');
  }
  return quote;
}
