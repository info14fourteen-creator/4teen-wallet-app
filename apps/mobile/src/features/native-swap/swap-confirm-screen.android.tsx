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
import ScreenLoadingState from '../../ui/screen-loading-state';
import ApprovalAuthModal from '../../ui/approval-auth-modal';
import { useNavigationInsets } from '../../ui/navigation';
import { useBottomInset } from '../../ui/use-bottom-inset';
import useChromeLoading from '../../ui/use-chrome-loading';
import { goBackOrReplace } from '../../ui/safe-back';
import { colors, layout, radius } from '../../theme/tokens';
import { useNotice } from '../../notice/notice-provider';
import { translateNow, useI18n } from '../../i18n';
import {
  TRX_TOKEN_ID,
  clearWalletRuntimeCaches,
  prependTokenHistoryCacheItem,
  prependWalletHistoryCacheItem,
} from '../../services/tron/api';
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
  type FourteenSwapReview,
} from '../../services/swap/sunio';
import {
  getBiometricsEnabled,
  verifyPasscode,
} from '../../security/local-auth';
import { useWalletSession } from '../../wallet/wallet-session';
import { completeEnergyRental, RentalDeliveryPendingError } from '../../services/energy-resale';
import { notifyReceiptBroadcastAcknowledged } from '../../notice/receipt-monitor-events';
import { ConfirmationPendingError, TransactionFailedError } from '../../services/wallet/confirmation-poll';
import { getRecordedTransfer } from '../../services/wallet/recorded-transfer';
import { operationLabels } from '../../services/wallet/operation-receipts';
import { SwapEnergyRequoteError } from '../../services/wallet/contract-operation';
import { isSwapSubmissionActive, startSwapSubmission, SwapSubmissionPendingError } from '../../services/swap/submission';

function decimalToRaw(amount: string, decimals: number) {
  const safe = String(amount || '').replace(',', '.').trim();

  if (!/^\d+(\.\d*)?$/.test(safe)) {
    return '0';
  }

  const [wholePart, fractionPart = ''] = safe.split('.');
  const paddedFraction = fractionPart.padEnd(decimals, '0').slice(0, decimals);
  const normalized = `${wholePart}${paddedFraction}`.replace(/^0+(?=\d)/, '');

  return normalized || '0';
}

