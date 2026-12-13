import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useI18n } from '../i18n';
import { useWalletSession } from '../wallet/wallet-session';
import { listWallets } from '../services/wallet/storage';
import { pendingDebits } from '../services/wallet/pending-debit';
import type { ContractRelayKind } from '../services/wallet/contract-relay-planner';
import { operationLabels } from '../services/wallet/operation-receipts';
import { clearWalletRuntimeCaches } from '../services/tron/api';
import { CONTRACT_RELAY_KINDS, clearContractJob, clearRelaySwap, clearTokenSend, finalizeCancelledRelay, getActiveContractJob,
  getActiveRelaySwap, getActiveTokenSend, getContractJobStatus, getRelaySwapStatus, getTokenSendStatus,
  relayStatusUnresolved, retainPaidRelay, stopContractJob, type LocalRelay, type RelayStatus } from '../services/swap/relay-client';
import storage from '../privacy/async-storage';
import { isLocalDeletionInProgress } from '../privacy/deletion-barrier';
import { useNotice } from './notice-provider';
import { operationCenter } from './operation-center';

type PaidContractEvidence = { orderId: string; paymentTxId: string };
export type ContractRelayHistoryItem = { kind: ContractRelayKind; job: LocalRelay; paid?: PaidContractEvidence };
export type ContractRelayHistoryAction = 'check' | 'stop' | 'abandon';
type ContractRelayHistoryResult = {
  state: RelayStatus['state']; pending?: true; paid?: PaidContractEvidence; cleared?: boolean; abandoned?: true; message?: string;
};
const paidReceiptKey = (wallet: string, job: LocalRelay) => `operation-relay:paid:v2:${wallet}:${job.id}`;
const txHash = /^[a-f0-9]{64}$/;

async function readPaidContractEvidence(wallet: string, { kind, job }: ContractRelayHistoryItem) {
  if (!job.orderId) return undefined;
  const raw = await storage.getItem(paidReceiptKey(wallet, job));
  if (raw === null) return undefined;
  const receipt = JSON.parse(raw) as Partial<PaidContractEvidence & { kind: ContractRelayKind; txId: string }> | null;
  if (receipt?.kind !== kind || receipt.txId !== job.txId || receipt.orderId !== job.orderId ||
      typeof receipt.paymentTxId !== 'string' || !txHash.test(receipt.paymentTxId) ||
      (job.paymentTxId && receipt.paymentTxId !== job.paymentTxId)) {
    throw new Error('Previous operation requires reconciliation.');
  }
  return { orderId: job.orderId, paymentTxId: receipt.paymentTxId };
}

export async function readContractRelayHistory(wallet: string): Promise<ContractRelayHistoryItem[]> {
  const items = await Promise.all(CONTRACT_RELAY_KINDS.map(async kind => {
    const job = await getActiveContractJob(wallet, kind).catch(() => null);
    if (!job) return null;
    const item = { kind, job };
    const paid = await readPaidContractEvidence(wallet, item).catch(() => undefined);
    return { ...item, paid };
  }));
  return items.filter(item => item !== null);
}

// Both UI and monitor reconcile the exact local job. No local operation ledger
// or new rental is created once the signed transaction has been handed off.
export async function updateContractRelayHistory(wallet: string, item: ContractRelayHistoryItem,
  action: ContractRelayHistoryAction, options: {
    active: () => boolean;
    t: ReturnType<typeof useI18n>['t'];
    refresh: (wallet: string) => void;
  }): Promise<ContractRelayHistoryResult | null> {
  const { kind, job } = item;
  const allowed = () => options.active() && !isLocalDeletionInProgress();
  const ownsJob = async () => {
    if (!allowed()) return false;
    const current = await getActiveContractJob(wallet, kind);
    return allowed() && current?.id === job.id && current.txId === job.txId;
  };
  if (!await ownsJob()) return null;
  const status = await (action === 'stop' ? stopContractJob : getContractJobStatus)(wallet, job, kind);
  if (!status || !await ownsJob()) return null;
  const { state } = status;
  const pending = { state, pending: true as const };
  if (relayStatusUnresolved(job, status)) return pending;
  const confirmed = state === 'confirmed';
  let paid: PaidContractEvidence | undefined;
  if (!confirmed) {
    const previousPaid = await readPaidContractEvidence(wallet, item);
    if ((job.orderId && !status.paymentOutcome) || (previousPaid && status.paymentOutcome !== 'paid')) return pending;
    if (status.paymentOutcome === 'paid') {
      const { paymentTxId } = status;
      if (!job.orderId || !paymentTxId || !txHash.test(paymentTxId) ||
          (job.paymentTxId && job.paymentTxId !== paymentTxId) ||
          (previousPaid && previousPaid.paymentTxId !== paymentTxId)) return pending;
      paid = { orderId: job.orderId, paymentTxId };
      if (!previousPaid) {
        if (!await ownsJob()) return null;
        await storage.setItem(paidReceiptKey(wallet, job), JSON.stringify({ kind, ...paid, txId: job.txId, state }));
      }
    }
  }
  if (!await ownsJob()) return null;
  const { t } = options;
  let recorded = false;
  let message: string | undefined;
  if (state !== 'cancelled' || paid) {
    const operation = t(operationLabels[kind]);
    message = confirmed ? t('{{operation}} confirmed on TRON.', { operation })
      : state === 'failed' && status.stage === 'swap' ? t('{{operation}} failed on TRON.', { operation })
        : paid ? t('{{operation}} was not sent. Check the original rental order.', { operation })
          : t('The operation was not sent.');
    recorded = await operationCenter.record(wallet, { key: job.txId, timestamp: Date.now(),
      type: confirmed ? 'success' : 'error', message }, allowed);
  }
  if (!await ownsJob()) return null;
  if (confirmed && kind === 'ambassador_registration') {
    // The retained slug can still be retried from the cabinet if sync fails.
    const { recoverAmbassadorRegistrationSlug } = await import('../services/ambassador');
    if (!await ownsJob()) return null;
    await recoverAmbassadorRegistrationSlug(wallet).catch(() => null);
  }
  if (!await ownsJob()) return null;
  pendingDebits.settleReceipt(wallet, kind, job.txId, confirmed ? 'confirmed' : 'failed');
  if (job.orderId) pendingDebits.settleRental(wallet, kind, job.orderId);
  // A stop can confirm that nothing else will be sent without refunding gas
  // already paid. Keep the LocalRelay fee guard until explicitly abandoned.
  const mayClear = !paid || action === 'abandon';
  let cleared = false;
  if (mayClear && allowed()) {
    cleared = (await clearContractJob(wallet, job, kind)) === true;
  }
  if (allowed() && (recorded || cleared)) {
    clearWalletRuntimeCaches(wallet);
    options.refresh(wallet);
  }
  return { state, paid, cleared, message, ...(paid && cleared ? { abandoned: true as const } : {}) };
}

