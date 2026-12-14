import { useCallback, useEffect, useRef } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { useRouter } from 'expo-router';
import { useI18n } from '../i18n';
import { useNotice } from '../notice/notice-provider';
import { notifyReceiptBroadcastAcknowledged } from '../notice/receipt-monitor-events';
import { isApprovedOperationActive, type ApprovedOperationContext } from '../services/wallet/approved-operation';
import { startApprovedOperationWithDebit, type PendingDebit, type OutgoingPrincipal } from '../services/wallet/pending-debit';
import { operationLabels } from '../services/wallet/operation-receipts';
import type { EnergyResalePurpose } from '../services/energy-resale';

type Destination = '/wallet' | '/liquidity-controller' | '/ambassador-program';

export function useApprovedOperationReview(destination: Destination, preserveNoticeOnExit: { current: boolean }) {
  const focused = useIsFocused();
  const currentFocus = useRef(focused);
  currentFocus.current = focused;
  useEffect(() => () => { currentFocus.current = false; }, []);
  const router = useRouter();
  const notice = useNotice();
  const { t } = useI18n();
  const activeJob = useRef<ReturnType<typeof startApprovedOperationWithDebit<void>>>(null);

  const continueApproved = useCallback(() => activeJob.current?.sendToBackground() ?? false, []);
  const progressMessage = useCallback((purpose: EnergyResalePurpose) =>
    t('In progress: {{operation}}. Do not submit it again.', { operation: t(operationLabels[purpose]) }), [t]);
  const warnIfActive = useCallback((wallet: string, purpose: EnergyResalePurpose) => {
    if (!isApprovedOperationActive(wallet, purpose)) return false;
    notice.showNeutralNotice(progressMessage(purpose), 4500);
    return true;
  }, [notice, progressMessage]);
  const runApproved = useCallback(async (wallet: string, purpose: EnergyResalePurpose,
    work: (context: ApprovedOperationContext, debit: PendingDebit) => Promise<void>,
    principal?: OutgoingPrincipal) => {
    if (!currentFocus.current) return;
    let clearProgress: (() => void) | undefined;
    const job = startApprovedOperationWithDebit(wallet, purpose, principal, work, () => {
      clearProgress = notice.showOperationProgress(progressMessage(purpose));
      preserveNoticeOnExit.current = true;
      if (currentFocus.current) {
        currentFocus.current = false;
        router.replace(destination);
      }
    });
    if (!job) {
      warnIfActive(wallet, purpose);
      return;
    }
    // Also preserve a result if the user leaves manually before the deadline.
    preserveNoticeOnExit.current = true;
    activeJob.current = job;
    try {
      await job.done;
    } finally {
      clearProgress?.();
      if (activeJob.current === job) activeJob.current = null;
      notifyReceiptBroadcastAcknowledged();
    }
  }, [destination, notice, preserveNoticeOnExit, progressMessage, router, warnIfActive]);
  return { runApproved, continueApproved, warnIfActive };
}
