import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { getWalletHistoryPage, getTokenHistoryPage, type TokenHistoryItem, type WalletHistoryItem } from '../services/tron/api';
import { createWalletHistoryStore } from '../services/wallet/wallet-view-refresh';
import { buildWalletPortfolioAggregate, walletPortfolioSnapshots, type WalletPortfolioAggregate } from '../services/wallet/portfolio';
import { getCachedDisplayCurrency } from '../settings/display-currency';
import { isLocalDeletionInProgress } from '../privacy/deletion-barrier';

const history = createWalletHistoryStore<WalletHistoryItem>();
const tokenHistory = createWalletHistoryStore<TokenHistoryItem>();
const revisions = new Map<string, number>();
const tokenHistoryKeys = new Map<string, Set<string>>();
const current = (address: string) => revisions.get(address) ?? 0;
const keyFor = (address: string, tokenId: string) => JSON.stringify([address, tokenId]);

export function invalidateWalletHistory(address: string) {
  revisions.set(address, current(address) + 1);
  history.invalidate(address);
  for (const key of tokenHistoryKeys.get(address) ?? []) tokenHistory.invalidate(key);
}

export function clearSharedWalletHistory() {
  history.clear();
  tokenHistory.clear();
  tokenHistoryKeys.clear();
}

export function useWalletPortfolioSnapshot(address?: string | null) {
  const read = useCallback(() => address ? walletPortfolioSnapshots.read(address) : undefined, [address]);
  return useSyncExternalStore(walletPortfolioSnapshots.subscribe, read, read);
}

// Read the store once per publication, not one independent request per wallet picker row.
export function useWalletPortfolioIndex() {
  return useSyncExternalStore(walletPortfolioSnapshots.subscribe, walletPortfolioSnapshots.index, walletPortfolioSnapshots.index);
}

export function useLiveWalletAggregate(source: WalletPortfolioAggregate | null) {
  const index = useWalletPortfolioIndex();
  const currency = getCachedDisplayCurrency();
  return useMemo(() => source ? buildWalletPortfolioAggregate(source.items.map(item => ({
    ...item, portfolio: index.get(item.wallet.address) ?? item.portfolio,
  })), currency) : null, [currency, index, source]);
}

export function useWalletHistorySnapshot(address?: string | null) {
  const read = useCallback(() => address ? history.read(address) : undefined, [address]);
  return useSyncExternalStore(history.subscribe, read, read);
}

export async function loadSharedWalletHistory(address: string, options?: { force?: boolean; more?: boolean }) {
  const cached = history.read(address);
  if (isLocalDeletionInProgress()) return undefined;
  const revision = current(address);
  const needsRefresh = history.applied(address) !== revision;
  if (options?.more && !needsRefresh && cached?.nextFingerprint) {
    const fingerprint = cached.nextFingerprint;
    return history.more(address, fingerprint,
      () => getWalletHistoryPage(address, { limit: 20, fingerprint, requireFresh: true }));
  }
  if (cached && !options?.force && !needsRefresh) return cached;
  const force = Boolean(options?.force || (needsRefresh && revision > 0));
  return history.refresh(address, revision, () => getWalletHistoryPage(address, { limit: 20, force, requireFresh: true }));
}

export function useTokenHistorySnapshot(address: string | undefined, tokenId: string) {
  const read = useCallback(() => address && tokenId ? tokenHistory.read(keyFor(address, tokenId)) : undefined,
    [address, tokenId]);
  return useSyncExternalStore(tokenHistory.subscribe, read, read);
}

export async function loadSharedTokenHistory(address: string, tokenId: string, decimals: number, options?: { force?: boolean; more?: boolean }) {
  if (isLocalDeletionInProgress()) return undefined;
  const key = keyFor(address, tokenId);
  if (!tokenHistoryKeys.has(address)) tokenHistoryKeys.set(address, new Set());
  tokenHistoryKeys.get(address)!.add(key);
  const cached = tokenHistory.read(key);
  const revision = current(address);
  const needsRefresh = tokenHistory.applied(key) !== revision;
  if (options?.more && !needsRefresh && cached?.nextFingerprint) {
    const fingerprint = cached.nextFingerprint;
    return tokenHistory.more(key, fingerprint, () => getTokenHistoryPage(address, tokenId, decimals, fingerprint, true));
  }
  if (cached && !options?.force && !needsRefresh) return cached;
  return tokenHistory.refresh(key, revision, () => getTokenHistoryPage(address, tokenId, decimals, undefined, true));
}
