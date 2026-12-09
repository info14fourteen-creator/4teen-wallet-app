import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '../privacy/async-storage';

import { getWalletPortfolio, walletPortfolioSnapshots } from '../services/wallet/portfolio';
import { invalidateWalletHistory } from './wallet-view';
import {
  buildWalletHomeVisibleTokensStorageKey,
  getActiveWallet,
  subscribeActiveWalletChange,
  type WalletKind,
} from '../services/wallet/storage';
import {
  FOURTEEN_CONTRACT,
  FOURTEEN_LOGO,
  getCustomTokenCatalog,
  TRX_LOGO,
  TRX_TOKEN_ID,
  USDT_CONTRACT,
} from '../services/tron/api';

export type FooterTickerItem = {
  id: string;
  symbol: string;
  balanceLabel: string;
  logoUri?: string;
};

type WalletSessionContextValue = {
  hasWallet: boolean;
  activeWalletKind: WalletKind | null;
  footerTickerItems: FooterTickerItem[];
  walletDataRefreshKey: number;
  walletChainRevisions: Readonly<Record<string, number>>;
  navigationIntroKey: number;
  chromeLoaderVisible: boolean;
  chromeHidden: boolean;
  setPendingWalletSelectionId: (walletId: string | null) => void;
  consumePendingWalletSelectionId: () => string | null;
  triggerWalletDataRefresh: (address?: string) => void;
  triggerNavigationIntro: () => void;
  consumeNavigationIntro: () => void;
  setChromeLoaderVisible: (visible: boolean) => void;
  setChromeHidden: (hidden: boolean) => void;
};

const WalletSessionContext = createContext<WalletSessionContextValue>({
  hasWallet: false,
  activeWalletKind: null,
  footerTickerItems: [],
  walletDataRefreshKey: 0,
  walletChainRevisions: {},
  navigationIntroKey: 0,
  chromeLoaderVisible: false,
  chromeHidden: false,
  setPendingWalletSelectionId: () => {},
  consumePendingWalletSelectionId: () => null,
  triggerWalletDataRefresh: () => {},
  triggerNavigationIntro: () => {},
  consumeNavigationIntro: () => {},
  setChromeLoaderVisible: () => {},
  setChromeHidden: () => {},
});

function formatTickerBalance(value: number) {
  const num = Number(value || 0);

  if (!Number.isFinite(num)) {
    return '0.00';
  }

  const abs = Math.abs(num);

  if (abs >= 1_000_000_000) {
    return `${(num / 1_000_000_000).toFixed(2)}b`;
  }

  if (abs >= 1_000_000) {
    return `${(num / 1_000_000).toFixed(2)}m`;
  }

  if (abs >= 1_000) {
    return `${(num / 1_000).toFixed(2)}k`;
  }

  return num.toFixed(2);
}

const DEFAULT_HOME_VISIBLE_TOKEN_IDS = [
  TRX_TOKEN_ID,
  FOURTEEN_CONTRACT,
  USDT_CONTRACT,
] as const;

function normalizeAssetTokenKey(input: { id?: string; symbol?: string }) {
  const id = String(input.id || '').trim();
  const symbol = String(input.symbol || '').trim().toUpperCase();

  if (id === TRX_TOKEN_ID || symbol === 'TRX') return TRX_TOKEN_ID;
  if (id === FOURTEEN_CONTRACT || symbol === '4TEEN') return FOURTEEN_CONTRACT;
  if (id === USDT_CONTRACT || symbol === 'USDT') return USDT_CONTRACT;

  return id;
}

