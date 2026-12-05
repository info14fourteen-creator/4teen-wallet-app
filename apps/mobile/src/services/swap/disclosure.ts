export const SUNIO_UNIVERSAL_ROUTER_ADDRESS = 'TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4';
export const SUNIO_SMART_ROUTER_ADDRESS = SUNIO_UNIVERSAL_ROUTER_ADDRESS;

export function buildSunioRouterExplorerUrl(): string {
  return `https://tronscan.org/#/contract/${SUNIO_SMART_ROUTER_ADDRESS}/code`;
}

export function getSunioSwapDisclosure() {
  return {
    providerName: 'SUN.io',
    providerRoleKey: 'SUN.io is an independent third-party decentralized protocol.',
    custodyKey:
      '4TEEN does not operate SUN.io, act as your counterparty, or take custody of your assets.',
    signatureKey: 'You review and sign every blockchain transaction with your own wallet.',
    routerAddress: SUNIO_SMART_ROUTER_ADDRESS,
    routerExplorerUrl: buildSunioRouterExplorerUrl(),
  } as const;
}
