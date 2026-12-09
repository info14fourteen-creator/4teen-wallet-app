import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useI18n } from '../i18n';
import { getActiveWallet, subscribeActiveWalletChange } from '../services/wallet/storage';
import { isLocalDeletionInProgress } from '../privacy/deletion-barrier';
import { useWalletSession } from '../wallet/wallet-session';
import { incomingPushClientEnabled, registerOutgoingPush, startOrRefreshIncomingPush, syncIncomingPushFeed } from './incoming-push-subscription';
import { setOutgoingPushRegistration } from '../services/wallet/recorded-transfer';

export function useIncomingPush(enabled: boolean) {
  const { language, t } = useI18n();
  const { triggerWalletDataRefresh } = useWalletSession();
  const latest = useRef({ language, t });
  latest.current = { language, t };
  useEffect(() => {
    if (!incomingPushClientEnabled || !enabled) return;
    const unregisterOutgoing = setOutgoingPushRegistration(registerOutgoingPush);
    let live = true, running = false, revision = 0, wakeAgain = false;
    const allowed = () => live && AppState.currentState === 'active' && !isLocalDeletionInProgress();
    function wake(force = false) {
      if (!allowed()) return;
      if (running) { if (force) wakeAgain = true; return; }
      running = true;
      const snapshot = revision;
      const guard = () => allowed() && revision === snapshot;
      void (async () => {
        const wallet = await getActiveWallet();
        if (!wallet || !guard()) return;
        await startOrRefreshIncomingPush(wallet, latest.current.language, false, guard, force).catch(() => false);
        if (!guard()) return;
        if (await syncIncomingPushFeed(wallet.address, latest.current.t, guard) && guard()) {
          triggerWalletDataRefresh(wallet.address);
        }
      })().catch(() => {}).finally(() => {
        running = false;
        if (wakeAgain) { wakeAgain = false; wake(true); }
      });
    }
    let remove: (() => void) | undefined;
    void import('expo-notifications').then(sdk => {
      if (!live) return;
      const push = sdk.addNotificationReceivedListener(() => wake());
      const rotation = sdk.addPushTokenListener(() => wake(true));
      remove = () => { push.remove(); rotation.remove(); };
    }).catch(() => {});
    const state = AppState.addEventListener('change', next => {
      if (next === 'active') wake(true); else revision++;
    });
    const wallet = subscribeActiveWalletChange(() => { revision++; wake(true); });
    const timer = setInterval(wake, 45_000);
    wake();
    return () => { live = false; unregisterOutgoing(); remove?.(); state.remove(); wallet(); clearInterval(timer); };
  }, [enabled, triggerWalletDataRefresh]);
}