function buildTronscanTxUrl(txHash: string) {
  return `https://tronscan.org/#/transaction/${txHash}`;
}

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
  const { historyWalletId, historyOrderId, historyTxId, historyApprovalTxId, historyOperationId, afterApproval } = useLocalSearchParams<{
    historyWalletId?: string; historyOrderId?: string; historyTxId?: string;
    historyApprovalTxId?: string; historyOperationId?: string; afterApproval?: string;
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
  const [errorText, setErrorText] = useState('');
  const [fundingError, setFundingError] = useState<SwapFundingError | null>(null);
  const [rentalPending, setRentalPending] = useState(false);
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
  const submission = useRef<ReturnType<typeof startSwapSubmission<void>>>(null);
  const [approvalStatusTitle, setApprovalStatusTitle] = useState('');
  const [approvalStatusMessage, setApprovalStatusMessage] = useState('');
  const preserveNoticeOnExitRef = useRef(false);
  const canUseBiometrics = biometricAvailable && biometricsEnabled;

  useChromeLoading(loading || refreshing);

  const approvalProcessing = !passcodeOpen && submitting;
  const briefApprovalOverlay = useBriefOperationOverlay(approvalProcessing);

  const finishSwap = useCallback(async (wallet: string, txId: string, isBackground: () => boolean = () => false) => {
    clearWalletRuntimeCaches(wallet);
    triggerWalletDataRefresh();
    preserveNoticeOnExitRef.current = true;
    const message = t('{{operation}} confirmed on TRON.', { operation: t('Operation: Swap') });
    confirmedNotice(txId, message, '/wallet', isBackground());
    await completeEnergyRental('swap', wallet, txId).catch(error => console.warn('[4TEEN] Swap cleanup pending', error));
  }, [confirmedNotice, t, triggerWalletDataRefresh]);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setErrorText('');
      setFundingError(null);
      setSavedRental(null);
      setRentalPending(false);

      if (historyTxId) {
        if (!historyWalletId) throw new Error(t('Previous operation requires reconciliation.'));
        const result = await checkHistorySwapTransaction(historyWalletId, historyTxId);
        if (result.recorded) await finishSwap(result.wallet.address, result.txId);
        else {
          preserveNoticeOnExitRef.current = true;
          confirmedNotice(result.txId, t('{{operation}} confirmed on TRON.', { operation: t('Operation: Swap') }), '/wallet');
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
  }, [afterApproval, confirmedNotice, finishSwap, historyApprovalTxId, historyOperationId, historyOrderId, historyTxId, historyWalletId, t]);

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
    if (!submission.current?.sendToBackground()) leaveToWallet();
  }, [leaveToWallet]);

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
    let needsRequote = false;
    let clearProgress: (() => void) | undefined;
    const job = startSwapSubmission(review.wallet.address, async ({ isBackground, sendToBackground }) => {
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
        swapAfterApproval: review.resources.swap ?? undefined,
        onProgress(progress) {
          if (!isBackground() && focusedRef.current) setApprovalStatusMessage(progress.message);
        },
      });

      await finishSwap(review.wallet.address, result.txid, isBackground);
      const timestamp = Date.now();
      const explorerUrl = buildTronscanTxUrl(result.txid);
      const sourceAmountRaw = decimalToRaw(review.amountIn, review.inputToken.decimals);
      const sourceAmountFormatted = `-${review.amountIn}`;
      const outputAmountRaw = String(review.route.expectedOutRaw || '0');
      const outputAmountFormatted = `+ ${review.expectedOut}`;

      try {
        await prependWalletHistoryCacheItem(review.wallet.address, {
          id: `${review.inputToken.tokenId}:${result.txid}:SEND:${sourceAmountRaw}`,
          txHash: result.txid,
          type: 'OUT',
          displayType: 'SEND',
          amountRaw: sourceAmountRaw,
          amountFormatted: sourceAmountFormatted,
          timestamp,
          from: review.wallet.address,
          counterpartyLabel: review.route.providerName,
          isKnownContact: false,
          tronscanUrl: explorerUrl,
          tokenId: review.inputToken.tokenId,
          tokenName: review.inputToken.name || review.inputToken.symbol,
          tokenSymbol: review.inputToken.symbol,
          tokenLogo: review.inputToken.logo || undefined,
        });

        await prependTokenHistoryCacheItem(review.wallet.address, review.inputToken.tokenId, {
          id: `${result.txid}:source`,
          txHash: result.txid,
          type: 'OUT',
          displayType: 'SEND',
          amountRaw: sourceAmountRaw,
          amountFormatted: sourceAmountFormatted,
          timestamp,
          from: review.wallet.address,
          counterpartyLabel: review.route.providerName,
          isKnownContact: false,
          tronscanUrl: explorerUrl,
        });

        await prependWalletHistoryCacheItem(review.wallet.address, {
          id: `${review.outputToken.tokenId}:${result.txid}:RECEIVE:${outputAmountRaw}`,
          txHash: result.txid,
          type: 'IN',
          displayType: 'RECEIVE',
          amountRaw: outputAmountRaw,
          amountFormatted: outputAmountFormatted,
          timestamp,
          to: review.wallet.address,
          counterpartyLabel: review.route.providerName,
          isKnownContact: false,
          tronscanUrl: explorerUrl,
          tokenId: review.outputToken.tokenId,
          tokenName:
            review.outputToken.name ||
            (review.outputToken.tokenId === TRX_TOKEN_ID ? 'TRON' : review.outputToken.symbol),
          tokenSymbol: review.outputToken.symbol,
          tokenLogo: review.outputToken.logo || undefined,
        });

        await prependTokenHistoryCacheItem(review.wallet.address, review.outputToken.tokenId, {
          id: `${result.txid}:output`,
          txHash: result.txid,
          type: 'IN',
          displayType: 'RECEIVE',
          amountRaw: outputAmountRaw,
          amountFormatted: outputAmountFormatted,
          timestamp,
          to: review.wallet.address,
          counterpartyLabel: review.route.providerName,
          isKnownContact: false,
          tronscanUrl: explorerUrl,
        });
      } catch (error) {
        console.warn('[4TEEN] Swap history refresh pending', error);
      }
      } catch (error) {
        if (error instanceof SwapEnergyRequoteError) {
          if (focusedRef.current && !isBackground()) needsRequote = true;
          else notice.showNeutralNotice(t('Swap resources changed. Review the updated fee. No rental payment was sent.'), 4500);
          return;
        }
        if (error instanceof ConfirmationPendingError) {
          sendToBackground();
          // A token approval is not the swap; retain its resumable state.
          notice.showNotice({ type: 'neutral', message: t('Confirmation is pending. Do not send another payment.'),
            duration: 3000, persistOnRouteChange: true });
          return;
        }
        if (error instanceof RentalDeliveryPendingError) {
          if (focusedRef.current && !isBackground()) setRentalPending(true);
          notice.showNeutralNotice(t('Confirmation is pending. Do not send another payment.'), 4500);
          return;
        }
        if (error instanceof TransactionFailedError) {
          const approval = await getRecordedTransfer(`operation:${review.wallet.address}:swap:approval`).catch(() => null);
          const operation = t(approval?.txId === error.txId ? 'Operation: Token approval' : 'Operation: Swap');
          notice.showOperationResult(error.txId, 'error', t('{{operation}} failed on TRON.', { operation }));
          sendToBackground();
          return;
        }
        const message = error instanceof Error ? t(error.message) : t('Swap failed.');
        if (focusedRef.current && !isBackground()) {
          setReview(null);
          setErrorText(message);
        }
        notice.showNotice({ type: 'error', message, duration: 4500, persistOnRouteChange: true });
      }
    }, () => {
      clearProgress = notice.showOperationProgress(swapProgressMessage);
      leaveToWallet();
    });
    if (!job) {
      notice.showNeutralNotice(swapProgressMessage, 4500);
      return;
    }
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
    if (needsRequote && focusedRef.current) {
      notice.showNeutralNotice(t('Swap resources changed. Review the updated fee. No rental payment was sent.'), 4500);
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
          message={refreshing ? t('Updating swap review...') : approvalStatusMessage}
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
              <Text style={styles.noticeCardText}>{t('Confirmation is pending. Do not send another payment.')}</Text>
              <TouchableOpacity activeOpacity={0.9} style={styles.secondaryButton}
                disabled={loading || refreshing || submitting} onPress={() => void handleRefresh()}>
                <Text style={styles.secondaryButtonText}>{t('Check status').toUpperCase()}</Text>
              </TouchableOpacity>
              <TouchableOpacity activeOpacity={0.9} style={styles.secondaryButton} onPress={continueInBackground}>
                <Text style={styles.secondaryButtonText}>{t('Continue in background').toUpperCase()}</Text>
              </TouchableOpacity>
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
                disabled={!submitting && (refreshing || loading || review.wallet.kind === 'watch-only')}
              >
                {submitting ? (
                  <Text style={styles.primaryButtonText} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.78}>
                    {t('Continue in background').toUpperCase()}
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

              <TouchableOpacity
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
              </TouchableOpacity>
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
