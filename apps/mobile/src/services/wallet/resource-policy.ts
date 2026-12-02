export type WalletResourceRoute = 'own' | 'rent' | 'burn' | 'block';

export function chooseWalletResourceRoute(input: {
  energyShortfall: number;
  bandwidthShortfall: number;
  quoteKind: 'ready' | 'outage' | 'blocked';
  canCoverBurn: boolean;
  pendingRental?: boolean;
}): WalletResourceRoute {
  if (![input.energyShortfall, input.bandwidthShortfall].every(value =>
    Number.isFinite(value) && value >= 0
  )) return 'block';
  if (input.energyShortfall === 0 && input.bandwidthShortfall === 0) return 'own';
  if (input.quoteKind === 'ready') return 'rent';
  if (input.quoteKind === 'outage' && !input.pendingRental && input.canCoverBurn) return 'burn';
  return 'block';
}