export function WalletSessionProvider({ children }: { children: React.ReactNode }) {
  const [walletDataRefreshKey, setWalletDataRefreshKey] = useState(0);
  const [walletChainRevisions, setWalletChainRevisions] = useState<Readonly<Record<string, number>>>({});
  const [navigationIntroKey, setNavigationIntroKey] = useState(0);
  const [chromeLoaderVisible, setChromeLoaderVisible] = useState(false);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [session, setSession] = useState<{
    address: string;
    kind: WalletKind;
    visibleIds: string[];
    catalog: Awaited<ReturnType<typeof getCustomTokenCatalog>>;
  } | null>(null);
  const identityGeneration = useRef(0);
  const syncPending = useRef(false);
  const pendingWalletSelectionIdRef = useRef<string | null>(null);

  const triggerNavigationIntro = useCallback(() => {
    setNavigationIntroKey((current) => current + 1);
  }, []);

  const consumeNavigationIntro = useCallback(() => {
    return;
  }, []);

  const setPendingWalletSelectionId = useCallback((walletId: string | null) => {
    const next = String(walletId || '').trim();
    pendingWalletSelectionIdRef.current = next || null;
  }, []);

  const consumePendingWalletSelectionId = useCallback(() => {
    const nextValue = pendingWalletSelectionIdRef.current;
    pendingWalletSelectionIdRef.current = null;
    return nextValue;
  }, []);

  const syncWalletSession = useCallback(async () => {
    if (syncPending.current) return;
    const generation = identityGeneration.current;
    syncPending.current = true;
    try {
      const activeWallet = await getActiveWallet();
      if (generation !== identityGeneration.current) return;

      if (!activeWallet) {
        setSession(null);
        return;
      }

      void getWalletPortfolio(activeWallet.address).catch(() => {});
      const storageKey = buildWalletHomeVisibleTokensStorageKey(activeWallet.id);
      const [rawVisibleIds, customTokenCatalog] = await Promise.all([
        AsyncStorage.getItem(storageKey).catch(() => null),
        getCustomTokenCatalog(activeWallet.id).catch(() => []),
      ]);

      const savedVisibleIds = (() => {
        if (!rawVisibleIds) return [...DEFAULT_HOME_VISIBLE_TOKEN_IDS];

        try {
          const parsed = JSON.parse(rawVisibleIds);
          const next = Array.isArray(parsed)
            ? parsed.map((value) => String(value || '').trim()).filter(Boolean)
            : [];

          return next.length > 0 ? next : [...DEFAULT_HOME_VISIBLE_TOKEN_IDS];
        } catch {
          return [...DEFAULT_HOME_VISIBLE_TOKEN_IDS];
        }
      })();

      if (generation !== identityGeneration.current) return;
      setSession(current => {
        if (current?.address === activeWallet.address && current.kind === activeWallet.kind &&
            JSON.stringify(current.visibleIds) === JSON.stringify(savedVisibleIds) &&
            JSON.stringify(current.catalog) === JSON.stringify(customTokenCatalog)) return current;
        return { address: activeWallet.address, kind: activeWallet.kind, visibleIds: savedVisibleIds, catalog: customTokenCatalog };
      });
    } catch {
      // A storage read failure is not evidence that the current wallet disappeared.
    } finally {
      syncPending.current = false;
      if (generation !== identityGeneration.current && AppState.currentState === 'active') {
        void syncWalletSession();
      }
    }
  }, []);

  const getPortfolioSnapshot = useCallback(
    () => session ? walletPortfolioSnapshots.read(session.address) : undefined,
    [session?.address]
  );
  const portfolio = useSyncExternalStore(walletPortfolioSnapshots.subscribe, getPortfolioSnapshot, getPortfolioSnapshot);
  const footerTickerItems = useMemo(() => {
      if (!session) return [];
      const walletItem = { id: 'wallet', symbol: 'WALLET', balanceLabel: 'WALLET' };
      if (!portfolio) return [walletItem];
      const portfolioIndex = new Map(
        portfolio.assets.map((asset) => [normalizeAssetTokenKey(asset), asset] as const)
      );
      const customCatalogIndex = new Map(
        session.catalog.map((item) => [String(item.id || '').trim(), item] as const)
      );

      const visibleTickerItems = session.visibleIds
        .flatMap((tokenId): FooterTickerItem[] => {
          const asset = portfolioIndex.get(tokenId);
          const customItem = customCatalogIndex.get(tokenId);

          if (!asset && !customItem && !DEFAULT_HOME_VISIBLE_TOKEN_IDS.includes(tokenId as any)) {
            return [];
          }

          const fallbackLogo =
            tokenId === TRX_TOKEN_ID
              ? TRX_LOGO
              : tokenId === FOURTEEN_CONTRACT
                ? FOURTEEN_LOGO
                : customItem?.logo;
          const logoUri = asset?.logo || fallbackLogo;
          const item: FooterTickerItem = {
            id: tokenId,
            symbol: asset?.symbol || customItem?.abbr || customItem?.name || tokenId,
            balanceLabel: formatTickerBalance(asset?.amount ?? 0),
          };

          if (logoUri) {
            item.logoUri = logoUri;
          }

          return [item];
        });

      return [walletItem, ...visibleTickerItems];
  }, [portfolio, session]);

  const triggerWalletDataRefresh = useCallback((address?: string) => {
    if (typeof address === 'string' && address.trim()) {
      invalidateWalletHistory(address);
      setWalletChainRevisions(previous => ({ ...previous, [address]: (previous[address] ?? 0) + 1 }));
      void getWalletPortfolio(address, { force: true }).catch(() => {});
      return;
    }
    setWalletDataRefreshKey((current) => current + 1);
    void syncWalletSession();
  }, [syncWalletSession]);

  useEffect(() => {
    void syncWalletSession();

    const unsubscribeActiveWallet = subscribeActiveWalletChange(() => {
      identityGeneration.current++;
      triggerWalletDataRefresh();
    });

    const intervalId = setInterval(() => {
      if (AppState.currentState === 'active') void syncWalletSession();
    }, 3000);

    const appStateSubscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void syncWalletSession();
      }
    });

    return () => {
      unsubscribeActiveWallet();
      clearInterval(intervalId);
      appStateSubscription.remove();
    };
  }, [syncWalletSession, triggerWalletDataRefresh]);

  const value = useMemo<WalletSessionContextValue>(() => {
    return {
      hasWallet: Boolean(session),
      activeWalletKind: session?.kind ?? null,
      footerTickerItems,
      walletDataRefreshKey,
      walletChainRevisions,
      navigationIntroKey,
      chromeLoaderVisible,
      chromeHidden,
      setPendingWalletSelectionId,
      consumePendingWalletSelectionId,
      triggerWalletDataRefresh,
      triggerNavigationIntro,
      consumeNavigationIntro,
      setChromeLoaderVisible,
      setChromeHidden,
    };
  }, [
    chromeHidden,
    chromeLoaderVisible,
    consumeNavigationIntro,
    consumePendingWalletSelectionId,
    footerTickerItems,
    session,
    walletDataRefreshKey,
    walletChainRevisions,
    navigationIntroKey,
    setPendingWalletSelectionId,
    setChromeHidden,
    triggerWalletDataRefresh,
    triggerNavigationIntro,
  ]);

  return (
    <WalletSessionContext.Provider value={value}>
      {children}
    </WalletSessionContext.Provider>
  );
}

export function useWalletSession() {
  return useContext(WalletSessionContext);
}
