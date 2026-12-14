import { TronWeb } from 'tronweb';
import { FOURTEEN_API_BASE_URL } from '../../config/tron';
import type { EnergyResaleQuote } from '../energy-resale';
import { normalizeContractRelayIntent } from '../swap/relay-drafts';
import { isValidRentalFallback, type OperationFeeApproval } from './operation-fee';

type IntentByKind = {
  direct_buy: Readonly<{ callValueSun: number }>;
  ambassador_registration: Readonly<{ slugHash: string }>;
  ambassador_withdraw: Readonly<Record<string, never>>;
  liquidity_execute: Readonly<Record<string, never>>;
};
export const CONTRACT_RELAY_KINDS = Object.freeze(
  ['direct_buy', 'ambassador_registration', 'ambassador_withdraw', 'liquidity_execute'] as const,
);
export type ContractRelayKind = typeof CONTRACT_RELAY_KINDS[number];
export type ContractRelayIntent = IntentByKind[ContractRelayKind];
export type ContractRelayOperation<K extends ContractRelayKind = ContractRelayKind> = {
  [P in K]: Readonly<{ kind: P; intent: IntentByKind[P] }>;
}[K];
type UnitPrices = Readonly<{ energyPriceSun: number; bandwidthPriceSun: number }>;
export type ContractRelayPlan<K extends ContractRelayKind = ContractRelayKind> = ContractRelayOperation<K> & UnitPrices & Readonly<{
  id: string;
  wallet: string;
  energy: number;
  bandwidth: number;
  feeLimitSun: number;
  estimatedBurnSun: number;
  burnBudgetSun: number;
  rentalFallbackSun?: number;
  paymentBurnSun: number;
  feeBudgetSun: number;
  expiresAt: number;
  quote: Readonly<EnergyResaleQuote> | null;
}>;

const MAX_PLAN_VALIDITY_MS = 8 * 60_000;
const MAX_RELAY_BANDWIDTH = 4096;
// The current limits for the corresponding on-device contract operations.
const feeLimitCeiling: Record<ContractRelayKind, number> = {
  direct_buy: 120_000_000,
  ambassador_registration: 180_000_000,
  ambassador_withdraw: 120_000_000,
  liquidity_execute: 150_000_000,
};
const invalid = () => new Error('Invalid transaction fee. Refresh before approval.');
const expired = () => new Error('Transaction fee expired. Refresh before approval.');
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const planId = new RegExp(`^${uuid}$`);
const orderId = new RegExp(`^ord_${uuid}$`, 'i');
const isAddress = (v: unknown): v is string =>
  typeof v === 'string' && /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(v) && TronWeb.isAddress(v);
const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && !Array.isArray(v));

function integer(value: unknown, min = 0) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) throw invalid();
  return value;
}

