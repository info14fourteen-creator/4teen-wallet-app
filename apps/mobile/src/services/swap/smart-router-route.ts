const SUPPORTED_POOL_VERSIONS = new Set([
  'v1', 'v2', 'v3', 'usdt20psm', 'usdd202pool', '2pooltusdusdt',
  'usdc2pooltusdusdt', 'usdd2pooltusdusdt', 'usdj2pooltusdusdt',
  'oldusdcpool', 'old3pool',
]);

export function isSmartRouterRouteExecutable(poolVersions: string[], tokenCount: number): boolean {
  return tokenCount >= 2 && poolVersions.length === tokenCount - 1 &&
    poolVersions.every((version) => SUPPORTED_POOL_VERSIONS.has(version.toLowerCase()));
}
