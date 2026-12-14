import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useNotice } from './notice-provider';
import { readPaidOperationStop, subscribeToReceiptMonitorWake } from './receipt-monitor-events';
import { useI18n } from '../i18n';
import { buildTrongridHeaders, TRONGRID_BASE_URL } from '../config/tron';
import { isLocalDeletionInProgress } from '../privacy/deletion-barrier';
import storage from '../privacy/async-storage';
import { recoverAmbassadorRegistrationSlug } from '../services/ambassador';
import { getPendingEnergyRentalQuote, readRecordedRental, reconcileFinalContractHistory, recoverRecordedRentalOnReturn, RentalDeliveryFailedError,
  type EnergyResalePurpose } from '../services/energy-resale';
import { clearWalletRuntimeCaches } from '../services/tron/api';
import { listWallets } from '../services/wallet/storage';
import { isExecutingContract, readOperationLedger } from '../services/wallet/operation-ledger';
import { getRecordedTransfer, isRecordedTransferActive } from '../services/wallet/recorded-transfer';
import { isApprovedOperationActive } from '../services/wallet/approved-operation';
import { pendingDebits } from '../services/wallet/pending-debit';
import { finalReceiptTarget, getFinalReceiptOutcome, operationLabels, operationPurposes } from '../services/wallet/operation-receipts';
import type { TransactionReceipt } from '../services/wallet/confirmation-poll';
import { useWalletSession } from '../wallet/wallet-session';

const screenForPurpose = {
  send_transfer: '/send-confirm', direct_buy: '/buy-confirm', swap: '/swap-confirm',
  ambassador_registration: '/ambassador-confirm', ambassador_withdraw: '/ambassador-withdraw-confirm',
  liquidity_execute: '/liquidity-confirm',
} as const;

const journalPrefix = 'recorded-transfer:v1:';
const receiptPollMs = 4500;
const receiptRequestTimeoutMs = 3500;
const receiptConcurrency = 3;
const receiptAttemptsPerForeground = 32;
const terminalRentalStops = new Set(['expired', 'failed', 'refunding', 'refunded', 'payment_absent']);
const terminalChainFailures = new Set([
  'FAILED', 'REVERT', 'BAD_JUMP_DESTINATION', 'OUT_OF_MEMORY', 'PRECOMPILED_CONTRACT',
  'STACK_TOO_SMALL', 'STACK_TOO_LARGE', 'ILLEGAL_OPERATION', 'STACK_OVERFLOW',
  'OUT_OF_ENERGY', 'OUT_OF_TIME', 'JVM_STACK_OVER_FLOW', 'TRANSFER_FAILED', 'INVALID_CODE',
]);
const sendJournal = (wallet: string) => `send:${wallet}`;
const finalStage = (purpose: EnergyResalePurpose) => purpose === 'swap' ? 'swap' : 'execute';
const finalJournal = (wallet: string, purpose: EnergyResalePurpose) => `operation:${wallet}:${purpose}:${finalStage(purpose)}`;
type SolidReceipt = TransactionReceipt & { blockTimeStamp?: number };

async function readSolidReceipt(txId: string, controller: AbortController): Promise<SolidReceipt | null> {
  const signal = controller.signal;
  const timeout = setTimeout(() => controller.abort(), receiptRequestTimeoutMs);
  let onAbort: () => void = () => {};
  try {
    return await Promise.race([
      new Promise<null>(resolve => {
        onAbort = () => resolve(null);
        signal.addEventListener('abort', onAbort);
      }),
      // Use only the solidity endpoint. The monitor must not use a confirmation
      // helper capable of broadcasting, or publish from a non-solid head.
      fetch(`${TRONGRID_BASE_URL}/walletsolidity/gettransactioninfobyid`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...buildTrongridHeaders() },
        body: JSON.stringify({ value: txId }), signal,
      }).then(response => response.ok ? response.json() : null),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', onAbort);
  }
}

