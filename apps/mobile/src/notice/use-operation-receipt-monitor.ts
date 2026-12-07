import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useNotice } from './notice-provider';
import { useI18n } from '../i18n';
import { isLocalDeletionInProgress } from '../privacy/deletion-barrier';
import storage from '../privacy/async-storage';
import { readSolidTransferReceipt } from '../services/wallet/send';
import { getPendingEnergyRentalQuote, readRecordedRental, recoverRecordedRentalOnReturn, RentalDeliveryFailedError } from '../services/energy-resale';
import { clearWalletRuntimeCaches } from '../services/tron/api';
import { listWallets } from '../services/wallet/storage';
import { isExecutingContract } from '../services/wallet/operation-ledger';
import { getRecordedTransfer, isRecordedTransferActive } from '../services/wallet/recorded-transfer';
import { isApprovedOperationActive } from '../services/wallet/approved-operation';
import { finalReceiptTarget, getFinalReceiptOutcome, operationLabels, operationPurposes } from '../services/wallet/operation-receipts';
import { useWalletSession } from '../wallet/wallet-session';

const screenForPurpose = {
  send_transfer: '/send-confirm', direct_buy: '/buy-confirm', swap: '/swap-confirm',
  ambassador_registration: '/ambassador-confirm', ambassador_withdraw: '/ambassador-withdraw-confirm',
  liquidity_execute: '/liquidity-confirm',
} as const;

const journalPrefix = 'recorded-transfer:v1:';
// Watches signed transactions and may re-register proof of an already signed
// rental payment. Does not read private keys, sign or broadcast anything.
export function useOperationReceiptMonitor(enabled: boolean, pathname: string) {
  const { t } = useI18n();
  const notice = useNotice();
  const { triggerWalletDataRefresh } = useWalletSession();
  const path = useRef(pathname);
  path.current = pathname;

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let running = false;
    const allowed = () => live && AppState.currentState === 'active' &&
      path.current !== '/unlock' && !isLocalDeletionInProgress();
    async function check() {
      if (!allowed() || running) return;
      running = true;
      try {
        const all = (await storage.getAllKeys()).filter(key => key.startsWith(journalPrefix)).map(key => key.slice(journalPrefix.length));
        if (!all.length) return;
        const wallets = (await listWallets()).filter(wallet => wallet.kind !== 'watch-only');
        for (const wallet of wallets) {
          if (!allowed() || isExecutingContract(wallet.address)) continue;
          for (const journal of all) {
            if (journal !== `send:${wallet.address}` && !journal.startsWith(`operation:${wallet.address}:`)) continue;
            if (isRecordedTransferActive(journal)) continue;
            const saved = await getRecordedTransfer(journal).catch(() => null);
            if (!saved) continue;
            const target = finalReceiptTarget(wallet.address, journal, saved.identity, saved.txId);
            if (!target || isApprovedOperationActive(wallet.address, target.purpose)) continue;
            // BUY and Swap have their own receipt/quote recovery while visible.
            if ((target.purpose === 'direct_buy' || target.purpose === 'swap') && path.current === screenForPurpose[target.purpose]) continue;
            if (target.purpose === 'send_transfer' && journal.startsWith('operation:') &&
                (await getRecordedTransfer(`send:${wallet.address}`).catch(() => null))?.txId === target.txId) continue;
            const seen = `seen-final-receipt:v1:${wallet.address}:${target.txId}`;
            if (await storage.getItem(seen)) continue;
            const receipt = await readSolidTransferReceipt(target.txId).catch(() => null);
            if (!allowed() || !receipt || isApprovedOperationActive(wallet.address, target.purpose) ||
                (await getRecordedTransfer(journal).catch(() => null))?.txId !== target.txId) continue;
            if ((target.purpose === 'direct_buy' || target.purpose === 'swap') && path.current === screenForPurpose[target.purpose]) continue;
            const outcome = getFinalReceiptOutcome(receipt, target);
            if (outcome === 'pending' || outcome === 'intermediate') continue;
            await storage.setItem(seen, outcome);
            if (!allowed()) {
              if (!isLocalDeletionInProgress()) await storage.removeItem(seen);
              return;
            }
            clearWalletRuntimeCaches(wallet.address);
            triggerWalletDataRefresh();
            const operation = t(target.stage === 'approval' ? 'Operation: Token approval' : operationLabels[target.purpose]);
            notice.showOperationResult(target.txId, outcome === 'failed' ? 'error' : 'success',
              t(outcome === 'failed' ? '{{operation}} failed on TRON.' : '{{operation}} confirmed on TRON.', { operation }));
            return; // Give each result its own notice instead of replacing it immediately.
          }
          if (!all.some(journal => journal.startsWith(`rental:${wallet.address}:`))) continue;
          for (const purpose of operationPurposes) {
            if (!allowed() || isExecutingContract(wallet.address) || isRecordedTransferActive(`send:${wallet.address}`)) break;
            if (path.current === screenForPurpose[purpose] || isApprovedOperationActive(wallet.address, purpose)) continue;
            const hasFinalHash = async () => {
              const stage = purpose === 'swap' ? 'swap' : 'execute';
              if (await getRecordedTransfer(`operation:${wallet.address}:${purpose}:${stage}`)) return true;
              return purpose === 'send_transfer' && Boolean(await getRecordedTransfer(`send:${wallet.address}`));
            };
            if (await hasFinalHash()) continue;
            const quote = await getPendingEnergyRentalQuote(purpose, wallet.address).catch(() => null);
            if (!quote?.orderId || !await readRecordedRental(quote).catch(() => null)) continue;
            const seen = `seen-rental-outcome:v1:${wallet.address}:${quote.orderId}`;
            if (await storage.getItem(seen)) continue;
            const outcome = await recoverRecordedRentalOnReturn(quote, () => allowed() &&
              !isExecutingContract(wallet.address) && !isApprovedOperationActive(wallet.address, purpose)).then(
              () => 'delivered', error => error instanceof RentalDeliveryFailedError ? 'failed' : null,
            );
            if (!allowed() || !outcome || isExecutingContract(wallet.address) || isApprovedOperationActive(wallet.address, purpose) ||
                await hasFinalHash() ||
                (await getPendingEnergyRentalQuote(purpose, wallet.address).catch(() => null))?.orderId !== quote.orderId) continue;
            await storage.setItem(seen, outcome);
            if (!allowed()) {
              if (!isLocalDeletionInProgress()) await storage.removeItem(seen);
              return;
            }
            if (outcome === 'failed') {
              notice.showOperationResult(`rental:${quote.orderId}`, 'error',
                t('The paid rental could not be used. Check the original order.'));
              return;
            }
            // Delivery changes the available resources, not the result of the
            // wallet operation. Only a chain receipt can announce success.
            clearWalletRuntimeCaches(wallet.address);
            triggerWalletDataRefresh();
          }
        }
      } catch {
        // A storage or connection failure is not a transaction result.
      } finally { running = false; }
    }
    const timer = setInterval(() => void check(), 4500);
    const subscription = AppState.addEventListener('change', next => { if (next === 'active') void check(); });
    void check();
    return () => { live = false; clearInterval(timer); subscription.remove(); };
  }, [enabled, notice, t, triggerWalletDataRefresh]);
}
