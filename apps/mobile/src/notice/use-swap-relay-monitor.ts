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
    const active = () => live && AppState.currentState === 'active' && !isLocalDeletionInProgress();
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
        if (!job.orderId || !status.paymentTxId || !txHash.test(status.paymentTxId) ||
            (job.paymentTxId && job.paymentTxId !== status.paymentTxId)) return;
        await storage.setItem(`operation-relay:paid:v2:${wallet}:${job.id}`, JSON.stringify({
          orderId: job.orderId, paymentTxId: status.paymentTxId, txId: job.txId, state: status.state,
        }));
      }
      if (!active()) return;
      if (status.state !== 'cancelled' || paid) {
        const message = confirmed ? '{{operation}} confirmed on TRON.'
          : status.state === 'failed' && status.stage === 'swap' ? '{{operation}} failed on TRON.'
            : paid ? '{{operation}} was not sent. Check the original rental order.' : 'The operation was not sent.';
        await operationCenter.record(wallet, { key: job.txId, timestamp: Date.now(), type: confirmed ? 'success' : 'error',
          message: t(message, { operation }) }, active);
      }
      if (!active()) return;
      pendingDebits.settleReceipt(wallet, 'send_transfer', job.txId, confirmed ? 'confirmed' : 'failed');
      clearWalletRuntimeCaches(wallet);
      triggerWalletDataRefresh(wallet);
      await clearTokenSend(wallet, job);
    }
    async function scanContracts(wallet: string) {
      const contracts = await readContractRelayHistory(wallet);
      for (const item of contracts) {
        if (!active()) return;
        await updateContractRelayHistory(wallet, item, 'check', { t, active, refresh: triggerWalletDataRefresh }).catch(() => {});
      }
    }
    async function scanSwap(wallet: string) {
      const job = await getActiveRelaySwap(wallet);
      if (!job || !active()) return;
      const status = await getRelaySwapStatus(wallet, job);
      if (!status || (await getActiveRelaySwap(wallet))?.id !== job.id || !active()) return;
      if (relayStatusUnresolved(job, status)) {
        pendingDebits.setSwapInclusion(wallet, job.txId, status.state === 'pending' && status.included === true);
        return;
      }
      const confirmed = status.state === 'confirmed';
      if (confirmed) {
        await operationCenter.record(wallet, { key: job.txId, type: 'success', timestamp: Date.now(),
          message: t('{{operation}} confirmed on TRON.', { operation: t('Operation: Swap') }) }, active);
      } else if (status.state !== 'cancelled') {
        const operation = t('Operation: Swap');
        await notice.showOperationResult(job.txId, 'error', t(status.state === 'failed' && status.stage === 'swap'
          ? '{{operation}} failed on TRON.' : status.paymentOutcome === 'paid'
            ? '{{operation}} was not sent. Check the original rental order.' : 'The operation was not sent.', { operation }), wallet,
        { allowed: active });
      }
      if (!active()) return;
      clearWalletRuntimeCaches(wallet);
      triggerWalletDataRefresh(wallet);
      pendingDebits.settleReceipt(wallet, 'swap', job.txId, confirmed ? 'confirmed' : 'failed');
      if (status.state === 'cancelled') {
        await finalizeCancelledRelay(wallet, job, status);
        return;
      }
      if (retainPaidRelay(job, status)) {
        if (status.state === 'failed' && status.stage === 'swap' ||
            status.paymentOutcome !== 'paid' || !status.paymentTxId) return;
        const { recoverPaidRelaySwap } = await import('../services/swap/sunio');
        if (!active()) return;
        const adopted = await recoverPaidRelaySwap(wallet, job, status.paymentTxId).then(() => true, () => false);
        if (!adopted) return;
      }
      if (active()) await clearRelaySwap(wallet, job);
    }
    async function scan() {
      if (!active() || running) return;
      running = true;
      try {
        for (const wallet of await listWallets()) {
          if (!active()) return;
          // Observe concurrently; this does not change signing or spending
          // serialization. One slow status read cannot hide another result.
          await Promise.allSettled([scanSend(wallet.address), scanContracts(wallet.address), scanSwap(wallet.address)]);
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
