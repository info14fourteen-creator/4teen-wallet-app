import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useI18n } from '../i18n';
import { useWalletSession } from '../wallet/wallet-session';
import { listWallets } from '../services/wallet/storage';
import { pendingDebits } from '../services/wallet/pending-debit';
import { clearWalletRuntimeCaches } from '../services/tron/api';
import { clearRelaySwap, getActiveRelaySwap, getRelaySwapStatus, retainPaidRelay } from '../services/swap/relay-client';
import storage from '../privacy/async-storage';
import { useNotice } from './notice-provider';

export function useSwapRelayMonitor(enabled: boolean) {
  const { t } = useI18n();
  const { triggerWalletDataRefresh } = useWalletSession();
  const notice = useNotice();
  useEffect(() => {
    if (!enabled) return;
    let live = true, running = false;
    const active = () => live && AppState.currentState === 'active';
    async function scan() {
      if (!active() || running) return;
      running = true;
      try {
        for (const wallet of await listWallets()) {
          if (!active()) return;
          const job = await getActiveRelaySwap(wallet.address);
          if (!job) continue;
          const status = await getRelaySwapStatus(wallet.address, job);
          if (!active() || !status || status.state === 'pending') continue;
          if ((await getActiveRelaySwap(wallet.address))?.id !== job.id) continue;
          const noticeKey = `swap-relay-notified:v1:${wallet.address}:${job.id}`;
          clearWalletRuntimeCaches(wallet.address);
          triggerWalletDataRefresh(wallet.address);
          const confirmed = status.state === 'confirmed';
          pendingDebits.settleReceipt(wallet.address, 'swap', job.txId, confirmed ? 'confirmed' : 'failed');
          if (!confirmed && !await storage.getItem(noticeKey)) {
            if (!active()) continue;
            const operation = t('Operation: Swap');
            notice.showOperationResult(job.txId, 'error', t(status.state === 'failed' && status.stage === 'swap'
              ? '{{operation}} failed on TRON.' : '{{operation}} was not sent. Check the original rental order.', { operation }), wallet.address);
            await storage.setItem(noticeKey, 'yes');
          }
          if (retainPaidRelay(job, status)) {
            if (status.state === 'failed' && status.stage === 'swap' || !status.paymentTxId) continue;
            const { recoverPaidRelaySwap } = await import('../services/swap/sunio');
            const adopted = await recoverPaidRelaySwap(wallet.address, job, status.paymentTxId).then(() => true, () => false);
            if (!adopted) continue;
          }
          await clearRelaySwap(wallet.address, job);
        }
      } catch { /* Unreadable job/transport is not an outcome. */ }
      finally { running = false; }
    }
    const timer = setInterval(() => void scan(), 4500);
    const sub = AppState.addEventListener('change', next => { if (next === 'active') void scan(); });
    void scan();
    return () => { live = false; clearInterval(timer); sub.remove(); };
  }, [enabled, notice, t, triggerWalletDataRefresh]);
}