function parseQuote(value: unknown, kind: ContractRelayKind, wallet: string, now: number): ContractRelayPlan['quote'] {
  if (value == null) return null;
  if (!isObject(value) || value.purpose !== kind || value.wallet !== wallet || value.mode !== 'tronix' ||
      !isAddress(value.paymentAddress) || value.paymentAddress === wallet ||
      typeof value.orderId !== 'string' || !orderId.test(value.orderId) ||
      typeof value.amountSun !== 'string' || !/^[1-9]\d{0,15}$/.test(value.amountSun) ||
      typeof value.amountTrx !== 'string' || !/^(?:0|[1-9]\d{0,15})(?:\.\d{1,6})?$/.test(value.amountTrx)) throw invalid();
  integer(Number(value.amountSun), 1);
  const [whole, fraction = ''] = value.amountTrx.split('.');
  if (BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0')) !== BigInt(value.amountSun)) throw invalid();
  const energyQuantity = integer(value.energyQuantity);
  const bandwidthQuantity = value.bandwidthQuantity === undefined ? undefined : integer(value.bandwidthQuantity);
  if (!energyQuantity && !bandwidthQuantity) throw invalid();
  const expiresAt = value.expiresAt;
  if (typeof expiresAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(expiresAt) ||
      !Number.isFinite(Date.parse(expiresAt))) throw invalid();
  if (Date.parse(expiresAt) <= now) throw expired();
  return Object.freeze({
    purpose: kind, mode: 'tronix', wallet, orderId: value.orderId, paymentAddress: value.paymentAddress,
    amountSun: value.amountSun, amountTrx: value.amountTrx, energyQuantity, bandwidthQuantity, expiresAt,
  });
}

function parsePlan<K extends ContractRelayKind>(value: unknown, kind: K, wallet: string, intent: ContractRelayIntent,
  prices: UnitPrices, now = Date.now()): ContractRelayPlan<K> {
  if (!isObject(value) || value.kind !== kind || !isAddress(wallet) || value.wallet !== wallet ||
      typeof value.id !== 'string' || !planId.test(value.id) ||
      JSON.stringify(normalizeContractRelayIntent(kind, value.intent)) !== JSON.stringify(intent)) throw invalid();
  const expiresAt = integer(value.expiresAt, 1);
  if (expiresAt <= now) throw expired();
  if (expiresAt - now > MAX_PLAN_VALIDITY_MS) throw invalid();
  const energy = integer(value.energy);
  const bandwidth = integer(value.bandwidth, 1);
  const energyPriceSun = integer(value.energyPriceSun, 1);
  const bandwidthPriceSun = integer(value.bandwidthPriceSun, 1);
  if (energyPriceSun !== prices.energyPriceSun || bandwidthPriceSun !== prices.bandwidthPriceSun) throw invalid();
  const feeLimitSun = integer(value.feeLimitSun, 1);
  const estimatedBurnSun = integer(value.estimatedBurnSun);
  const burnBudgetSun = integer(value.burnBudgetSun);
  const rentalFallbackSun = value.rentalFallbackSun;
  const paymentBurnSun = integer(value.paymentBurnSun);
  const feeBudgetSun = integer(value.feeBudgetSun, 1);
  const quote = parseQuote(value.quote, kind, wallet, now);
  const rentalSun = quote ? Number(quote.amountSun) : 0;
  const maximumResourceValue = integer(energy * energyPriceSun + bandwidth * bandwidthPriceSun);
  const executionBudget = integer(feeBudgetSun - rentalSun - paymentBurnSun);
  const mixed = quote && quote.energyQuantity > 0 && (quote.bandwidthQuantity ?? 0) === 0;
  if (bandwidth > MAX_RELAY_BANDWIDTH || feeLimitSun > feeLimitCeiling[kind] || feeLimitSun > executionBudget ||
      burnBudgetSun > executionBudget || estimatedBurnSun > maximumResourceValue ||
      !isValidRentalFallback(rentalFallbackSun, rentalSun, quote?.bandwidthQuantity ? bandwidth * bandwidthPriceSun : 0,
        executionBudget - burnBudgetSun) ||
      (quote ? (mixed ? burnBudgetSun > bandwidth * bandwidthPriceSun : burnBudgetSun !== 0) ||
        rentalSun + paymentBurnSun + burnBudgetSun >= estimatedBurnSun
        : paymentBurnSun !== 0 || estimatedBurnSun > burnBudgetSun)) throw invalid();
  return Object.freeze({ id: value.id, kind, wallet, intent, expiresAt, quote, energy, bandwidth, energyPriceSun,
    bandwidthPriceSun, feeLimitSun, estimatedBurnSun, burnBudgetSun, paymentBurnSun, feeBudgetSun,
    ...(rentalFallbackSun === undefined ? {} : { rentalFallbackSun }) }) as ContractRelayPlan<K>;
}

export async function prepareContractRelay<K extends ContractRelayKind>(kind: K, wallet: string,
  intent: NoInfer<IntentByKind[K]>, prices: UnitPrices): Promise<ContractRelayPlan<K>> {
  const normalized = normalizeContractRelayIntent(kind, intent);
  if (!isAddress(wallet)) throw invalid();
  const reviewedPrices = { energyPriceSun: integer(prices.energyPriceSun, 1), bandwidthPriceSun: integer(prices.bandwidthPriceSun, 1) };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`${FOURTEEN_API_BASE_URL}/operation-relay/prepare`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ kind, wallet, intent: normalized, allowNetworkBandwidth: true, allowRentalFallback: true }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('Unable to calculate transaction fee. Please try again.');
    const body: unknown = await response.json();
    return parsePlan(isObject(body) && Object.hasOwn(body, 'plan') ? body.plan : body, kind, wallet, normalized, reviewedPrices);
  } finally { clearTimeout(timeout); }
}

/** Revalidate and snapshot the reviewed input before any drafting or signing. */
export function captureContractRelayPlan(plan: ContractRelayPlan, owner: string): ContractRelayPlan {
  const { kind, intent, energyPriceSun, bandwidthPriceSun } = plan;
  return parsePlan(plan, kind, owner, normalizeContractRelayIntent(kind, intent), { energyPriceSun, bandwidthPriceSun });
}

export function contractRelayFeeReview(plan: ContractRelayPlan): OperationFeeApproval {
  return {
    operationId: plan.id, wallet: plan.wallet, purpose: plan.kind, quote: plan.quote, contractRelayPlan: plan,
    feeSun: plan.quote ? Number(plan.quote.amountSun) + plan.paymentBurnSun + plan.burnBudgetSun : plan.estimatedBurnSun,
    maxFeeSun: plan.feeBudgetSun, burnEstimateSun: plan.estimatedBurnSun, paymentSun: plan.paymentBurnSun,
    rentalFallbackSun: plan.rentalFallbackSun,
  };
}