export function useSwapRelayMonitor(enabled: boolean) {
  const { t } = useI18n();
  const { triggerWalletDataRefresh } = useWalletSession();
  const notice = useNotice();
  useEffect(() => {
    if (!enabled) return;
    let live = true, running = false;
    const active = () => live && AppState.currentState === 'active';
    async function scanSend(wallet: string) {
      const job = await getActiveTokenSend(wallet);
      if (!job || !active()) return;
      const status = await getTokenSendStatus(wallet, job);
      if (!active() || !status || relayStatusUnresolved(job, status) || (await getActiveTokenSend(wallet))?.id !== job.id) return;
      const confirmed = status.state === 'confirmed';
      const operation = t('Operation: Send');
      const paid = status.paymentOutcome === 'paid' && !confirmed;
      if (paid) {
        // Keep the original payment available for support. This is a receipt,
        // not an executable intent or permission for another rental charge.
        if (!job.orderId || !status.paymentTxId) return;
        await storage.setItem(`operation-relay:paid:v2:${wallet}:${job.id}`, JSON.stringify({
          orderId: job.orderId, paymentTxId: status.paymentTxId, txId: job.txId, state: status.state,
        }));
      }
      if (!active()) return;
      await operationCenter.record(wallet, { key: job.txId, timestamp: Date.now(), type: confirmed ? 'success' : 'error',
        message: t(confirmed ? '{{operation}} confirmed on TRON.' : paid
          ? '{{operation}} was not sent. Check the original rental order.' : '{{operation}} failed on TRON.', { operation }) }, active);
      if (!active()) return;
      pendingDebits.settleReceipt(wallet, 'send_transfer', job.txId, confirmed ? 'confirmed' : 'failed');
      clearWalletRuntimeCaches(wallet);
      triggerWalletDataRefresh(wallet);
      await clearTokenSend(wallet, job);
    }
    async function scan() {
      if (!active() || running) return;
      running = true;
      try {
        for (const wallet of await listWallets()) {
          if (!active()) return;
          await scanSend(wallet.address).catch(() => {});
          const contracts = await readContractRelayHistory(wallet.address).catch(() => []);
          for (const item of contracts) {
            if (!active()) return;
            await updateContractRelayHistory(wallet.address, item, 'check', {
              t, active, refresh: triggerWalletDataRefresh,
            }).catch(() => {});
          }
          if (!active()) return;
          const job = await getActiveRelaySwap(wallet.address);
          if (!job) continue;
          const status = await getRelaySwapStatus(wallet.address, job);
          if (!active() || !status) continue;
          if ((await getActiveRelaySwap(wallet.address))?.id !== job.id) continue;
          if (relayStatusUnresolved(job, status)) {
            pendingDebits.setSwapInclusion(wallet.address, job.txId, status.state === 'pending' && status.included === true);
            continue;
          }
          const noticeKey = `swap-relay-notified:v1:${wallet.address}:${job.id}`;
          clearWalletRuntimeCaches(wallet.address);
          triggerWalletDataRefresh(wallet.address);
          const confirmed = status.state === 'confirmed';
          if (confirmed) {
            await operationCenter.record(wallet.address, { key: job.txId, type: 'success', timestamp: Date.now(),
              message: t('{{operation}} confirmed on TRON.', { operation: t('Operation: Swap') }) }, active);
            if (!active()) continue;
          }
          pendingDebits.settleReceipt(wallet.address, 'swap', job.txId, confirmed ? 'confirmed' : 'failed');
          if (status.state === 'cancelled') {
            await finalizeCancelledRelay(wallet.address, job, status);
            continue;
          }
          if (!confirmed && !await storage.getItem(noticeKey)) {
            if (!active()) continue;
            const operation = t('Operation: Swap');
            notice.showOperationResult(job.txId, 'error', t(status.state === 'failed' && status.stage === 'swap'
              ? '{{operation}} failed on TRON.' : '{{operation}} was not sent. Check the original rental order.', { operation }), wallet.address);
            await storage.setItem(noticeKey, 'yes');
          }
          if (retainPaidRelay(job, status)) {
            if (status.state === 'failed' && status.stage === 'swap' ||
                status.paymentOutcome !== 'paid' || !status.paymentTxId) continue;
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
