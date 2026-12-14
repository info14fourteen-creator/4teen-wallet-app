import { formatOperationSun } from '../../services/wallet/operation-fee';
import { OperationFeeDetails } from '../../ui/operation-fee-details';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { useIsFocused } from '@react-navigation/native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Image } from 'expo-image';

import ScreenBrow from '../../ui/screen-brow';
import ScreenLoadingOverlay from '../../ui/screen-loading-overlay';
import { useBriefOperationOverlay } from '../../ui/use-brief-operation-overlay';
import { useOperationNotice } from '../../ui/use-operation-notice';
import { usePendingDebitLabel } from '../../ui/wallet-operation-status';
import { getActiveRelaySwap, getRelaySwapForHistory, getRelaySwapStatus, getCancelledPaidRelay,
  clearRelaySwap, finalizeCancelledRelay, relayStatusUnresolved, retainPaidRelay, type LocalRelay } from '../../services/swap/relay-client';
import ScreenLoadingState from '../../ui/screen-loading-state';
import ApprovalAuthModal from '../../ui/approval-auth-modal';
import { useNavigationInsets } from '../../ui/navigation';
import { useBottomInset } from '../../ui/use-bottom-inset';
import useChromeLoading from '../../ui/use-chrome-loading';
import { goBackOrReplace } from '../../ui/safe-back';
import { colors, layout, radius } from '../../theme/tokens';
import { useNotice } from '../../notice/notice-provider';
import { translateNow, useI18n } from '../../i18n';
import { clearWalletRuntimeCaches } from '../../services/tron/api';
import {
  clearFourteenSwapDraft,
  getFourteenSwapDraft,
  saveFourteenSwapDraft,
} from '../../services/swap/draft';
import {
  buildSwapReview,
  checkHistorySwapTransaction,
  getHistorySwap,
  confirmRecordedSwap,
  closeDeliveredSwapRental,
  executeSwap,
  restoreSavedSwapDraft,
  restoreSwapAfterApprovalDraft,
  SavedSwapRentalError,
  SwapFundingError,
  usesDurableSwapRelay,
  type FourteenSwapReview,
} from '../../services/swap/sunio';
import {
  getBiometricsEnabled,
  verifyPasscode,
} from '../../security/local-auth';
import { useWalletSession } from '../../wallet/wallet-session';
import { getWalletById } from '../../services/wallet/storage';
import { completeEnergyRental, RentalDeliveryFailedError, RentalDeliveryPendingError } from '../../services/energy-resale';
import { notifyReceiptBroadcastAcknowledged } from '../../notice/receipt-monitor-events';
import { ConfirmationPendingError, TransactionFailedError } from '../../services/wallet/confirmation-poll';
import { getRecordedTransfer } from '../../services/wallet/recorded-transfer';
import { operationLabels } from '../../services/wallet/operation-receipts';
import { SwapEnergyRequoteError } from '../../services/wallet/contract-operation';
import { isSwapSubmissionActive, SwapSubmissionPendingError } from '../../services/swap/submission';
import { operationHashFromJournal, pendingDebits, startApprovedOperationWithDebit } from '../../services/wallet/pending-debit';

function formatCompactHeroAmount(value: string | number) {
  const safe = Math.max(0, Number(value || 0));

  if (!Number.isFinite(safe) || safe <= 0) {
    return '0.00';
  }

  if (safe >= 1_000_000_000) {
    return `${(safe / 1_000_000_000).toFixed(2).replace(/\.?0+$/, '')}b`;
  }

  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}m`;
  }

  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(2).replace(/\.?0+$/, '')}k`;
  }

  return safe.toFixed(2).replace(/\.?0+$/, '');
}

function isRateLimitError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error || '');
  return message.includes('429');
}

function getSwapConfirmErrorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error || '');

  if (isRateLimitError(error)) {
    return translateNow('Rate limit reached while refreshing swap data. Pull to refresh in a few seconds.');
  }

  return message || translateNow('Failed to build swap confirmation.');
}

