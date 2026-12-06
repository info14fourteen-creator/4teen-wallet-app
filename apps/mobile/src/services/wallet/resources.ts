import { TronWeb } from 'tronweb';

import { translateNow } from '../../i18n';
import type { WalletAccountResources } from '../tron/api';
import { bandwidthCost, signedTransactionBandwidth, simulateContractEnergy } from './tron-fee';

const RESOURCE_PRICING_CACHE_TTL_MS = 2 * 60 * 1000;

export type ResourceUnitPricing = {
  energySun: number;
  bandwidthSun: number;
  maxContractFeeSun?: number;
  activation?: { bandwidthRate: number; creationSun: number; bandwidthSun: number };
};

export type ContractCallResourceEstimate = {
  available: WalletAccountResources;
  estimatedEnergy: number;
  estimatedBandwidth: number;
  energyShortfall: number;
  bandwidthShortfall: number;
  estimatedBurnSun: number;
  energyPriceSun: number;
  bandwidthPriceSun: number;
  recommendedFeeLimitSun: number;
};

type ContractCallParameter = {
  type: string;
  value: unknown;
};

let resourceUnitPricingCache:
  | {
      value: ResourceUnitPricing;
      expiresAt: number;
    }
  | null = null;

export function clearWalletResourcePricingCache(): void {
  resourceUnitPricingCache = null;
}

export function normalizeResourceAmount(value: unknown): number {
  const num = typeof value === 'bigint' ? Number(value) : Number(value ?? 0);

  if (!Number.isFinite(num) || Math.abs(num) < 1) {
    return 0;
  }

  return Math.max(0, Math.floor(num));
}

export function normalizeSunAmount(value: unknown): number {
  const num = typeof value === 'bigint' ? Number(value) : Number(value ?? 0);

  if (!Number.isFinite(num) || Math.abs(num) < 1) {
    return 0;
  }

  return Math.max(0, Math.floor(num));
}

export function getResourceShortfall(required: unknown, available: unknown): number {
  return Math.max(0, normalizeResourceAmount(required) - normalizeResourceAmount(available));
}

export function getResourceBurnSun(input: {
  energyShortfall?: unknown;
  bandwidthShortfall?: unknown;
  energyPriceSun?: unknown;
  bandwidthPriceSun?: unknown;
}): number {
  const energy = normalizeResourceAmount(input.energyShortfall);
  const bandwidth = normalizeResourceAmount(input.bandwidthShortfall);
  const energyPrice = normalizeSunAmount(input.energyPriceSun);
  const bandwidthPrice = normalizeSunAmount(input.bandwidthPriceSun);

  return normalizeSunAmount(energy * energyPrice + bandwidth * bandwidthPrice);
}

export function clampResourcePercent(value: unknown): number {
  const num = Number(value ?? 0);

  if (!Number.isFinite(num) || Math.abs(num) < 0.01) {
    return 0;
  }

  return Math.max(0, Math.min(100, num));
}