// Observes final-action journals. Rental proof reconciliation has a separate
// lane; neither lane reads private keys, signs, nor broadcasts transactions.
export function useOperationReceiptMonitor(enabled: boolean, pathname: string) {
  const { t } = useI18n();
  const notice = useNotice();
  const { triggerWalletDataRefresh } = useWalletSession();
  const path = useRef(pathname);
  path.current = pathname;

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let scanning = false;
    let scanAgain = false;
    const queued = new Map<string, string>();
    const running = new Set<string>();
    const requests = new Map<string, AbortController>();
    const attempts = new Map<string, number>();
    const runningRentals = new Set<string>();
    const acknowledged = new Set<string>();
    const allowed = () => live && AppState.currentState === 'active' &&
      path.current !== '/unlock' && !isLocalDeletionInProgress();
    const busy = (wallet: string, purpose: EnergyResalePurpose, receiptOnly = false) =>
      isExecutingContract(wallet, receiptOnly ? purpose : undefined) ||
      isApprovedOperationActive(wallet, purpose) || isRecordedTransferActive(finalJournal(wallet, purpose)) ||
      (purpose === 'send_transfer' && isRecordedTransferActive(sendJournal(wallet))) ||
      (purpose === 'swap' && isRecordedTransferActive(`operation:${wallet}:swap:approval`));
    const refresh = (wallet: string) => {
      clearWalletRuntimeCaches(wallet);
      triggerWalletDataRefresh(wallet);
    };

    async function checkReceipt(wallet: string, journal: string) {
      const saved = await getRecordedTransfer(journal);
      if (!saved) return;
      const target = finalReceiptTarget(wallet, journal, saved.identity, saved.txId);
      if (!target) return;
      const acknowledgedHere = () => acknowledged.has(target.txId.toLowerCase());
      const eligible = () => allowed() && (acknowledgedHere() || (!busy(wallet, target.purpose, true) && !isRecordedTransferActive(journal) &&
        // BUY and Swap own receipt/quote recovery when their screen is visible.
        !((target.purpose === 'direct_buy' || target.purpose === 'swap') && path.current === screenForPurpose[target.purpose])));
      if (!eligible()) return;
      if (target.purpose === 'send_transfer' && journal !== sendJournal(wallet) &&
          (await getRecordedTransfer(sendJournal(wallet)))?.txId === target.txId) return;
      const key = `${wallet}:${target.txId.toLowerCase()}`;
      const seen = `seen-final-receipt:v1:${key}`;
      const legacySeen = `seen-final-receipt:v1:${wallet}:${target.txId}`;
      const previous = await storage.getItem(seen) ?? (seen !== legacySeen ? await storage.getItem(legacySeen) : null);
      if (previous) {
        if (eligible() && (previous === 'failed' || (previous === 'confirmed' && !target.stage))) {
          pendingDebits.settleReceipt(wallet, target.purpose, target.txId, previous);
        }
        return;
      }
      const count = attempts.get(key) ?? 0;
      if (!eligible() || requests.has(key) || count >= receiptAttemptsPerForeground) return;

      const controller = new AbortController();
      attempts.set(key, count + 1);
      requests.set(key, controller);
      try {
        const receipt = await readSolidReceipt(target.txId, controller);
        if (!eligible() || !receipt || controller.signal.aborted) return;
        const result = receipt.result === 'FAILED' ? 'FAILED' : receipt.receipt?.result ?? receipt.result;
        // A default/unknown VM state or a missing solid block is not failure
        // evidence, even if an interactive poll would stop on that response.
        if (typeof receipt.blockNumber !== 'number' || !Number.isSafeInteger(receipt.blockNumber) || receipt.blockNumber <= 0 ||
            (result !== undefined && result !== 'SUCCESS' && !terminalChainFailures.has(result))) return;
        const outcome = getFinalReceiptOutcome(receipt, target);
        if (outcome === 'pending') return;
        const current = await getRecordedTransfer(journal);
        if (current?.txId !== saved.txId || current.identity !== saved.identity || !eligible() ||
            await storage.getItem(seen) || !eligible()) return;
        if (outcome === 'intermediate') {
          pendingDebits.settleReceipt(wallet, target.purpose, target.txId, outcome);
          return;
        }
        const operation = t(target.stage === 'approval' ? 'Operation: Token approval' : operationLabels[target.purpose]);
        const timestamp = receipt.blockTimeStamp;
        await notice.showOperationResult(target.txId, outcome === 'failed' ? 'error' : 'success',
          t(outcome === 'failed' ? '{{operation}} failed on TRON.' : '{{operation}} confirmed on TRON.', { operation }), wallet,
          { allowed: eligible, ...(typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp > 0 &&
            timestamp <= Date.now() + 30_000 && { timestamp }) });
        if (!eligible()) return;
        // Do not acknowledge or remove a Buy journal before its notice can
        // survive a restart. Replaying a completed notice is hash-deduped.
        await storage.setItem(seen, outcome);
        if (!eligible()) {
          if (!isLocalDeletionInProgress()) await storage.removeItem(seen);
          return;
        }
        if ((target.purpose === 'direct_buy' || target.purpose === 'ambassador_registration') && !target.stage) {
          // These contracts can finish after their confirmation screen exits.
          await reconcileFinalContractHistory(wallet, target.purpose, target.txId, receipt, outcome).catch(() => false);
          if (!allowed()) return;
        }
        refresh(wallet);
        pendingDebits.settleReceipt(wallet, target.purpose, target.txId, outcome);
        if (target.purpose === 'ambassador_registration' && outcome === 'confirmed') {
          // The receipt is terminal even if the API is temporarily unavailable.
          // The retained slug can be retried from the ambassador cabinet.
          void recoverAmbassadorRegistrationSlug(wallet).then(profile => {
            if (profile && allowed()) refresh(wallet);
          }).catch(() => {});
        }
      } finally {
        requests.delete(key);
      }
    }

    function drainReceipts() {
      for (const [journal, wallet] of queued) {
        if (!allowed() || running.size >= receiptConcurrency) break;
        queued.delete(journal);
        running.add(journal);
        void checkReceipt(wallet, journal).catch(() => {
          // A storage or connection failure is not a transaction result.
        }).finally(() => {
          running.delete(journal);
          drainReceipts();
        });
      }
    }

    async function checkRental(wallet: string, purpose: EnergyResalePurpose) {
      const eligible = () => allowed() && !busy(wallet, purpose) && path.current !== screenForPurpose[purpose];
      if (!eligible()) return;
      const quote = await getPendingEnergyRentalQuote(purpose, wallet);
      if (!quote?.orderId) return;
      const payment = await readRecordedRental(quote);
      if (!payment || !eligible()) return;
      const beforeFinalHash = async () => {
        const ledger = await readOperationLedger(wallet, purpose);
        if (ledger && ledger.approval.quote?.orderId !== quote.orderId) return null;
        if (ledger?.stages[finalStage(purpose)] || await getRecordedTransfer(finalJournal(wallet, purpose)) ||
            (purpose === 'send_transfer' && await getRecordedTransfer(sendJournal(wallet)))) return null;
        return { operationId: ledger?.approval.operationId };
      };
      const before = await beforeFinalHash();
      if (!before || !eligible()) return;
      const seen = `seen-rental-outcome:v1:${wallet}:${quote.orderId}`;
      const previous = await storage.getItem(seen);
      if (previous === 'not-sent' || previous === 'failed') {
        if (eligible()) pendingDebits.settleRental(wallet, purpose, quote.orderId);
        return;
      }
      const explicitlyStopped = async (operationId?: string) => Boolean(operationId && await readPaidOperationStop({
        wallet, purpose, orderId: quote.orderId!, operationId, paymentTxId: payment.txId,
      }));
      const stopped = await explicitlyStopped(before.operationId);
      if (!eligible() || (!stopped && previous === 'delivered')) return;
      const outcome = stopped ? 'not-sent' : await recoverRecordedRentalOnReturn(quote, eligible).then(
        () => 'delivered', error => error instanceof RentalDeliveryFailedError &&
          error.orderId === quote.orderId && terminalRentalStops.has(error.status) ? 'not-sent' : null,
      );
      if (!outcome || !eligible()) return;
      const currentQuote = await getPendingEnergyRentalQuote(purpose, wallet);
      if (!currentQuote || currentQuote.orderId !== quote.orderId ||
          (await readRecordedRental(currentQuote))?.txId !== payment.txId) return;
      const current = await beforeFinalHash();
      if (!current || current.operationId !== before.operationId || !eligible()) return;
      if (outcome === 'not-sent') {
        await notice.showOperationResult(`rental:${quote.orderId}`, 'error',
          t('{{operation}} was not sent. Check the original rental order.', { operation: t(operationLabels[purpose]) }), wallet,
          { allowed: eligible });
        if (!eligible()) return;
      }
      await storage.setItem(seen, outcome);
      if (!eligible()) {
        if (!isLocalDeletionInProgress()) {
          if (previous === null) await storage.removeItem(seen);
          else await storage.setItem(seen, previous);
        }
        return;
      }
      if (outcome === 'not-sent') {
        pendingDebits.settleRental(wallet, purpose, quote.orderId);
      } else {
        // Delivery changes available resources, not the outcome of the operation.
        refresh(wallet);
      }
    }

    async function scan() {
      if (!allowed()) return;
      if (scanning) {
        scanAgain = true;
        return;
      }
      scanning = true;
      try {
        const journals = (await storage.getAllKeys()).filter(key => key.startsWith(journalPrefix))
          .map(key => key.slice(journalPrefix.length));
        if (!journals.length || !allowed()) return;
        const wallets = (await listWallets()).filter(wallet => wallet.kind !== 'watch-only');
        if (!allowed()) return;
        for (const { address: wallet } of wallets) {
          for (const journal of journals) {
            if ((journal === sendJournal(wallet) || journal.startsWith(`operation:${wallet}:`)) && !running.has(journal)) {
              queued.set(journal, wallet);
            }
          }
          if (!journals.some(journal => journal.startsWith(`rental:${wallet}:`))) continue;
          for (const purpose of operationPurposes) {
            const key = `${wallet}:${purpose}`;
            if (runningRentals.has(key)) continue;
            runningRentals.add(key);
            void checkRental(wallet, purpose).catch(() => {}).finally(() => { runningRentals.delete(key); });
          }
        }
        drainReceipts();
      } catch {
        // An unreadable journal is not evidence of an outcome.
      } finally {
        scanning = false;
        if (scanAgain) {
          scanAgain = false;
          void scan();
        }
      }
    }
    const timer = setInterval(() => void scan(), receiptPollMs);
    const unsubscribe = subscribeToReceiptMonitorWake(txId => {
      if (txId && /^[a-f0-9]{64}$/i.test(txId)) {
        acknowledged.add(txId.toLowerCase());
        if (acknowledged.size > 128) acknowledged.delete(acknowledged.values().next().value!);
      }
      void scan();
    });
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active') {
        attempts.clear();
        void scan();
      } else {
        queued.clear();
        for (const controller of requests.values()) controller.abort();
      }
    });
    void scan();
    return () => {
      live = false;
      clearInterval(timer);
      unsubscribe();
      subscription.remove();
      queued.clear();
      for (const controller of requests.values()) controller.abort();
    };
  }, [enabled, notice, t, triggerWalletDataRefresh]);
}
