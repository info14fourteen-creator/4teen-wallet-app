export function assertFreshContractResources(expectedWallet: string, review: {
  wallet: { address: string };
  resources: { energyShortfall: number; bandwidthShortfall: number; estimatedBurnSun?: number };
  trxCoverage?: { canCoverBurn: boolean };
}, options?: { allowBurnFallback?: boolean; maxNetworkBurnSun?: number }): void {
  if (!expectedWallet || review.wallet.address !== expectedWallet) {
    throw new Error('Active wallet changed. Reopen the transaction.');
  }
  const { energyShortfall, bandwidthShortfall } = review.resources;
  if (!Number.isFinite(energyShortfall) || !Number.isFinite(bandwidthShortfall) ||
      energyShortfall < 0 || bandwidthShortfall < 0) {
    throw new Error('Resources are not ready. The transaction has not been sent.');
  }
  if (energyShortfall > 0 || bandwidthShortfall > 0) {
    if (!options?.allowBurnFallback) {
      throw new Error('Resources are not ready. The transaction has not been sent.');
    }
    if (review.trxCoverage?.canCoverBurn !== true) {
      throw new Error('Not enough TRX for this transaction. It has not been sent.');
    }
    if (!Number.isSafeInteger(options.maxNetworkBurnSun) || (options.maxNetworkBurnSun ?? 0) < 0 ||
        !Number.isSafeInteger(review.resources.estimatedBurnSun) ||
        (review.resources.estimatedBurnSun ?? Infinity) > (options.maxNetworkBurnSun ?? -1)) {
      throw new Error('Network fee changed. Review the transaction again.');
    }
  }
  if (review.trxCoverage?.canCoverBurn === false) {
    throw new Error('Not enough TRX for this transaction. It has not been sent.');
  }
}

export function assertFreshMultiActionResources(expectedWallet: string, actualWallet: string, steps: {
  estimatedEnergy: number;
  estimatedBandwidth: number;
  availableEnergy: number;
  availableBandwidth: number;
}[]): void {
  if (!steps.length || steps.some(step => Object.values(step).some(value =>
    !Number.isFinite(value) || value < 0
  ))) {
    throw new Error('Resources are not ready. The transaction has not been sent.');
  }
  const estimatedEnergy = steps.reduce((total, step) => total + step.estimatedEnergy, 0);
  const estimatedBandwidth = steps.reduce((total, step) => total + step.estimatedBandwidth, 0);
  const availableEnergy = Math.min(...steps.map(step => step.availableEnergy));
  const availableBandwidth = Math.min(...steps.map(step => step.availableBandwidth));
  assertFreshContractResources(expectedWallet, {
    wallet: { address: actualWallet },
    resources: {
      energyShortfall: Math.max(0, estimatedEnergy - availableEnergy),
      bandwidthShortfall: Math.max(0, estimatedBandwidth - availableBandwidth),
    },
  });
}

export async function assertLiveContractResources(expectedWallet: string, review: {
  wallet: { address: string };
  resources: { estimatedEnergy: number; estimatedBandwidth: number; energyShortfall: number; bandwidthShortfall: number; estimatedBurnSun?: number };
  trxCoverage?: { canCoverBurn: boolean };
}, readResources: (wallet: string, options: { force: boolean; strict: boolean }) => Promise<{
  energyLimit: number; energyUsed: number; bandwidthLimit: number; bandwidthUsed: number;
}>, options?: { allowBurnFallback?: boolean; maxNetworkBurnSun?: number }): Promise<void> {
  if (!expectedWallet || review.wallet.address !== expectedWallet) {
    throw new Error('Active wallet changed. Reopen the transaction.');
  }
  const live = await readResources(expectedWallet, { force: true, strict: true });
  const energyAvailable = live.energyLimit - live.energyUsed;
  const bandwidthAvailable = live.bandwidthLimit - live.bandwidthUsed;
  const estimatedEnergy = review.resources.estimatedEnergy;
  const estimatedBandwidth = review.resources.estimatedBandwidth;
  if ([energyAvailable, bandwidthAvailable, estimatedEnergy, estimatedBandwidth].some(value =>
    !Number.isFinite(value) || value < 0
  )) {
    throw new Error('Resources are not ready. The transaction has not been sent.');
  }
  assertFreshContractResources(expectedWallet, {
    wallet: review.wallet,
    resources: {
      energyShortfall: Math.max(0, estimatedEnergy - energyAvailable),
      bandwidthShortfall: Math.max(0, estimatedBandwidth - bandwidthAvailable),
      estimatedBurnSun: review.resources.estimatedBurnSun,
    },
    trxCoverage: review.trxCoverage,
  }, options);
}

export async function assertLiveMultiActionResources(expectedWallet: string, actualWallet: string, steps: {
  estimatedEnergy: number; estimatedBandwidth: number;
}[], readResources: (wallet: string, options: { force: boolean; strict: boolean }) => Promise<{
  energyLimit: number; energyUsed: number; bandwidthLimit: number; bandwidthUsed: number;
}>): Promise<void> {
  if (!expectedWallet || expectedWallet !== actualWallet) {
    throw new Error('Active wallet changed. Reopen the transaction.');
  }
  const live = await readResources(expectedWallet, { force: true, strict: true });
  assertFreshMultiActionResources(expectedWallet, actualWallet, steps.map(step => ({
    ...step,
    availableEnergy: live.energyLimit - live.energyUsed,
    availableBandwidth: live.bandwidthLimit - live.bandwidthUsed,
  })));
}
