import { TronWeb } from 'tronweb';
import { FOURTEEN_API_BASE_URL } from '../../config/tron';
import type { EnergyResaleQuote } from '../energy-resale';
import { isValidRentalFallback, type OperationFeeApproval } from './operation-fee';
import type { SendAssetTransferEstimate } from './send';

type TokenSendIntent = Readonly<{
  kind: 'send_transfer';
  wallet: string;
  token: string;
  recipient: string;
  amountRaw: string;
}>;

export type TokenSendPlan = TokenSendIntent & Readonly<{
  id: string;
  energy: number;
  bandwidth: number;
  energyPriceSun: number;
  bandwidthPriceSun: number;
  feeLimitSun: number;
  estimatedBurnSun: number;
  burnBudgetSun: number;
  rentalFallbackSun?: number;
  paymentBurnSun: number;
  feeBudgetSun: number;
  expiresAt: number;
  quote: Readonly<EnergyResaleQuote> | null;
}>;

export type PreparedTokenSend = Readonly<{ walletId: string; intent: TokenSendIntent; plan: TokenSendPlan }>;
type UnitPrices = Pick<SendAssetTransferEstimate['resources'], 'energyPriceSun' | 'bandwidthPriceSun'>;

const UINT256_MAX = (1n << 256n) - 1n;
// Do not accept a relay fee limit above the wallet's ordinary TRC-20 execution limit.
const MAX_TRANSFER_FEE_LIMIT_SUN = 150_000_000;
const MAX_RELAY_BANDWIDTH = 4096; // Shared relay envelope limit, before checking the exact signed size.
const MAX_PLAN_VALIDITY_MS = 8 * 60_000;
const INVALID_PLAN = 'Invalid transfer fee. Refresh before approval.';
const EXPIRED_PLAN = 'Transaction fee expired. Refresh before approval.';
const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const planId = new RegExp(`^${UUID}$`);
const orderId = new RegExp(`^ord_${UUID}$`, 'i');

const isBase58Address = (value: unknown): value is string =>
  typeof value === 'string' && /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value) && TronWeb.isAddress(value);
const isUnsignedDecimal = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d{0,77}$/.test(value);
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function integer(value: unknown, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) throw new Error(INVALID_PLAN);
  return value;
}

function getIntent(review: SendAssetTransferEstimate): TokenSendIntent {
  const { requestedTokenId, wallet, token, recipientAddress } = review;
  if (token.isNative || token.tokenId !== requestedTokenId || wallet.kind === 'watch-only' ||
      !isBase58Address(wallet.address) || !isBase58Address(token.tokenId) || !isBase58Address(recipientAddress) ||
      !isUnsignedDecimal(token.amountRaw) || BigInt(token.amountRaw) > UINT256_MAX) {
    throw new Error('Invalid token transfer intent.');
  }
  const { amount, amountRaw, decimals } = token;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255 || !/^\d+(?:\.\d+)?$/.test(amount)) {
    throw new Error('Invalid token transfer amount.');
  }
  const [whole, fraction = ''] = amount.split('.');
  const reviewedRaw = (whole + fraction.slice(0, decimals).padEnd(decimals, '0')).replace(/^0+/, '');
  if (reviewedRaw !== amountRaw || /[1-9]/.test(fraction.slice(decimals))) {
    throw new Error('Invalid token transfer amount.');
  }
  return Object.freeze({
    kind: 'send_transfer', wallet: wallet.address, token: token.tokenId,
    recipient: recipientAddress, amountRaw,
  });
}

function parseQuote(value: unknown, wallet: string, now: number): TokenSendPlan['quote'] {
  if (value === null || value === undefined) return null;
  if (!isObject(value) || value.purpose !== 'send_transfer' || value.mode !== 'tronix' || value.wallet !== wallet ||
      !isBase58Address(value.paymentAddress) || value.paymentAddress === wallet ||
      typeof value.orderId !== 'string' || !orderId.test(value.orderId) ||
      !isUnsignedDecimal(value.amountSun) || !Number.isSafeInteger(Number(value.amountSun)) ||
      typeof value.amountTrx !== 'string' || !/^(?:0|[1-9]\d{0,15})(?:\.\d{1,6})?$/.test(value.amountTrx)) {
    throw new Error(INVALID_PLAN);
  }
  const [whole, fraction = ''] = value.amountTrx.split('.');
  if (BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0')) !== BigInt(value.amountSun)) {
    throw new Error(INVALID_PLAN);
  }
  const energyQuantity = integer(value.energyQuantity);
  const bandwidthQuantity = value.bandwidthQuantity === undefined ? undefined : integer(value.bandwidthQuantity);
  if (!energyQuantity && !bandwidthQuantity) throw new Error(INVALID_PLAN);
  const expiresAt = value.expiresAt;
  if (typeof expiresAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(expiresAt) ||
      !Number.isFinite(Date.parse(expiresAt))) throw new Error(INVALID_PLAN);
  if (Date.parse(expiresAt) <= now) throw new Error(EXPIRED_PLAN);
  return Object.freeze({
    purpose: 'send_transfer', mode: 'tronix', wallet, orderId: value.orderId, paymentAddress: value.paymentAddress,
    amountSun: value.amountSun, amountTrx: value.amountTrx, energyQuantity, bandwidthQuantity, expiresAt,
  });
}

