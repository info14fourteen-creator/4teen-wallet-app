import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useI18n } from '../i18n';
import { listWallets, type WalletMeta } from '../services/wallet/storage';
import { isLocalDeletionInProgress } from '../privacy/deletion-barrier';
import { useWalletSession } from '../wallet/wallet-session';
import {
  incomingPushClientEnabled, invalidateIncomingPushDeviceToken, registerOutgoingPush,
  startOrRefreshIncomingPush, syncIncomingPushFeed,
} from './incoming-push-subscription';
import { setOutgoingPushRegistration } from '../services/wallet/recorded-transfer';
import { createPushWalletLane } from './incoming-push-feed';

export function useIncomingPush(enabled: boolean) {
  const { language, t } = useI18n();
  const { triggerWalletDataRefresh } = useWalletSession();
  const latest = useRef({ language, t });
  latest.current = { language, t };
  const renewForLocale = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!incomingPushClientEnabled || !enabled) return;
    const unregisterOutgoing = setOutgoingPushRegistration(registerOutgoingPush);
    let live = true, discovering = false, revision = 0;
    let pullRequested = false, renewRequested = false;
    let activity = new AbortController();
    const allowed = () => live && AppState.currentState === 'active' && !isLocalDeletionInProgress();
    const feed = createPushWalletLane<WalletMeta>(3, async (wallet, guard) => {
      const imported = await syncIncomingPushFeed(wallet.address, latest.current.t, guard, activity.signal);
      if (imported && guard()) triggerWalletDataRefresh(wallet.address);
    });
    const renewal = createPushWalletLane<WalletMeta>(2, (wallet, guard) => {
      const locale = latest.current.language;
      return startOrRefreshIncomingPush(wallet, locale, false, () => guard() && latest.current.language === locale);
    });
    function discover() {
      if (!allowed() || discovering || (!pullRequested && !renewRequested)) return;
      discovering = true;
      const snapshot = revision;
      const guard = () => allowed() && revision === snapshot;
      void listWallets().then(wallets => {
        if (!guard()) return;
        const byAddress = new Map<string, WalletMeta>();
        for (const wallet of wallets) {
          if (wallet.address && wallet.kind !== 'watch-only' && !byAddress.has(wallet.address)) byAddress.set(wallet.address, wallet);
        }
        const roster = [...byAddress.values()];
        if (pullRequested) feed.schedule(roster, guard);
        if (renewRequested) renewal.schedule(roster, guard);
        pullRequested = renewRequested = false;
      }).catch(() => {
        if (guard()) pullRequested = renewRequested = false;
      }).finally(() => {
        discovering = false;
        discover();
      });
    }
    const wake = (pull: boolean, renew: boolean) => {
      if (!allowed()) return;
      pullRequested ||= pull;
      renewRequested ||= renew;
      discover();
    };
    renewForLocale.current = () => wake(false, true);
    let remove: (() => void) | undefined;
    void import('expo-notifications').then(sdk => {
      if (!live) return;
      // Native payloads are wake hints only; import only the authenticated feeds.
      const push = sdk.addNotificationReceivedListener(() => wake(true, false));
      const opened = sdk.addNotificationResponseReceivedListener(() => wake(true, false));
      const rotation = sdk.addPushTokenListener(native => {
        if (invalidateIncomingPushDeviceToken(native)) wake(false, true);
      });
      remove = () => { push.remove(); opened.remove(); rotation.remove(); };
    }).catch(() => {});
    const state = AppState.addEventListener('change', next => {
      if (next === 'active') wake(true, true);
      else {
        revision++;
        activity.abort();
        activity = new AbortController();
        pullRequested = renewRequested = false;
        feed.clear();
        renewal.clear();
      }
    });
    const timer = setInterval(() => wake(true, true), 45_000);
    wake(true, true);
    return () => {
      live = false;
      activity.abort();
      renewForLocale.current = undefined;
      feed.clear();
      renewal.clear();
      unregisterOutgoing();
      remove?.();
      state.remove();
      clearInterval(timer);
    };
  }, [enabled, triggerWalletDataRefresh]);
  useEffect(() => { renewForLocale.current?.(); }, [language]);
}
