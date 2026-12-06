import { useCallback, useEffect, useRef } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { useRouter } from 'expo-router';
import { useI18n } from '../i18n';
import { useNotice } from '../notice/notice-provider';
import { startApprovedOperation, type ApprovedOperationContext } from '../services/wallet/approved-operation';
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
  const activeJob = useRef<ReturnType<typeof startApprovedOperation<void>>>(null);

  const continueApproved = useCallback(() => activeJob.current?.sendToBackground() ?? false, []);
  const runApproved = useCallback(async (wallet: string, purpose: EnergyResalePurpose,
    work: (context: ApprovedOperationContext) => Promise<void>) => {
    if (!currentFocus.current) return;
    const job = startApprovedOperation(wallet, purpose, work, () => {
      preserveNoticeOnExit.current = true;
      if (currentFocus.current) {
        currentFocus.current = false;
        router.replace(destination);
      }
    });
    if (!job) {
      notice.showNeutralNotice(t('Confirmation is pending. Do not send another payment.'), 3000);
      return;
    }
    // Also preserve a result if the user leaves manually before the deadline.
    preserveNoticeOnExit.current = true;
    activeJob.current = job;
    try {
      await job.done;
    } finally {
      if (activeJob.current === job) activeJob.current = null;
    }
  }, [destination, notice, preserveNoticeOnExit, router, t]);
  return { runApproved, continueApproved };
}