function parsePlan(value: unknown, intent: TokenSendIntent, prices: UnitPrices, now: number): TokenSendPlan {
  if (!isObject(value) || value.kind !== intent.kind || value.wallet !== intent.wallet ||
      typeof value.id !== 'string' || !planId.test(value.id) ||
      value.token !== intent.token || value.recipient !== intent.recipient || value.amountRaw !== intent.amountRaw) {
    throw new Error(INVALID_PLAN);
  }
  const expiresAt = integer(value.expiresAt, 1);
  if (expiresAt <= now) throw new Error(EXPIRED_PLAN);
  if (expiresAt - now > MAX_PLAN_VALIDITY_MS) throw new Error(INVALID_PLAN);
  const energy = integer(value.energy);
  const bandwidth = integer(value.bandwidth, 1);
  const energyPriceSun = integer(value.energyPriceSun, 1);
  const bandwidthPriceSun = integer(value.bandwidthPriceSun, 1);
  if (energyPriceSun !== prices.energyPriceSun || bandwidthPriceSun !== prices.bandwidthPriceSun) {
    throw new Error(INVALID_PLAN);
  }
  const feeLimitSun = integer(value.feeLimitSun, 1);
  const estimatedBurnSun = integer(value.estimatedBurnSun);
  const burnBudgetSun = integer(value.burnBudgetSun);
  const rentalFallbackSun = value.rentalFallbackSun;
  const paymentBurnSun = integer(value.paymentBurnSun);
  const feeBudgetSun = integer(value.feeBudgetSun, 1);
  const quote = parseQuote(value.quote, intent.wallet, now);
  const rentalSun = quote ? Number(quote.amountSun) : 0;
  const maximumResourceValue = integer(energy * energyPriceSun + bandwidth * bandwidthPriceSun);
  const executionBudgetSun = feeBudgetSun - rentalSun - paymentBurnSun;
  const mixedRental = quote && quote.energyQuantity > 0 && (quote.bandwidthQuantity ?? 0) === 0;
  if (bandwidth > MAX_RELAY_BANDWIDTH || feeLimitSun > MAX_TRANSFER_FEE_LIMIT_SUN || feeLimitSun > executionBudgetSun ||
      burnBudgetSun > executionBudgetSun || estimatedBurnSun > maximumResourceValue ||
      !isValidRentalFallback(rentalFallbackSun, rentalSun, quote?.bandwidthQuantity ? bandwidth * bandwidthPriceSun : 0,
        executionBudgetSun - burnBudgetSun) ||
      (quote ? (mixedRental ? burnBudgetSun > bandwidth * bandwidthPriceSun : burnBudgetSun !== 0) ||
        rentalSun + paymentBurnSun + burnBudgetSun >= estimatedBurnSun
        : paymentBurnSun !== 0 || estimatedBurnSun > burnBudgetSun)) {
    throw new Error(INVALID_PLAN);
  }
  return Object.freeze({
    ...intent, id: value.id, expiresAt, quote, energy, bandwidth,
    energyPriceSun, bandwidthPriceSun, feeLimitSun, estimatedBurnSun, burnBudgetSun, paymentBurnSun, feeBudgetSun,
    ...(rentalFallbackSun === undefined ? {} : { rentalFallbackSun }),
  });
}

export async function prepareTokenSend(review: SendAssetTransferEstimate): Promise<PreparedTokenSend> {
  const intent = getIntent(review);
  const walletId = review.wallet.id;
  const { energyPriceSun, bandwidthPriceSun } = review.resources;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`${FOURTEEN_API_BASE_URL}/operation-relay/prepare`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ...intent, allowNetworkBandwidth: true, allowRentalFallback: true }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('Unable to calculate transaction fee. Please try again.');
    const body: unknown = await response.json();
    const plan = parsePlan(isObject(body) ? body.plan : null, intent, { energyPriceSun, bandwidthPriceSun }, Date.now());
    return Object.freeze({ walletId, intent, plan });
  } finally {
    clearTimeout(timeout);
  }
}

export function assertApprovedTokenSend(review: SendAssetTransferEstimate, prepared: PreparedTokenSend, now = Date.now()) {
  const current = getIntent(review);
  const { walletId, intent, plan } = prepared;
  if (walletId !== review.wallet.id || current.wallet !== intent.wallet || current.token !== intent.token ||
      current.recipient !== intent.recipient || current.amountRaw !== intent.amountRaw) {
    throw new Error('Selected token changed before approval. Go back and rebuild the transfer.');
  }
  parsePlan(plan, current, review.resources, now);
}

export function tokenSendFeeReview(plan: TokenSendPlan): OperationFeeApproval {
  return {
    wallet: plan.wallet, purpose: plan.kind, quote: plan.quote,
    feeSun: plan.quote ? Number(plan.quote.amountSun) + plan.paymentBurnSun + plan.burnBudgetSun : plan.estimatedBurnSun,
    maxFeeSun: plan.feeBudgetSun, burnEstimateSun: plan.estimatedBurnSun, paymentSun: plan.paymentBurnSun,
    rentalFallbackSun: plan.rentalFallbackSun,
  };
}