export function formatResourceAmount(value: unknown): string {
  const safe = normalizeResourceAmount(value);

  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(1).replace(/\.0$/, '')}m`;
  }

  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  }

  return String(safe);
}

export function formatTrxFromSunAmount(value: unknown): string {
  const sun = normalizeSunAmount(value);
  const trx = sun / 1_000_000;

  if (trx <= 0) {
    return '0';
  }

  return trx.toFixed(trx >= 1 ? 3 : 6).replace(/\.?0+$/, '') || '0';
}

export function formatTrxFromSunAmountFixed(value: unknown, digits = 2): string {
  const trx = normalizeSunAmount(value) / 1_000_000;
  return trx.toFixed(digits);
}

export async function getResourceUnitPricing(tronWeb: TronWeb): Promise<ResourceUnitPricing> {
  const now = Date.now();
  if (resourceUnitPricingCache && resourceUnitPricingCache.expiresAt > now) return resourceUnitPricingCache.value;
  const parameters = await tronWeb.trx.getChainParameters();
  const read = (key: string) => Number(parameters.find(item => item.key === key)?.value);
  const energySun = read('getEnergyFee');
  const bandwidthSun = read('getTransactionFee');
  const maxContractFeeSun = read('getMaxFeeLimit');
  if (![energySun, bandwidthSun].every(price => Number.isSafeInteger(price) && price > 0)) {
    throw new Error(translateNow('TRON network fees are unavailable. Try again.'));
  }
  const activation = {
    bandwidthRate: read('getCreateNewAccountBandwidthRate'),
    creationSun: read('getCreateNewAccountFeeInSystemContract'),
    bandwidthSun: read('getCreateAccountFee'),
  };
  const value = { energySun, bandwidthSun,
    maxContractFeeSun: Number.isSafeInteger(maxContractFeeSun) && maxContractFeeSun > 0 ? maxContractFeeSun : undefined,
    activation: Object.values(activation).every(price => Number.isSafeInteger(price) && price > 0) ? activation : undefined };
  resourceUnitPricingCache = { value, expiresAt: now + RESOURCE_PRICING_CACHE_TTL_MS };
  return value;
}

export async function readLiveResources(tronWeb: TronWeb, address: string): Promise<WalletAccountResources> {
  const resources = await tronWeb.trx.getAccountResources(address);
  return {
    address,
    energyLimit: normalizeResourceAmount(resources.EnergyLimit),
    energyUsed: normalizeResourceAmount(resources.EnergyUsed),
    bandwidthLimit: normalizeResourceAmount(resources.freeNetLimit) + normalizeResourceAmount(resources.NetLimit),
    bandwidthUsed: normalizeResourceAmount(resources.freeNetUsed) + normalizeResourceAmount(resources.NetUsed),
    bandwidthFreeAvailable: getResourceShortfall(resources.freeNetLimit, resources.freeNetUsed),
    bandwidthStakedAvailable: getResourceShortfall(resources.NetLimit, resources.NetUsed),
  };
}

export async function nativeTransferBandwidthCost(tronWeb: TronWeb, recipient: string,
  estimatedBandwidth: number, available: WalletAccountResources, pricing: ResourceUnitPricing) {
  const account = await tronWeb.trx.getUnconfirmedAccount(recipient);
  const activation = account.address ? undefined : pricing.activation;
  if (!account.address && !activation) throw new Error(translateNow('TRON network fees are unavailable. Try again.'));
  return bandwidthCost(estimatedBandwidth, available, pricing.bandwidthSun, activation);
}

export function getAvailableResource(
  resource: WalletAccountResources,
  kind: 'energy' | 'bandwidth'
) {
  if (kind === 'energy') {
    return getResourceShortfall(resource.energyLimit, resource.energyUsed);
  }

  return Math.max(resource.bandwidthFreeAvailable ?? 0, resource.bandwidthStakedAvailable ?? 0);
}

export function estimateSignedTransactionBandwidth(unsignedTx: any, signedTx?: any) {
  return signedTransactionBandwidth(unsignedTx?.raw_data_hex, signedTx?.signature);
}

export async function estimateContractCallResources(input: {
  tronWeb: TronWeb;
  ownerAddress: string;
  contractAddress: string;
  functionSelector: string;
  parameters?: ContractCallParameter[];
  callValue?: number;
  feeLimitSun: number;
  maxFeeLimitSun?: number;
}): Promise<ContractCallResourceEstimate> {
  const parameters = input.parameters ?? [];
  const callValue = normalizeSunAmount(input.callValue);
  const feeLimitSun = Math.max(1_000_000, normalizeSunAmount(input.feeLimitSun));
  const maxFeeLimitSun = Math.max(
    feeLimitSun,
    normalizeSunAmount(input.maxFeeLimitSun || feeLimitSun)
  );

  const [available, pricing, triggerResult, estimatedEnergy] = await Promise.all([
    readLiveResources(input.tronWeb, input.ownerAddress),
    getResourceUnitPricing(input.tronWeb),
    input.tronWeb.transactionBuilder.triggerSmartContract(
      input.contractAddress,
      input.functionSelector,
      {
        feeLimit: feeLimitSun,
        callValue,
      },
      parameters,
      input.ownerAddress
    ),
    simulateContractEnergy({ ...input, parameters, callValue }),
  ]);

  const unsignedTx = triggerResult.transaction;

  if (!triggerResult.result?.result || !unsignedTx) {
    throw new Error(translateNow('Failed to build contract transaction for resource estimate.'));
  }

  const estimatedBandwidth = estimateSignedTransactionBandwidth(unsignedTx);
  const energyShortfall = getResourceShortfall(estimatedEnergy, getAvailableResource(available, 'energy'));
  const { shortfall: bandwidthShortfall, burnSun: bandwidthBurnSun } =
    bandwidthCost(estimatedBandwidth, available, pricing.bandwidthSun);
  const estimatedBurnSun = energyShortfall * pricing.energySun + bandwidthBurnSun;
  const recommendedFeeLimitSun = Math.max(
    1_000_000,
    Math.min(maxFeeLimitSun, Math.ceil(Math.max(estimatedEnergy * pricing.energySun, 1_000_000) * 1.15))
  );

  return {
    available,
    estimatedEnergy,
    estimatedBandwidth,
    energyShortfall,
    bandwidthShortfall,
    estimatedBurnSun,
    energyPriceSun: pricing.energySun,
    bandwidthPriceSun: pricing.bandwidthSun,
    recommendedFeeLimitSun,
  };
}