export default function SwapConfirmScreen() {
  const router = useRouter();
  const { historyWalletId, historyRelayId, historyCancel, historyOrderId, historyTxId, historyApprovalTxId, historyOperationId, afterApproval } = useLocalSearchParams<{
    historyWalletId?: string; historyOrderId?: string; historyTxId?: string;
    historyApprovalTxId?: string; historyOperationId?: string; historyRelayId?: string; historyCancel?: string; afterApproval?: string;
  }>();
  const notice = useNotice();
  const confirmedNotice = useOperationNotice();
  const focused = useIsFocused();
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  useEffect(() => () => { focusedRef.current = false; }, []);
  const { t } = useI18n();
  const navInsets = useNavigationInsets({ topExtra: 14 });
  const contentBottomInset = useBottomInset();
  const { triggerWalletDataRefresh, setChromeHidden } = useWalletSession();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [review, setReview] = useState<FourteenSwapReview | null>(null);
  const preparingRelay = Boolean(submitting && review && usesDurableSwapRelay(review.feeApproval));
  const [errorText, setErrorText] = useState('');
  const [fundingError, setFundingError] = useState<SwapFundingError | null>(null);
  const [rentalPending, setRentalPending] = useState(false);
  const [relayJob, setRelayJob] = useState<{ wallet: string; job: LocalRelay } | null>(null);
  const [relayStopping, setRelayStopping] = useState(false);
  const [savedRental, setSavedRental] = useState<SavedSwapRentalError | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [passcodeOpen, setPasscodeOpen] = useState(false);
  const [passcodeEntryOpen, setPasscodeEntryOpen] = useState(false);
  const [passcodeDigits, setPasscodeDigits] = useState('');
  const [passcodeError, setPasscodeError] = useState('');
  const [biometricLabel, setBiometricLabel] = useState(t('Biometrics'));
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricsEnabled, setBiometricsEnabled] = useState(false);
  const feeText = review
    ? `${formatOperationSun(review.feeApproval.feeSun)} TRX`
    : t('Calculating...');
  const submission = useRef<ReturnType<typeof startApprovedOperationWithDebit<void>>>(null);
  const [approvalStatusTitle, setApprovalStatusTitle] = useState('');
  const [approvalStatusMessage, setApprovalStatusMessage] = useState('');
  const preserveNoticeOnExitRef = useRef(false);
  const canUseBiometrics = biometricAvailable && biometricsEnabled;

  useChromeLoading(loading || refreshing);

  const approvalProcessing = !passcodeOpen && submitting;
  const pendingDebitLabel = usePendingDebitLabel(review?.wallet.address, 'swap');
  const briefApprovalOverlay = useBriefOperationOverlay(approvalProcessing);

  const finishSwap = useCallback(async (wallet: string, txId: string, isBackground: () => boolean = () => false) => {
    pendingDebits.settleReceipt(wallet, 'swap', txId, 'confirmed');
    clearWalletRuntimeCaches(wallet);
    triggerWalletDataRefresh(wallet);
    preserveNoticeOnExitRef.current = true;
    const message = t('{{operation}} confirmed on TRON.', { operation: t('Operation: Swap') });
    confirmedNotice(txId, wallet, message, '/wallet', isBackground());
    await completeEnergyRental('swap', wallet, txId).catch(error => console.warn('[4TEEN] Swap cleanup pending', error));
  }, [confirmedNotice, t, triggerWalletDataRefresh]);

  const loadRelay = useCallback(async (wallet: string, job: LocalRelay) => {
    const status = await getRelaySwapStatus(wallet, job);
    const unresolved = status ? relayStatusUnresolved(job, status) : true;
    setReview(null);
    setRelayStopping(unresolved && (status?.stopRequested === true || status?.state === 'cancelled'));
    if (status?.state === 'confirmed') {
      await clearRelaySwap(wallet, job);
      setRelayJob(null);
      await finishSwap(wallet, job.txId);
      return;
    }
    if (status && !unresolved) {
      pendingDebits.settleReceipt(wallet, 'swap', job.txId, 'failed');
      let retain = retainPaidRelay(job, status);
      if (status.state === 'cancelled') retain = !await finalizeCancelledRelay(wallet, job, status);
      else if (!retain) await clearRelaySwap(wallet, job);
      setRelayJob(retain ? { wallet, job } : null);
      throw new Error(t(status.state === 'cancelled'
        ? retain ? 'Swap cancelled. The original rental remains for reconciliation.' : 'Swap cancelled.'
        : status.stage === 'swap' && status.state === 'failed'
          ? '{{operation}} failed on TRON.' : '{{operation}} was not sent. Check the original rental order.',
      { operation: t('Operation: Swap') }));
    }
    setRelayJob({ wallet, job });
    setRentalPending(true);
  }, [finishSwap, t]);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setErrorText('');
      setFundingError(null);
      setSavedRental(null);
      setRentalPending(false);

      if (historyRelayId !== undefined) {
        // Explicit history routes never need a swap draft and never resolve
        // to a different job for the same wallet.
        const wallet = typeof historyWalletId === 'string' ? await getWalletById(historyWalletId) : null;
        if (!wallet || typeof historyRelayId !== 'string' || !/^[a-f0-9-]{36}$/.test(historyRelayId))
          throw new Error(t('Previous operation requires reconciliation.'));
        const job = await getRelaySwapForHistory(wallet.address, historyRelayId);
        if (job) await loadRelay(wallet.address, job);
        else if (await getCancelledPaidRelay(wallet.address, historyRelayId)) {
          setRelayJob(null);
          throw new Error(t('Swap cancelled.'));
        } else throw new Error(t('Previous operation requires reconciliation.'));
        return;
      }

      if (historyTxId) {
        if (!historyWalletId) throw new Error(t('Previous operation requires reconciliation.'));
        const result = await checkHistorySwapTransaction(historyWalletId, historyTxId);
        if (result.recorded) await finishSwap(result.wallet.address, result.txId);
        else {
          preserveNoticeOnExitRef.current = true;
          pendingDebits.settleReceipt(result.wallet.address, 'swap', result.txId, 'confirmed');
          triggerWalletDataRefresh(result.wallet.address);
          confirmedNotice(result.txId, result.wallet.address, t('{{operation}} confirmed on TRON.', { operation: t('Operation: Swap') }), '/wallet');
        }
        return;
      }

      const draft = historyWalletId && historyOrderId
        ? await restoreSavedSwapDraft(await getHistorySwap(historyWalletId, historyOrderId))
        : historyWalletId && afterApproval
          ? await restoreSwapAfterApprovalDraft(historyWalletId, historyOperationId, historyApprovalTxId)
          : historyWalletId ? null : await getFourteenSwapDraft();

      if (!draft) {
        throw new Error(t('Swap request is missing. Go back and build the swap again.'));
      }
      {
        const wallet = draft.walletId ? await getWalletById(draft.walletId) : null;
        const job = wallet && await getActiveRelaySwap(wallet.address);
        if (wallet && job) {
          await loadRelay(wallet.address, job);
          return;
        }
        setRelayJob(null);
        setRelayStopping(false);
      }
      if (historyWalletId && draft.walletId !== historyWalletId)
        throw new Error(t('Previous operation requires reconciliation.'));
      const confirmed = await confirmRecordedSwap(draft);
      if (confirmed) {
        await finishSwap(confirmed.wallet.address, confirmed.txId);
        return;
      }

      const nextReview = await buildSwapReview({ ...draft, paidOrderId: historyOrderId });
      setReview(nextReview);
      setRentalPending(false);
    } catch (error) {
      setReview(null);
      if (error instanceof SavedSwapRentalError) {
        setRentalPending(false);
        setSavedRental(error);
        return;
      }
      if (error instanceof RentalDeliveryPendingError || error instanceof ConfirmationPendingError || error instanceof SwapSubmissionPendingError) {
        setRentalPending(true);
        return;
      }
      setRentalPending(false);
      if (error instanceof SwapFundingError) setFundingError(error);
      setErrorText(historyTxId && error instanceof TransactionFailedError
        ? t('{{operation}} failed on TRON.', { operation: t('Operation: Swap') })
        : getSwapConfirmErrorText(error));
    } finally {
      setLoading(false);
    }
  }, [afterApproval, confirmedNotice, finishSwap, historyApprovalTxId, historyOperationId, historyOrderId, historyRelayId,
    historyTxId, historyWalletId, loadRelay, t, triggerWalletDataRefresh]);

  const restoreRentalSwap = async (original: SavedSwapRentalError) => {
    setRecovering(true);
    try {
      await saveFourteenSwapDraft(await restoreSavedSwapDraft(original));
      await load();
    } catch {
      notice.showErrorNotice(t('Unable to restore the original swap.'));
    } finally { setRecovering(false); }
  };

  const confirmCloseUnsentSwap = (original: SavedSwapRentalError) => {
    Alert.alert(t('Close previous swap?'),
      t('This closes the unfinished swap locally. The rental payment and its history will remain; no refund is sent.'),
      [{ text: t('Cancel'), style: 'cancel' }, { text: t('Close previous swap'), style: 'destructive', onPress: () => {
        setRecovering(true);
        void closeDeliveredSwapRental(original)
          .then(load)
          .catch(error => notice.showNeutralNotice(error instanceof Error && error.message
            ? t('The previous swap cannot be closed yet. Check its status first.')
            : t('Previous operation requires reconciliation.')))
          .finally(() => setRecovering(false));
      } }],
    );
  };

  const loadBiometricsState = useCallback(async () => {
    try {
      const enabled = await getBiometricsEnabled();
      const compatible = await LocalAuthentication.hasHardwareAsync();
      const enrolled = await LocalAuthentication.isEnrolledAsync();
      const supported = await LocalAuthentication.supportedAuthenticationTypesAsync();

      setBiometricsEnabled(enabled);
      setBiometricAvailable(enabled && compatible && enrolled);

      if (supported.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) {
        setBiometricLabel(t('Face ID'));
        return;
      }

      if (supported.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) {
        setBiometricLabel(t('Fingerprint'));
        return;
      }

      setBiometricLabel(t('Biometrics'));
    } catch (error) {
      console.warn(error);
      setBiometricsEnabled(false);
      setBiometricAvailable(false);
      setBiometricLabel(t('Biometrics'));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!rentalPending || submitting || loading || refreshing) return;
    const timer = setTimeout(() => { void load(); }, 6500);
    return () => clearTimeout(timer);
  }, [load, loading, refreshing, rentalPending, submitting]);

  useEffect(() => {
    void loadBiometricsState();
  }, [loadBiometricsState]);

  useEffect(() => {
    setChromeHidden(passcodeOpen);
  }, [passcodeOpen, setChromeHidden]);

  useEffect(() => {
    return () => {
      setChromeHidden(false);
      if (!preserveNoticeOnExitRef.current) {
        notice.hideNotice();
      }
      preserveNoticeOnExitRef.current = false;
    };
  }, [notice, setChromeHidden]);

  const handleRefresh = useCallback(async () => {
    try {
      setRefreshing(true);
      await load();
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  const leaveToWallet = useCallback(() => {
    preserveNoticeOnExitRef.current = true;
    if (focusedRef.current) {
      focusedRef.current = false;
      router.replace('/wallet');
    }
  }, [router]);

  const continueInBackground = useCallback(() => {
    if (preparingRelay) return;
    if (!submission.current?.sendToBackground()) leaveToWallet();
  }, [leaveToWallet, preparingRelay]);

  const swapProgressMessage = t('In progress: {{operation}}. Do not submit it again.', { operation: t(operationLabels.swap) });
  const performSwap = useCallback(async () => {
    if (!review || submission.current || !focusedRef.current) return;
    if (isSwapSubmissionActive(review.wallet.address)) {
      notice.showNeutralNotice(swapProgressMessage, 4500);
      leaveToWallet();
      return;
    }
    if (review.expiresAt <= Date.now()) {
      notice.showNeutralNotice(t('Transaction fee expired. Refresh before approval.'), 3200);
      await load();
      return;
    }
    let requoteMessage: string | undefined;
    let clearProgress: (() => void) | undefined;
    const wallet = review.wallet.address;
    const { tokenId, symbol } = review.inputToken;
    const amount = review.amountIn.replace(/^(0+)(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
    const principal = { tokenId, symbol, amount,
      intent: JSON.stringify([tokenId, review.outputToken.tokenId, amount, review.slippage]) };
    const job = startApprovedOperationWithDebit(wallet, 'swap', principal, async ({ isBackground, sendToBackground }, debit) => {
      try {
        const result = await executeSwap({
          feeApproval: review.feeApproval,
          expiresAt: review.expiresAt,
          usesPermit: review.usesPermit,
          route: review.route,
          amountIn: review.amountIn,
          slippage: review.slippage,
          sourceToken: review.inputToken,
          walletId: review.wallet.id,
          feeLimitSun: review.resources.swap?.recommendedFeeLimitSun,
          approvalFeeLimitSun: review.resources.approval?.recommendedFeeLimitSun,
          approvalBandwidth: review.resources.approval?.estimatedBandwidth,
          swapBandwidth: review.resources.swap?.estimatedBandwidth,
          swapAfterApproval: review.resources.swap ?? undefined,
          onProgress(progress) {
            if (!isBackground() && focusedRef.current) setApprovalStatusMessage(progress.message);
          },
        });

        debit?.complete();
        // History refresh uses the actual transfers observed on-chain. A route
        // quote is not evidence of the received amount.
        await finishSwap(wallet, result.txid, isBackground);
      } catch (error) {
        if (error instanceof SwapEnergyRequoteError) {
          // The principal was not sent. A paid rental remains in the durable
          // journal and load() can only reuse that same order.
          debit?.notSubmitted();
          if (focusedRef.current && !isBackground()) requoteMessage = t(error.message);
          else notice.showNeutralNotice(t(error.message), 4500);
          return;
        }
        if (error instanceof ConfirmationPendingError) {
          debit?.waitForReceipt(error.txId);
          sendToBackground();
          // A token approval is not the swap; retain its resumable state.
          notice.showNotice({ type: 'neutral', message: t('Confirmation is pending. Do not send another payment.'),
            duration: 3000, persistOnRouteChange: true });
          return;
        }
        if (error instanceof RentalDeliveryPendingError) {
          debit?.waitForRental(error.orderId);
          if (focusedRef.current && !isBackground()) setRentalPending(true);
          notice.showNeutralNotice(t('Confirmation is pending. Do not send another payment.'), 4500);
          return;
        }
        if (error instanceof RentalDeliveryFailedError) {
          if (error.status === 'paused') debit?.waitForRental(error.orderId);
          else debit?.complete();
          notice.showOperationResult(`rental:${error.orderId}`, 'error',
            t('{{operation}} was not sent. Check the original rental order.', { operation: t('Operation: Swap') }), wallet);
          return;
        }
        if (error instanceof TransactionFailedError) {
          debit?.complete();
          const approval = await getRecordedTransfer(`operation:${review.wallet.address}:swap:approval`).catch(() => null);
          const operation = t(approval?.txId === error.txId ? 'Operation: Token approval' : 'Operation: Swap');
          notice.showOperationResult(error.txId, 'error', t('{{operation}} failed on TRON.', { operation }), wallet);
          sendToBackground();
          return;
        }
        const message = error instanceof Error ? t(error.message) : t('Swap failed.');
        if (focusedRef.current && !isBackground()) {
          setReview(null);
          setErrorText(message);
        }
        notice.showOperationError(wallet, message, t('Swap failed.'));
        await debit?.reconcileFailure(async () => operationHashFromJournal(
          await getRecordedTransfer(`operation:${wallet}:swap:swap`), review.feeApproval.operationId,
        ));
      }
    }, () => {
      clearProgress = notice.showOperationProgress(swapProgressMessage);
      leaveToWallet();
    }, pendingDebits, { manualBackground: usesDurableSwapRelay(review.feeApproval) });
    if (!job) {
      notice.showNeutralNotice(swapProgressMessage, 4500);
      return;
    }
    preserveNoticeOnExitRef.current = true;
    submission.current = job;
    setSubmitting(true);
    setApprovalStatusTitle(t('Starting swap'));
    setApprovalStatusMessage(t('Submitting your swap to the network...'));
    try {
      await job.done;
    } finally {
      clearProgress?.();
      submission.current = null;
      setSubmitting(false);
      setApprovalStatusTitle('');
      setApprovalStatusMessage('');
      notifyReceiptBroadcastAcknowledged();
    }
    // Rebuild only after the active submission lock is released. The new
    // review never retries the send or the rental payment.
    if (requoteMessage && focusedRef.current) {
      notice.showNeutralNotice(requoteMessage, 4500);
      await load();
    }
  }, [finishSwap, leaveToWallet, load, notice, review, swapProgressMessage, t]);

  const handlePasscodeSubmit = useCallback(async () => {
    if (submitting || passcodeDigits.length !== 6) return;

    try {
      const ok = await verifyPasscode(passcodeDigits);

      if (!ok) {
        setPasscodeError(t('Wrong passcode.'));
        setPasscodeDigits('');
        return;
      }

      setPasscodeOpen(false);
      setPasscodeEntryOpen(false);
      setPasscodeDigits('');
      setPasscodeError('');

      await performSwap();
    } catch (error) {
      console.warn(error);
      setPasscodeError(t('Failed to verify passcode.'));
      setPasscodeDigits('');
    }
  }, [passcodeDigits, performSwap, submitting, t]);

  useEffect(() => {
    if (passcodeOpen && passcodeDigits.length === 6) {
      void handlePasscodeSubmit();
    }
  }, [handlePasscodeSubmit, passcodeDigits, passcodeOpen]);

  const handleReject = useCallback(async () => {
    if (submitting) return;
    preserveNoticeOnExitRef.current = true;
    await clearFourteenSwapDraft();
    notice.showNeutralNotice(t('Swap rejected by user.'), 2200);
    goBackOrReplace(router, { fallback: '/swap' });
  }, [notice, router, submitting, t]);

  const handlePasscodeDigitPress = useCallback((digit: string) => {
    if (submitting) return;
    setPasscodeError('');
    setPasscodeDigits((prev) => (prev.length >= 6 ? prev : `${prev}${digit}`));
  }, [submitting]);

  const handlePasscodeBackspace = useCallback(() => {
    if (submitting) return;
    setPasscodeError('');
    setPasscodeDigits((prev) => prev.slice(0, -1));
  }, [submitting]);

  const closeApprovalAuth = useCallback(() => {
    setPasscodeOpen(false);
    setPasscodeEntryOpen(false);
    setPasscodeDigits('');
    setPasscodeError('');
  }, []);

  const openPasscodeEntry = useCallback(() => {
    setPasscodeError('');
    setPasscodeDigits('');
    setPasscodeOpen(true);
    setPasscodeEntryOpen(true);
  }, []);

  const closePasscodeEntry = useCallback(() => {
    closeApprovalAuth();
  }, [closeApprovalAuth]);

  const handleBiometricApproval = useCallback(async () => {
    if (!canUseBiometrics) {
      openPasscodeEntry();
      return;
    }

    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: t('Confirm Swap'),
        fallbackLabel: t('Use Passcode'),
        cancelLabel: t('Cancel'),
      });

      if (!result.success) {
        if (result.error === 'user_fallback') {
          openPasscodeEntry();
        }
        return;
      }

      setPasscodeOpen(false);
      setPasscodeEntryOpen(false);
      setPasscodeDigits('');
      setPasscodeError('');

      await performSwap();
    } catch (error) {
      console.warn(error);
    }
  }, [canUseBiometrics, openPasscodeEntry, performSwap, t]);

  const openApprovalAuth = useCallback(() => {
    setPasscodeError('');
    setPasscodeDigits('');

    if (!canUseBiometrics) {
      setPasscodeEntryOpen(true);
      setPasscodeOpen(true);
      return;
    }

    void handleBiometricApproval();
  }, [canUseBiometrics, handleBiometricApproval]);

  const handleApprove = useCallback(async () => {
    if (loading || refreshing || submitting || passcodeOpen) return;
    if (rentalPending) {
      await load();
      return;
    }
    if (!review) return;
    if (isSwapSubmissionActive(review.wallet.address)) {
      notice.showNeutralNotice(swapProgressMessage, 4500);
      return;
    }
    if (review.expiresAt <= Date.now()) {
      notice.showNeutralNotice(t('Transaction fee expired. Refresh before approval.'), 3200);
      await load();
      return;
    }
    openApprovalAuth();
  }, [load, loading, notice, openApprovalAuth, passcodeOpen, refreshing, rentalPending, review, submitting, swapProgressMessage, t]);


  if (loading && !review && !rentalPending) {
    return <ScreenLoadingState label={t('Loading swap confirmation...')} />;
  }

  return (
    <SafeAreaView style={styles.safe} edges={['left', 'right']}>
      <View style={styles.screen}>
        <ScreenLoadingOverlay
          visible={refreshing || briefApprovalOverlay}
          title={
            refreshing
              ? t('Refreshing confirmation')
              : approvalStatusTitle || t('Processing')
          }
          message={refreshing ? t('Updating swap review...') : [pendingDebitLabel, approvalStatusMessage].filter(Boolean).join('\n')}
        />
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.content,
            { paddingTop: navInsets.top, paddingBottom: contentBottomInset + 22 },
          ]}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void handleRefresh()}
              tintColor={colors.accent}
              colors={[colors.accent]}
              progressBackgroundColor={colors.bg}
            />
          }
        >
          <ScreenBrow label={t('Swap via SUN.io')} variant="back" />

          {savedRental ? (
            <View style={styles.noticeCard}>
              <Text style={styles.noticeCardText}>{t(savedRental.rentalExpired
                ? 'The paid rental expired before the swap was sent. You can close this swap without paying again.'
                : savedRental.signed ? 'Confirmation is pending. Do not send another payment.' : savedRental.canResume
                ? 'The previous swap has a paid rental. Resume it without paying again, or close it if it was not sent.'
                : 'The saved rental no longer covers this swap. No new payment was sent.')}</Text>
              {savedRental.canResume ? (
                <TouchableOpacity accessibilityRole="button" style={styles.secondaryButton} disabled={recovering}
                  onPress={() => void restoreRentalSwap(savedRental)}>
                  <Text style={styles.secondaryButtonText}>{t(savedRental.signed ? 'Check status' : 'Resume previous swap').toUpperCase()}</Text>
                </TouchableOpacity>
              ) : null}
              {!savedRental.signed ? (
                <TouchableOpacity accessibilityRole="button" style={styles.secondaryButton} disabled={recovering}
                  onPress={() => confirmCloseUnsentSwap(savedRental)}>
                  <Text style={styles.secondaryButtonText}>{t('Close previous swap').toUpperCase()}</Text>
                </TouchableOpacity>
              ) : null}
              {recovering ? <ActivityIndicator color={colors.accent} /> : null}
            </View>
          ) : rentalPending ? (
            <View style={styles.noticeCard}>
              <Text style={styles.noticeCardText}>{t(relayStopping
                ? 'Swap stopped. Checking transactions already submitted.'
                : 'Confirmation is pending. Do not send another payment.')}</Text>
              {historyCancel === '1' && relayJob && !relayStopping ? (
                <Text style={styles.noticeCardText}>{t('You can stop remaining steps. Already submitted transactions cannot be recalled.')}</Text>
              ) : null}
              <TouchableOpacity activeOpacity={0.9} style={styles.secondaryButton}
                disabled={loading || refreshing || submitting} onPress={() => void handleRefresh()}>
                <Text style={styles.secondaryButtonText}>{t('Check status').toUpperCase()}</Text>
              </TouchableOpacity>
              <TouchableOpacity activeOpacity={0.9} style={styles.secondaryButton} onPress={continueInBackground}>
                <Text style={styles.secondaryButtonText}>{t('Continue in background').toUpperCase()}</Text>
              </TouchableOpacity>
              {relayJob && !relayStopping ? <TouchableOpacity activeOpacity={0.9} style={styles.secondaryButton}
                disabled={loading || refreshing || submitting || recovering} onPress={() => {
                  Alert.alert(t('Cancel operation'), t('You can stop remaining steps. Already submitted transactions cannot be recalled.'),
                    [{ text: t('Keep waiting'), style: 'cancel' }, {
                      text: t('Cancel operation'), style: 'destructive', onPress: () => {
                        void (async () => {
                          setRecovering(true);
                          try {
                            const result = await getRelaySwapStatus(relayJob.wallet, relayJob.job, true);
                            if (result && relayStatusUnresolved(relayJob.job, result) &&
                                (result.stopRequested || result.state === 'cancelled')) {
                              setRelayStopping(true);
                              return;
                            }
                            if (result?.state !== 'cancelled') {
                              notice.showNeutralNotice(t('The previous swap cannot be closed yet. Check its status first.'), 3200);
                              return;
                            }
                            pendingDebits.settleReceipt(relayJob.wallet, 'swap', relayJob.job.txId, 'failed');
                            await finalizeCancelledRelay(relayJob.wallet, relayJob.job, result);
                            setRelayJob(null);
                            leaveToWallet();
                          } catch {
                            notice.showNeutralNotice(t('The previous swap cannot be closed yet. Check its status first.'), 3200);
                          } finally { setRecovering(false); }
                        })();
                      },
                    }]);
                }}>
                <Text style={styles.secondaryButtonText}>{t('Cancel operation').toUpperCase()}</Text>
              </TouchableOpacity> : null}
            </View>
          ) : errorText || !review ? (
            <View style={styles.errorWrap}>
              <Text style={styles.errorText}>{errorText || t('Unable to build swap review.')}</Text>
              {fundingError ? (
                <>
                  <Text style={styles.noticeCardText}>{t('TRX Available')}: {formatOperationSun(fundingError.balanceSun)} TRX</Text>
                  <Text style={styles.noticeCardText}>{t('TRX required (estimated)')}: {formatOperationSun(fundingError.requiredSun)} TRX</Text>
                </>
              ) : null}
              <TouchableOpacity accessibilityRole="button" style={styles.secondaryButton}
                disabled={loading || refreshing || submitting} onPress={() => void handleRefresh()}>
                <Text style={styles.secondaryButtonText}>{t('Check status').toUpperCase()}</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <>
              <View style={styles.heroCard}>
                <Image
                  source={{ uri: review.outputToken.logo }}
                  style={styles.heroWatermark}
                  contentFit="contain"
                />

                <Text style={styles.heroWalletName}>{review.wallet.name}</Text>
                <Text style={styles.heroWalletAddress}>{review.wallet.address}</Text>

                <View style={styles.heroMetricRow}>
                  <View style={[styles.heroMetricCard, styles.heroMetricCardSpend]}>
                    <Text style={[styles.heroMetricLabel, styles.heroMetricLabelSpend]}>{t('SPEND')}</Text>
                    <Text style={[styles.heroMetricValue, styles.heroMetricValueSpend]}>
                      {formatCompactHeroAmount(review.amountIn)}
                    </Text>
                    <View style={styles.heroMetricTokenRow}>
                      <Image
                        source={{ uri: review.inputToken.logo }}
                        style={styles.heroMetricTokenLogo}
                        contentFit="contain"
                      />
                      <Text style={styles.heroMetricToken}>{review.inputToken.symbol}</Text>
                    </View>
                  </View>

                  <View style={[styles.heroMetricCard, styles.heroMetricCardReceive]}>
                    <Text style={[styles.heroMetricLabel, styles.heroMetricLabelReceive]}>{t('RECEIVE')}</Text>
                    <Text style={[styles.heroMetricValue, styles.heroMetricValueReceive]}>
                      {formatCompactHeroAmount(review.expectedOut)}
                    </Text>
                    <View style={styles.heroMetricTokenRow}>
                      <Image
                        source={{ uri: review.outputToken.logo }}
                        style={styles.heroMetricTokenLogo}
                        contentFit="contain"
                      />
                      <Text style={styles.heroMetricToken}>{review.outputToken.symbol}</Text>
                    </View>
                  </View>
                </View>

                <View style={styles.heroMetaRow}>
                  <Text style={styles.heroMetaLabel}>{t('Minimum out')}</Text>
                  <Text style={styles.heroMetaValue}>
                    {review.minReceived} {review.outputToken.symbol}
                  </Text>
                </View>
              </View>

              <TouchableOpacity
                activeOpacity={0.9}
                style={[
                  styles.primaryButton,
                  (submitting || review.wallet.kind === 'watch-only') && styles.primaryButtonDisabled,
                ]}
                onPress={submitting ? continueInBackground : () => void handleApprove()}
                disabled={preparingRelay || !submitting && (refreshing || loading || review.wallet.kind === 'watch-only')}
              >
                {submitting ? (
                  <Text style={styles.primaryButtonText} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.78}>
                    {t(preparingRelay ? 'Preparing swap...' : 'Continue in background').toUpperCase()}
                  </Text>
                ) : (
                  <Text
                    style={styles.primaryButtonText}
                    numberOfLines={2}
                    adjustsFontSizeToFit
                    minimumFontScale={0.78}
                  >
                    {t('Sign transaction')}
                  </Text>
                )}
              </TouchableOpacity>

              <View style={styles.sectionBlock}>
                <Text style={styles.sectionEyebrow}>{t('SWAP REVIEW')}</Text>
                <View style={styles.detailCard}>
                  <View style={styles.detailRowFirst}>
                    <Text style={styles.detailLabel}>{t('From')}</Text>
                    <Text style={styles.detailValue}>{review.inputToken.symbol}</Text>
                  </View>

                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('To')}</Text>
                    <Text style={styles.detailValue}>{review.outputToken.symbol}</Text>
                  </View>

                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('Route')}</Text>
                    <Text style={styles.detailValue}>{review.route.routeLabel}</Text>
                  </View>

                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('Path')}</Text>
                    <Text style={styles.detailValue}>{review.route.symbols.join(' → ')}</Text>
                  </View>

                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('Provider')}</Text>
                    <Text style={styles.detailValue}>{review.route.providerName}</Text>
                  </View>

                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('PRICE IMPACT')}</Text>
                    <Text style={styles.detailValue}>{review.route.impactLabel}</Text>
                  </View>

                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('Slippage')}</Text>
                    <Text style={styles.detailValue}>{review.slippage}%</Text>
                  </View>

                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('Approve')}</Text>
                    <Text
                      style={[
                        styles.detailValue,
                        review.approvalRequired ? styles.detailValueAccent : null,
                      ]}
                    >
                      {review.approvalRequired ? t('Required before swap') : t('Already approved')}
                    </Text>
                  </View>

                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('Estimated total fee')}</Text>
                    <Text style={styles.detailValueAccent}>
                      {feeText}
                    </Text>
                  </View>
                  {!review.feeApproval.rentalFallbackSun && process.env.EXPO_PUBLIC_WALLET_SWAP_RELAY === 'true' && !review.feeApproval.reuseRentalFromOperationId &&
                    !review.feeApproval.reuseApprovalFromOperationId ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailLabel}>{t('Maximum total fee')}</Text>
                        <Text style={styles.detailValue}>{formatOperationSun(review.feeApproval.maxFeeSun)} TRX</Text>
                      </View>
                  ) : null}
                  <OperationFeeDetails plan={review.feeApproval} rowStyle={styles.detailRow}
                    labelStyle={styles.detailLabel} valueStyle={styles.detailValue} />
                  {review.feeApproval.reuseRentalFromOperationId ? (
                    <Text style={styles.noticeCardText}>{t('Rental already paid. No second rental payment.')}</Text>
                  ) : null}
                  {review.feeApproval.quote ? (
                    <View style={styles.detailRow}>
                      <Text style={styles.detailLabel}>{t('Energy')} / {t('Bandwidth')}</Text>
                      <Text style={styles.detailValue}>
                        {review.feeApproval.quote.energyQuantity.toLocaleString()} / {(review.feeApproval.quote.bandwidthQuantity ?? 0).toLocaleString()}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </View>

              {review.wallet.kind === 'watch-only' ? (
                <View style={styles.noticeCard}>
                  <Text style={styles.noticeCardText}>
                    {t('Watch-only wallet cannot sign swap. Switch to a full-access wallet first.')}
                  </Text>
                </View>
              ) : null}

              {!preparingRelay ? <TouchableOpacity
                activeOpacity={0.9}
                style={styles.secondaryButton}
                onPress={() => {
                  if (submitting || rentalPending) continueInBackground();
                  else if (review.feeApproval.reuseRentalFromOperationId && review.feeApproval.quote?.orderId)
                    confirmCloseUnsentSwap(new SavedSwapRentalError(review.wallet.id, review.feeApproval.quote.orderId,
                      review.feeApproval.reuseRentalFromOperationId, true));
                  else void handleReject();
                }}
              >
                <Text
                  style={styles.secondaryButtonText}
                  numberOfLines={2}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                >
                  {submitting || rentalPending ? t('Continue in background').toUpperCase() :
                    review.feeApproval.reuseRentalFromOperationId ? t('Close previous swap').toUpperCase() : t('REJECT')}
                </Text>
              </TouchableOpacity> : null}
            </>
          )}
        </ScrollView>

        <ApprovalAuthModal
          visible={passcodeOpen}
          eyebrow={t('Swap via SUN.io')}
          actionLabel={t('Sign transaction')}
          passcodeError={passcodeError}
          digitsLength={passcodeDigits.length}
          canUseBiometrics={canUseBiometrics}
          biometricLabel={biometricLabel}
          passcodeEntryOpen={passcodeEntryOpen}
          submitting={submitting}
          onRequestClose={closeApprovalAuth}
          onOpenPasscode={openPasscodeEntry}
          onClosePasscode={closePasscodeEntry}
          onDigitPress={handlePasscodeDigitPress}
          onBackspacePress={handlePasscodeBackspace}
          onBiometricPress={() => void handleBiometricApproval()}
        />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.bg,
  },

  screen: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingHorizontal: layout.screenPaddingX,
  },

  scroll: {
    flex: 1,
  },

  content: {
    flexGrow: 1,
  },

  heroCard: {
    marginTop: 0,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: 'rgba(255,105,0,0.08)',
    padding: 16,
    overflow: 'hidden',
    position: 'relative',
    gap: 10,
  },

  heroWatermark: {
    position: 'absolute',
    top: 10,
    right: 10,
    width: 120,
    height: 120,
    opacity: 0.05,
  },

  heroWalletName: {
    color: colors.white,
    fontSize: 18,
    lineHeight: 24,
    fontFamily: 'Sora_700Bold',
  },

  heroWalletAddress: {
    color: colors.textDim,
    fontSize: 12,
    lineHeight: 18,
    fontFamily: 'Sora_600SemiBold',
  },

  heroAmountRow: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 10,
  },

  heroMetricRow: {
    marginTop: 10,
    flexDirection: 'row',
    gap: 10,
  },

  heroMetricCard: {
    flex: 1,
    minHeight: 96,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    backgroundColor: 'rgba(255,255,255,0.04)',
    paddingHorizontal: 12,
    paddingVertical: 12,
    justifyContent: 'space-between',
    gap: 6,
  },

  heroMetricCardSpend: {
    borderColor: 'rgba(255,48,73,0.18)',
    backgroundColor: 'rgba(255,48,73,0.08)',
  },

  heroMetricCardReceive: {
    borderColor: 'rgba(24,224,58,0.18)',
    backgroundColor: 'rgba(24,224,58,0.08)',
  },

  heroMetricLabel: {
    fontSize: 10,
    lineHeight: 13,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.5,
  },

  heroMetricLabelSpend: {
    color: colors.red,
  },

  heroMetricLabelReceive: {
    color: colors.green,
  },

  heroMetricValue: {
    fontSize: 22,
    lineHeight: 26,
    fontFamily: 'Sora_700Bold',
    color: colors.white,
  },

  heroMetricValueSpend: {
    color: colors.red,
  },

  heroMetricValueReceive: {
    color: colors.green,
  },

  heroMetricTokenRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },

  heroMetricTokenLogo: {
    width: 18,
    height: 18,
    borderRadius: radius.pill,
  },

  heroMetricToken: {
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 15,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.4,
  },

  heroMetaRow: {
    marginTop: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },

  heroMetaLabel: {
    color: colors.accent,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.5,
  },

  heroMetaValue: {
    color: colors.white,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_700Bold',
  },

  detailCard: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.surfaceSoft,
    overflow: 'hidden',
  },

  detailRowFirst: {
    minHeight: 50,
    paddingHorizontal: 14,
    paddingVertical: 11,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 16,
  },

  detailRow: {
    minHeight: 50,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderTopWidth: 1,
    borderTopColor: colors.lineSoft,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 16,
  },

  detailLabel: {
    color: colors.textDim,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
    flexShrink: 0,
  },

  detailValue: {
    flex: 1,
    color: colors.white,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: 'Sora_700Bold',
    textAlign: 'right',
  },

  detailValueAccent: {
    color: colors.accent,
  },
  sectionBlock: {
    marginTop: 16,
    gap: 8,
  },
  sectionEyebrow: {
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.5,
  },

  infoRow: {
    marginTop: 12,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: 'rgba(255,105,0,0.06)',
    paddingHorizontal: 14,
    paddingVertical: 12,
  },

  infoRowText: {
    color: colors.textSoft,
    fontSize: 13,
    lineHeight: 20,
    fontFamily: 'Sora_600SemiBold',
  },
  infoRowTextRisk: {
    color: colors.red,
  },

  noticeCard: {
    marginTop: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: 'rgba(255,105,0,0.06)',
    padding: 14,
  },

  noticeCardText: {
    color: colors.white,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: 'Sora_600SemiBold',
  },

  actions: {
    marginTop: 18,
    flexDirection: 'row',
    gap: 12,
  },

  secondaryButton: {
    marginTop: 14,
    minHeight: layout.buttonHeight,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    backgroundColor: 'rgba(255,255,255,0.04)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  secondaryButtonText: {
    textTransform: 'uppercase',
    color: colors.white,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: 'Sora_700Bold',
    textAlign: 'center',
    alignSelf: 'stretch',
    flexShrink: 1,
  },

  primaryButton: {
    marginTop: 14,
    minHeight: layout.buttonHeight,
    borderRadius: radius.sm,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },

  primaryButtonDisabled: {
    backgroundColor: 'rgba(255,105,0,0.34)',
  },

  primaryButtonText: {
    textTransform: 'uppercase',
    color: colors.white,
    fontSize: 13,
    lineHeight: 17,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.7,
    textAlign: 'center',
    alignSelf: 'stretch',
    flexShrink: 1,
  },

  errorWrap: {
    marginTop: 0,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(255,48,73,0.18)',
    backgroundColor: 'rgba(255,48,73,0.08)',
    padding: 16,
  },

  errorText: {
    color: colors.red,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: 'Sora_600SemiBold',
  },

  authModalSafe: {
    flex: 1,
    backgroundColor: colors.bg,
  },

  authOverlay: {
    flex: 1,
    backgroundColor: colors.bg,
  },

  authScreen: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: layout.screenPaddingX,
  },

  authContent: {
    gap: 18,
  },

  authTitle: {
    color: colors.white,
    fontSize: 30,
    lineHeight: 36,
    fontFamily: 'Sora_700Bold',
  },

  authTitleAccent: {
    color: colors.accent,
  },

  authLead: {
    color: colors.textSoft,
    fontSize: 15,
    lineHeight: 22,
  },

  authCard: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.surfaceSoft,
    padding: 16,
    gap: 14,
  },

  authCardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },

  authCardErrorText: {
    flex: 1,
    textAlign: 'right',
    color: colors.red,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_700Bold',
  },

  dotsRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 10,
  },

  dot: {
    width: 12,
    height: 12,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: 'transparent',
  },

  dotFilled: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },

  authCancelButton: {
    minHeight: layout.buttonHeight,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    backgroundColor: 'rgba(255,255,255,0.04)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  resourcesInlineRow: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: colors.lineSoft,
  },

  resourceInlineCol: {
    gap: 6,
  },

  resourceInlineLabel: {
    color: colors.textDim,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
  },
  resourceInlineLabelRisk: {
    color: colors.red,
  },

  resourceBarTrack: {
    height: 8,
    borderRadius: 999,
    overflow: 'hidden',
    backgroundColor: 'rgba(255,255,255,0.08)',
    position: 'relative',
  },
  resourceBarTrackRisk: {
    backgroundColor: 'rgba(255,48,73,0.14)',
  },

  resourceBarAvailable: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(24,224,58,0.18)',
  },
  resourceBarAvailableRisk: {
    backgroundColor: 'rgba(255,48,73,0.12)',
  },

  resourceBarUsed: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    backgroundColor: colors.accent,
    borderRadius: 999,
  },

  authCancelButtonText: {
    textTransform: 'uppercase',
    color: colors.white,
    fontSize: 15,
    lineHeight: 18,
    fontFamily: 'Sora_700Bold',
  },
});
