import { formatOperationSun } from '../src/services/wallet/operation-fee';
import { OperationFeeDetails } from '../src/ui/operation-fee-details';
import { useOperationFee } from '../src/services/wallet/use-operation-fee';
import { contractRentalDeficit } from '../src/services/wallet/transfer-fee';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import ScreenBrow from '../src/ui/screen-brow';
import ScreenLoadingOverlay from '../src/ui/screen-loading-overlay';
import { useBriefOperationOverlay } from '../src/ui/use-brief-operation-overlay';
import { useApprovedOperationReview } from '../src/ui/use-approved-operation-review';
import { useOperationNotice } from '../src/ui/use-operation-notice';
import { usePendingDebitLabel } from '../src/ui/wallet-operation-status';
import { RentalDeliveryFailedError, RentalDeliveryPendingError } from '../src/services/energy-resale';
import { operationHashFromJournal, pendingDebits, type PendingDebit } from '../src/services/wallet/pending-debit';
import { getRecordedTransfer } from '../src/services/wallet/recorded-transfer';
import { readPendingBuy } from '../src/services/wallet/operation-ledger';
import { rawToDecimalString } from '../src/services/wallet/send';
import ScreenLoadingState from '../src/ui/screen-loading-state';
import ApprovalAuthModal from '../src/ui/approval-auth-modal';
import { useNavigationInsets } from '../src/ui/navigation';
import { useBottomInset } from '../src/ui/use-bottom-inset';
import useChromeLoading from '../src/ui/use-chrome-loading';
import { goBackOrReplace } from '../src/ui/safe-back';
import { colors, layout, radius } from '../src/theme/tokens';
import { useNotice } from '../src/notice/notice-provider';
import { getCachedLanguage, getLanguageLocaleTag, translateNow, useI18n } from '../src/i18n';
import {
  buildDirectBuyReview,
  executeDirectBuy,
  formatDirectBuyDate,
  formatDirectBuyPrice,
  parseDirectBuyAmount,
  confirmRecordedDirectBuy,
  type DirectBuyReview,
} from '../src/services/direct-buy';
import { getDirectBuyDraft } from '../src/services/direct-buy-draft';
import { getBiometricsEnabled, verifyPasscode } from '../src/security/local-auth';
import { useWalletSession } from '../src/wallet/wallet-session';
import { getActiveWallet } from '../src/services/wallet/storage';
import { ConfirmationPendingError, TransactionFailedError } from '../src/services/wallet/confirmation-poll';
import { contractOperationRelayEnabled } from '../src/services/wallet/contract-relay-selection';
import { clearWalletRuntimeCaches, FOURTEEN_LOGO, TRX_LOGO } from '../src/services/tron/api';
import { submitReferralAttribution } from '../src/services/referral';
import { waitForBuyerAmbassadorBinding } from '../src/services/ambassador';
import {
  getEnergyResaleQuote,
  rentEnergyForPurpose,
  completeEnergyRental,
  type EnergyResaleQuote,
} from '../src/services/energy-resale';
import {
  formatTrxFromSunAmount,
} from '../src/services/wallet/resources';

function resolveParam(value: string | string[] | undefined) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return String(value[0] || '');
  return '';
}

function formatTokenAmount(value: number, maximumFractionDigits = 6) {
  if (!Number.isFinite(value) || value <= 0) {
    return '0.00';
  }

  return value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits,
  });
}

async function hasDifferentPendingBuy(review: DirectBuyReview) {
  const pending = await readPendingBuy(review.wallet.address);
  return Boolean(pending && (pending.txId || pending.buyContract !== review.contractAddress ||
    pending.buyAmountSun !== Math.round(review.amountTrxValue * 1_000_000)));
}

function formatCompactHeroAmount(value: number) {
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

  if (safe >= 1) {
    return safe.toFixed(2).replace(/\.?0+$/, '');
  }

  return safe.toFixed(2).replace(/\.?0+$/, '');
}

function formatLockReleaseParts(unixSeconds: number) {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) {
    return {
      primary: '—',
      secondary: translateNow('YEAR'),
    };
  }

  const date = new Date(unixSeconds * 1000);
  const primary = date.toLocaleDateString(getLanguageLocaleTag(getCachedLanguage()), {
    day: '2-digit',
    month: 'short',
  });
  const secondary = date.toLocaleDateString(getLanguageLocaleTag(getCachedLanguage()), {
    year: 'numeric',
  });

  return {
    primary,
    secondary,
  };
}

function AndroidBuyConfirmScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    amountTrx?: string | string[];
    contractAddress?: string | string[];
  }>();
  const notice = useNotice();
  const confirmedNotice = useOperationNotice();
  const { t } = useI18n();
  const navInsets = useNavigationInsets({ topExtra: 14 });
  const contentBottomInset = useBottomInset();
  const { triggerWalletDataRefresh, setChromeHidden } = useWalletSession();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [review, setReview] = useState<DirectBuyReview | null>(null);
  const [awaitingReceipt, setAwaitingReceipt] = useState(false);
  const buyInFlight = useRef(false);
  const [errorText, setErrorText] = useState('');
  const [previousBuyWalletId, setPreviousBuyWalletId] = useState<string | null>(null);
  const [passcodeOpen, setPasscodeOpen] = useState(false);
  const [passcodeEntryOpen, setPasscodeEntryOpen] = useState(false);
  const [passcodeDigits, setPasscodeDigits] = useState('');
  const [passcodeError, setPasscodeError] = useState('');
  const [biometricLabel, setBiometricLabel] = useState(t('Biometrics'));
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricsEnabled, setBiometricsEnabled] = useState(false);
  const [energyQuote, setEnergyQuote] = useState<EnergyResaleQuote | null>(null);
  const [energyQuoteLoading, setEnergyQuoteLoading] = useState(false);
  const operationFee = useOperationFee({ wallet: review?.wallet.address, purpose: 'direct_buy',
    contractIntent: review && review.wallet.kind !== 'watch-only' ? { callValueSun: Math.round(review.amountTrxValue * 1_000_000) } : undefined,
    burnSun: review?.resources.estimatedBurnSun, resources: review?.resources, quote: energyQuote, loading: energyQuoteLoading });
  const feeText = operationFee.plan
    ? `${formatOperationSun(operationFee.plan.feeSun)} TRX`
    : t('Calculating...');
  const [energyRenting, setEnergyRenting] = useState(false);
  const [approvalStatusTitle, setApprovalStatusTitle] = useState('');
  const [approvalStatusMessage, setApprovalStatusMessage] = useState('');
  const [pendingApprovalMode, setPendingApprovalMode] = useState<'buy' | 'rent'>('buy');
  const preserveNoticeOnExitRef = useRef(false);
  const { runApproved, continueApproved, warnIfActive } = useApprovedOperationReview('/wallet', preserveNoticeOnExitRef);
  const burnWarningShownRef = useRef(false);
  useChromeLoading(loading || refreshing);

  const lockReleaseParts = review ? formatLockReleaseParts(review.lockReleaseAt) : null;
  const missingTrxSun = review && operationFee.plan ? Math.max(0,
    Math.round(review.amountTrxValue * 1_000_000) + operationFee.plan.feeSun -
    review.trxCoverage.trxBalanceSun) : 0;
  const hasTrxForBurn = Boolean(operationFee.plan && !missingTrxSun);
  const canRentResources = Boolean(
    review &&
      (review.resources.energyShortfall > 0 || review.resources.bandwidthShortfall > 0)
  );
  const canUseBiometrics = biometricAvailable && biometricsEnabled;
  const approvalProcessing = !passcodeOpen && (submitting || energyRenting);
  const pendingDebitLabel = usePendingDebitLabel(review?.wallet.address, 'direct_buy');
  const briefApprovalOverlay = useBriefOperationOverlay(approvalProcessing);

  const finishBuy = useCallback(async (txId: string, wallet: string, isBackground: () => boolean = () => false) => {
    pendingDebits.settleReceipt(wallet, 'direct_buy', txId, 'confirmed');
    clearWalletRuntimeCaches(wallet);
    triggerWalletDataRefresh(wallet);
    preserveNoticeOnExitRef.current = true;
    confirmedNotice(txId, wallet, t('{{operation}} confirmed on TRON.', { operation: t('Operation: Buy') }), '/wallet', isBackground());
    // Journal cleanup must not delay or replace the confirmed result.
    await completeEnergyRental('direct_buy', wallet, txId).catch(error => console.warn('[4TEEN] BUY cleanup pending', error));
    void submitReferralAttribution({ txHash: txId, buyerWallet: wallet }).catch(() => {});
    void waitForBuyerAmbassadorBinding({ buyerWallet: wallet }).catch(() => {});
  }, [confirmedNotice, t, triggerWalletDataRefresh]);

  const load = useCallback(async () => {
    let walletAddress: string | undefined;
    try {
      setLoading(true);
      setErrorText('');
      setPreviousBuyWalletId(null);
      const routeAmountTrx = resolveParam(params.amountTrx).trim();
      const routeContractAddress = resolveParam(params.contractAddress).trim();
      const storedDraft = await getDirectBuyDraft();
      const hasValidRouteAmount = parseDirectBuyAmount(routeAmountTrx) > 0;
      const hasValidStoredAmount = parseDirectBuyAmount(String(storedDraft?.amountTrx || '')) > 0;
      const draft = hasValidRouteAmount
        ? {
            amountTrx: routeAmountTrx,
            contractAddress:
              routeContractAddress || storedDraft?.contractAddress || undefined,
          }
        : hasValidStoredAmount
          ? storedDraft
          : null;

      if (!draft) {
        throw new Error(t('Buy request is missing. Go back and build it again.'));
      }

      const wallet = await getActiveWallet();
      walletAddress = wallet?.address;
      const txId = wallet && await confirmRecordedDirectBuy(wallet.address, draft);
      if (wallet && txId) {
        await finishBuy(txId, wallet.address);
        return;
      }
      setAwaitingReceipt(false);

      const nextReview = await buildDirectBuyReview({
        trxAmount: draft.amountTrx,
        contractAddress: draft.contractAddress,
      });
      if (await hasDifferentPendingBuy(nextReview).catch(() => true)) setPreviousBuyWalletId(nextReview.wallet.id);
      setReview(nextReview);
    } catch (error) {
      if (error instanceof ConfirmationPendingError) {
        setAwaitingReceipt(true);
        notice.showNeutralNotice(t('BUY sent. Waiting for network confirmation.'), 4000);
        return;
      }
      if (error instanceof TransactionFailedError && walletAddress) {
        pendingDebits.settleReceipt(walletAddress, 'direct_buy', error.txId, 'failed');
        const message = t('{{operation}} failed on TRON.', { operation: t('Operation: Buy') });
        preserveNoticeOnExitRef.current = true;
        notice.showOperationResult(error.txId, 'error', message, walletAddress);
      }
      setAwaitingReceipt(false);
      setReview(null);
      setErrorText(error instanceof Error ? error.message : t('Failed to build buy confirmation.'));
    } finally {
      setLoading(false);
    }
  }, [finishBuy, notice, params.amountTrx, params.contractAddress, t]);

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
    } catch {
      setBiometricsEnabled(false);
      setBiometricAvailable(false);
      setBiometricLabel(t('Biometrics'));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void loadBiometricsState();
  }, [loadBiometricsState]);

  useEffect(() => {
    setChromeHidden(passcodeOpen);
  }, [passcodeOpen, setChromeHidden]);

  useEffect(() => {
    return () => {
      burnWarningShownRef.current = false;
      setChromeHidden(false);
      if (!preserveNoticeOnExitRef.current) {
        notice.hideNotice();
      }
      preserveNoticeOnExitRef.current = false;
    };
  }, [notice, setChromeHidden]);

  useEffect(() => {
    if (!awaitingReceipt || submitting || loading) return;
    const timer = setTimeout(() => { void load(); }, 2500);
    return () => clearTimeout(timer);
  }, [awaitingReceipt, load, loading, submitting]);

  useEffect(() => {
    if (!review || !operationFee.plan) return;

    if (missingTrxSun > 0) {
      if (burnWarningShownRef.current) return;

      burnWarningShownRef.current = true;
      notice.showErrorNotice(
        t('Not enough TRX for buy value and network burn. Top up at least {{amount}} TRX first.', {
          amount: formatTrxFromSunAmount(missingTrxSun),
        }),
        3400
      );
      return;
    }

    burnWarningShownRef.current = false;
    notice.hideNotice();
  }, [missingTrxSun, notice, operationFee.plan, review, t]);

  const handleRefresh = useCallback(async () => {
    try {
      setRefreshing(true);
      await load();
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  useEffect(() => {
    let cancelled = false;

    if (contractOperationRelayEnabled() || !review || !canRentResources || review.wallet.kind === 'watch-only') {
      setEnergyQuote(null);
      setEnergyQuoteLoading(false);
      return;
    }

    setEnergyQuoteLoading(true);
    getEnergyResaleQuote({
      purpose: 'direct_buy',
      wallet: review.wallet.address,
      ...contractRentalDeficit(review.resources),
    }).then((quote) => {
      if (!cancelled) setEnergyQuote(quote);
    }).finally(() => {
      if (!cancelled) setEnergyQuoteLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [canRentResources, review]);

  const performRentEnergy = useCallback(async (debit: PendingDebit) => {
    if (!review || !energyQuote || energyRenting) {
      debit?.notSubmitted();
      return false;
    }

    try {
      setEnergyRenting(true);
      setApprovalStatusTitle(t('Preparing direct buy'));
      setApprovalStatusMessage(t('Sending Energy rental payment...'));
      await rentEnergyForPurpose({
        purpose: 'direct_buy',
        wallet: review.wallet.address,
        quote: energyQuote,
        onProgress: (progress) => {
          setApprovalStatusTitle(
            progress.step === 'energy-ready' ? t('Energy is ready') : t('Preparing direct buy')
          );
          setApprovalStatusMessage(progress.message);
        },
      });
      clearWalletRuntimeCaches(review.wallet.address);
      preserveNoticeOnExitRef.current = true;
      setApprovalStatusTitle(t('Sending buy transaction'));
      setApprovalStatusMessage(t('Energy is live. Sending buy transaction...'));
      await load();
      return true;
    } catch (error) {
      console.warn(error);
      if (error instanceof RentalDeliveryPendingError) {
        debit?.waitForRental(error.orderId);
        notice.showNeutralNotice(t('Confirmation is pending. Do not send another payment.'), 5000);
        return false;
      }
      setErrorText(error instanceof Error ? error.message : t('Energy rental failed.'));
      if (error instanceof RentalDeliveryFailedError) {
        if (error.status === 'paused') debit?.waitForRental(error.orderId);
        else debit?.complete();
        notice.showOperationResult(`rental:${error.orderId}`, 'error',
          t('{{operation}} was not sent. Check the original rental order.', { operation: t('Operation: Buy') }), review.wallet.address);
      } else {
        debit?.notSubmitted(); // This branch only rents resources; it never submits the Buy.
        notice.showOperationError(review.wallet.address, error instanceof Error ? t(error.message) : t('Energy rental failed.'),
          t('Energy rental failed.'));
      }
      return false;
    } finally {
      setEnergyRenting(false);
      setApprovalStatusTitle('');
      setApprovalStatusMessage('');
      setPasscodeOpen(false);
      setPasscodeDigits('');
      setPasscodeError('');
    }
  }, [energyQuote, energyRenting, load, notice, review, t]);

  const executeBuy = useCallback(async ({ isBackground, sendToBackground }: {
    isBackground: () => boolean; sendToBackground: () => boolean;
  }, debit: PendingDebit) => {
    if (!review || submitting || awaitingReceipt || buyInFlight.current) {
      debit?.notSubmitted();
      return;
    }
    buyInFlight.current = true;

    try {
      setSubmitting(true);
      setApprovalStatusTitle(t('Sending buy transaction'));
      setApprovalStatusMessage(t('Submitting your direct buy to the network...'));

      const nextReceipt = await executeDirectBuy({
        feeApproval: operationFee.approved.current ?? undefined,
        trxAmount: review.amountTrx,
        contractAddress: review.contractAddress,
        feeLimitSun: review.resources.recommendedFeeLimitSun,
      });

      setPasscodeOpen(false);
      setPasscodeEntryOpen(false);
      debit?.complete();
      await finishBuy(nextReceipt.txId, nextReceipt.wallet.address, isBackground);
    } catch (error) {
      if (error instanceof RentalDeliveryPendingError) {
        debit?.waitForRental(error.orderId);
        notice.showNeutralNotice(t('Confirmation is pending. Do not send another payment.'), 5000);
        return;
      }
      if (error instanceof ConfirmationPendingError) {
        debit?.waitForReceipt(error.txId);
        setAwaitingReceipt(true);
        setErrorText('');
        sendToBackground();
        return;
      }
      const message = error instanceof Error ? error.message : t('Direct buy failed.');
      setErrorText(message);
      if (message === 'Previous operation requires reconciliation.' || message === 'Previous rental requires reconciliation.') {
        setPreviousBuyWalletId(review.wallet.id);
        debit?.notSubmitted();
        return;
      }
      if (error instanceof TransactionFailedError) {
        debit?.complete();
        notice.showOperationResult(error.txId, 'error', t('{{operation}} failed on TRON.', { operation: t('Operation: Buy') }),
          review.wallet.address);
      } else if (error instanceof RentalDeliveryFailedError) {
        if (error.status === 'paused') debit?.waitForRental(error.orderId);
        else debit?.complete();
        notice.showOperationResult(`rental:${error.orderId}`, 'error',
          t('{{operation}} was not sent. Check the original rental order.', { operation: t('Operation: Buy') }), review.wallet.address);
      } else {
        notice.showOperationError(review.wallet.address, t(message), t('Direct buy failed.'));
        await debit?.reconcileFailure(async () => operationHashFromJournal(
          await getRecordedTransfer(`operation:${review.wallet.address}:direct_buy:execute`),
          operationFee.approved.current?.operationId,
        ));
      }
    } finally {
      buyInFlight.current = false;
      setSubmitting(false);
      setApprovalStatusTitle('');
      setApprovalStatusMessage('');
    }
  }, [operationFee.approved, awaitingReceipt, finishBuy, notice, review, submitting, t]);

  const performBuy = useCallback(async (mode: 'buy' | 'rent' = 'buy') => {
    if (!review || submitting || awaitingReceipt || buyInFlight.current) return;
    const sun = Math.floor(parseDirectBuyAmount(review.amountTrx) * 1_000_000);
    const amount = Number.isSafeInteger(sun) ? rawToDecimalString(String(sun), 6) : '';
    await runApproved(review.wallet.address, 'direct_buy', async (context, debit) => {
      if (mode === 'rent' && !await performRentEnergy(debit)) return;
      await executeBuy(context, debit);
    }, {
      tokenId: 'trx', symbol: 'TRX', amount,
      intent: JSON.stringify([review.contractAddress, amount]),
    });
  }, [awaitingReceipt, executeBuy, performRentEnergy, review, runApproved, submitting]);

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

  const handleBiometricApproval = useCallback(async (mode: 'buy' | 'rent' = pendingApprovalMode) => {
    if (!canUseBiometrics) {
      openPasscodeEntry();
      return;
    }

    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage:
          mode === 'rent' ? t('Confirm Energy Rental') : t('Approve direct buy'),
        cancelLabel: t('Cancel'),
        fallbackLabel: t('Use Passcode'),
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

      await performBuy(mode);
    } catch {
    }
  }, [canUseBiometrics, openPasscodeEntry, pendingApprovalMode, performBuy, t]);

  const openApprovalAuth = useCallback((mode: 'buy' | 'rent', preferPasscode = false) => {
    setPendingApprovalMode(mode);
    setPasscodeError('');
    setPasscodeDigits('');

    if (preferPasscode || !canUseBiometrics) {
      setPasscodeEntryOpen(true);
      setPasscodeOpen(true);
      return;
    }

    void handleBiometricApproval(mode);
  }, [canUseBiometrics, handleBiometricApproval]);

  const handleApprove = useCallback(async () => {
    if (review && warnIfActive(review.wallet.address, 'direct_buy')) return;
    if (!operationFee.plan || awaitingReceipt || buyInFlight.current) return;
    if (!review || submitting) return;
    try {
      // A different intent may never reuse a previous Buy approval or rental.
      if (await hasDifferentPendingBuy(review)) {
        setPreviousBuyWalletId(review.wallet.id);
        return;
      }
    } catch {
      setPreviousBuyWalletId(review.wallet.id);
      return;
    }
    operationFee.approved.current = operationFee.plan;
    if (missingTrxSun > 0) {
      const message = t(
        'Top up at least {{amount}} TRX to cover buy value and network burn.',
        {
          amount: formatTrxFromSunAmount(missingTrxSun),
        }
      );
      setErrorText(message);
      notice.showErrorNotice(message, 3400);
      return;
    }

    openApprovalAuth('buy');
  }, [awaitingReceipt, missingTrxSun, operationFee.plan, operationFee.approved, notice, openApprovalAuth, review, submitting, t, warnIfActive]);


  const handlePasscodeDigit = useCallback((digit: string) => {
    setPasscodeDigits((current) => {
      if (current.length >= 6) return current;
      return `${current}${digit}`;
    });
    setPasscodeError('');
  }, []);

  const handlePasscodeBackspace = useCallback(() => {
    setPasscodeDigits((current) => current.slice(0, -1));
    setPasscodeError('');
  }, []);

  useEffect(() => {
    if (passcodeDigits.length !== 6 || submitting || energyRenting) return;

    let cancelled = false;

    const run = async () => {
      const valid = await verifyPasscode(passcodeDigits);

      if (cancelled) return;

      if (!valid) {
        setPasscodeDigits('');
        setPasscodeError(t('Wrong passcode.'));
        return;
      }

      setPasscodeOpen(false);
      setPasscodeEntryOpen(false);
      setPasscodeDigits('');
      setPasscodeError('');

      await performBuy(pendingApprovalMode);
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [energyRenting, passcodeDigits, pendingApprovalMode, performBuy, submitting, t]);

  if (loading && !awaitingReceipt) {
    return <ScreenLoadingState label={t('Loading buy confirmation...')} />;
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
          message={
            refreshing
              ? t('Updating buy review...')
              : [pendingDebitLabel, approvalStatusMessage].filter(Boolean).join('\n')
          }
        />
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.content,
            { paddingTop: navInsets.top, paddingBottom: contentBottomInset },
          ]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void handleRefresh()}
              tintColor={colors.accent}
              colors={[colors.accent]}
            />
          }
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <ScreenBrow label={t('BUY')} variant="back" />

          {awaitingReceipt ? (
            <View style={styles.sectionBlock}>
              <Text style={styles.sectionEyebrow}>{t('BUY sent. Waiting for network confirmation.')}</Text>
              <ActivityIndicator color={colors.accent} />
              <TouchableOpacity activeOpacity={0.9} style={styles.rejectButton} onPress={() => {
                preserveNoticeOnExitRef.current = true;
                router.replace('/wallet');
              }}>
                <Text style={styles.rejectButtonText}>{t('Continue in background').toUpperCase()}</Text>
              </TouchableOpacity>
            </View>
          ) : review ? (
            <>
              <View style={[styles.sectionBlock, styles.sectionBlockFirst]}>
                <Text style={styles.sectionEyebrow}>{t('SELECTED WALLET')}</Text>
                <View style={styles.heroCard}>
                  <Image
                    source={{ uri: FOURTEEN_LOGO }}
                    style={styles.heroWatermark}
                    contentFit="contain"
                  />

                  <View style={styles.heroTopRow}>
                    <View style={styles.heroWalletBlock}>
                      <View style={styles.heroWalletTitleRow}>
                        <Text style={styles.heroWalletName}>{review.wallet.name}</Text>
                        <Text style={styles.heroActiveBadge}>{t('SELECTED')}</Text>
                      </View>
                      <Text style={styles.heroWalletMeta}>
                        {review.trxValueDisplay} <Text style={styles.heroWalletMetaDot}>•</Text>{' '}
                        {review.trxBalanceDisplay} TRX
                      </Text>
                      <Text style={styles.heroFromAddress}>{review.wallet.address}</Text>
                    </View>
                  </View>

                  <View style={styles.heroMetricGrid}>
                    <View style={[styles.heroMetricCard, styles.heroMetricCardSpend]}>
                      <Text style={[styles.heroMetricLabel, styles.heroMetricLabelSpend]}>{t('SPEND')}</Text>
                      <Text style={[styles.heroMetricValue, styles.heroMetricValueSpend]}>
                        {formatCompactHeroAmount(review.amountTrxValue)}
                      </Text>
                      <View style={styles.heroMetricTokenRow}>
                        <Image
                          source={{ uri: TRX_LOGO }}
                          style={styles.heroTokenLogo}
                          contentFit="contain"
                        />
                        <Text style={styles.heroMetricToken}>TRX</Text>
                      </View>
                    </View>

                    <View style={[styles.heroMetricCard, styles.heroMetricCardReceive]}>
                      <Text style={[styles.heroMetricLabel, styles.heroMetricLabelReceive]}>{t('RECEIVE')}</Text>
                      <Text style={[styles.heroMetricValue, styles.heroMetricValueReceive]}>
                        {formatCompactHeroAmount(review.estimatedTokens)}
                      </Text>
                      <View style={styles.heroMetricTokenRow}>
                        <Image
                          source={{ uri: FOURTEEN_LOGO }}
                          style={styles.heroTokenLogo}
                          contentFit="contain"
                        />
                        <Text style={styles.heroMetricToken}>4TEEN</Text>
                      </View>
                    </View>

                    <View style={styles.heroMetricCard}>
                      <Text style={styles.heroMetricLabel}>{t('Estimated total fee')}</Text>
                      <Text style={[styles.heroMetricValue, { fontSize: 12, lineHeight: 18, flexShrink: 1 }]}>
                        {feeText}
                      </Text>
                    </View>

                    <View style={styles.heroMetricCard}>
                      <Text style={styles.heroMetricLabel}>{t('LOCK RELEASE')}</Text>
                      <Text style={styles.heroMetricValue}>{lockReleaseParts?.primary || '—'}</Text>
                      <Text style={styles.heroMetricToken}>
                        {lockReleaseParts?.secondary || t('YEAR')}
                      </Text>
                    </View>
                  </View>
                </View>

                <TouchableOpacity
                  activeOpacity={0.9}
                  style={[
                    styles.primaryButton,
                    styles.heroPrimaryButton,
                    submitting ? styles.primaryButtonDisabled : null,
                  ]}
                  disabled={submitting || (!operationFee.plan && !previousBuyWalletId)}
                  accessibilityRole="button"
                  onPress={() => {
                    if (previousBuyWalletId) router.push({ pathname: '/wallet', params: { pendingBuy: previousBuyWalletId } });
                    else void handleApprove();
                  }}
                >
                  {submitting ? (
                    <ActivityIndicator color={colors.white} />
                  ) : (
                    <Text
                      style={styles.primaryButtonText}
                      numberOfLines={2}
                      adjustsFontSizeToFit
                      minimumFontScale={0.78}
                    >
                      {previousBuyWalletId ? t('Check status').toUpperCase() : hasTrxForBurn ? t('BUY 4TEEN') : t('TOP UP TRX')}
                    </Text>
                  )}
                </TouchableOpacity>
              </View>

              <View style={styles.sectionBlock}>
                <Text style={styles.sectionEyebrow}>{t('BUY REVIEW')}</Text>
                <View style={styles.detailCard}>
                  <View style={styles.detailRowFirst}>
                    <Text style={styles.detailLabel}>{t('Estimated Receive')}</Text>
                    <Text style={styles.detailValueAccent}>
                      {formatTokenAmount(review.estimatedTokens)} 4TEEN
                    </Text>
                  </View>
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('Buy Value')}</Text>
                    <Text style={styles.detailValue}>{review.amountTrx} TRX</Text>
                  </View>
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('Current Price')}</Text>
                    <Text style={styles.detailValue}>
                      {formatDirectBuyPrice(review.tokenPriceSun)} TRX
                    </Text>
                  </View>
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('Lock Release')}</Text>
                    <Text style={styles.detailValue}>
                      {formatDirectBuyDate(review.lockReleaseAt)}
                    </Text>
                  </View>
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('Estimated total fee')}</Text>
                    <Text style={styles.detailValueAccent}>
                      {feeText}
                    </Text>
                  </View>
                  <OperationFeeDetails plan={operationFee.plan} rowStyle={styles.detailRow}
                    labelStyle={styles.detailLabel} valueStyle={styles.detailValue} />
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('TRX Available')}</Text>
                    <Text style={styles.detailValue}>{review.trxBalance.toFixed(6)} TRX</Text>
                  </View>
                </View>
              </View>

              {errorText ? (
                <View style={styles.errorCard}>
                  <Text style={styles.errorText}>{errorText}</Text>
                </View>
              ) : null}

              <TouchableOpacity
                activeOpacity={0.9}
                style={styles.rejectButton}
                onPress={() => {
                  if (submitting || energyRenting || awaitingReceipt) {
                    if (continueApproved()) return;
                    preserveNoticeOnExitRef.current = true;
                    router.replace('/wallet');
                  } else goBackOrReplace(router, { fallback: '/buy' });
                }}
              >
                <Text
                  style={styles.rejectButtonText}
                  numberOfLines={2}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                >
                  {submitting || energyRenting || awaitingReceipt ? t('Continue in background').toUpperCase() : t('REJECT')}
                </Text>
              </TouchableOpacity>
            </>
          ) : (
            <View style={styles.errorCard}>
              <Text style={styles.errorText}>{errorText || t('Buy confirmation is unavailable.')}</Text>
            </View>
          )}
        </ScrollView>

        <ApprovalAuthModal
          visible={passcodeOpen}
          eyebrow={t('Transaction Approval')}
          actionLabel={
            pendingApprovalMode === 'rent' ? t('Energy rental and direct buy') : t('direct buy')
          }
          passcodeError={passcodeError}
          digitsLength={passcodeDigits.length}
          canUseBiometrics={canUseBiometrics}
          biometricLabel={biometricLabel}
          passcodeEntryOpen={passcodeEntryOpen}
          submitting={submitting || energyRenting}
          onRequestClose={closeApprovalAuth}
          onOpenPasscode={openPasscodeEntry}
          onClosePasscode={closePasscodeEntry}
          onDigitPress={handlePasscodeDigit}
          onBackspacePress={handlePasscodeBackspace}
          onBiometricPress={() => void handleBiometricApproval()}
        />
      </View>
    </SafeAreaView>
  );
}

export default function BuyConfirmScreen() {
  return <AndroidBuyConfirmScreen />;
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
    backgroundColor: colors.bg,
  },

  content: {
    flexGrow: 1,
  },

  sectionBlock: {
    marginTop: 16,
    gap: 8,
  },

  sectionBlockFirst: {
    marginTop: 0,
  },

  sectionEyebrow: {
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.5,
  },

  heroCard: {
    marginTop: 0,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: 'transparent',
    padding: 16,
    overflow: 'hidden',
    position: 'relative',
  },

  heroWatermark: {
    position: 'absolute',
    top: 10,
    right: 10,
    width: 120,
    height: 120,
    opacity: 0.05,
  },

  heroTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },

  heroWalletBlock: {
    flex: 1,
  },

  heroWalletTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },

  heroWalletName: {
    color: colors.white,
    fontSize: 18,
    lineHeight: 24,
    fontFamily: 'Sora_700Bold',
  },

  heroActiveBadge: {
    color: colors.green,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.4,
  },

  heroWalletMeta: {
    marginTop: 6,
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 15,
    fontFamily: 'Sora_600SemiBold',
  },

  heroWalletMetaDot: {
    color: colors.textSoft,
  },

  heroFromAddress: {
    marginTop: 4,
    color: colors.textSoft,
    fontSize: 11,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
  },

  heroAmountRow: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },

  heroTokenLogo: {
    width: 18,
    height: 18,
    borderRadius: radius.pill,
  },

  heroTransferMeta: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },

  heroAddressCol: {
    flex: 1,
  },

  heroAddressLabel: {
    color: colors.accent,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.6,
  },

  heroRecipientName: {
    marginTop: 8,
    color: colors.white,
    fontSize: 14,
    lineHeight: 18,
    fontFamily: 'Sora_700Bold',
  },

  heroMetricGrid: {
    marginTop: 12,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },

  heroMetricCard: {
    width: '47%',
    minHeight: 88,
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
    color: colors.textDim,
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
    color: colors.white,
    fontSize: 22,
    lineHeight: 26,
    fontFamily: 'Sora_700Bold',
  },

  heroMetricValueSpend: {
    color: colors.red,
  },

  heroMetricValueReceive: {
    color: colors.green,
  },

  heroMetricValueDate: {
    color: colors.white,
    fontSize: 16,
    lineHeight: 20,
    fontFamily: 'Sora_700Bold',
  },

  heroMetricTokenRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },

  heroMetricToken: {
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 15,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.4,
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
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
  },

  detailRow: {
    minHeight: 50,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderTopWidth: 1,
    borderTopColor: colors.lineSoft,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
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
    flex: 1,
    color: colors.accent,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: 'Sora_700Bold',
    textAlign: 'right',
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

  primaryButton: {
    minHeight: 54,
    borderRadius: radius.sm,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },

  heroPrimaryButton: {
    marginTop: 14,
  },

  primaryButtonDisabled: {
    opacity: 0.65,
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

  rejectButton: {
    marginTop: 18,
    minHeight: 54,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    backgroundColor: 'rgba(255,255,255,0.04)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },

  rejectButtonText: {
    textTransform: 'uppercase',
    color: colors.white,
    fontSize: 14,
    lineHeight: 18,
    fontFamily: 'Sora_700Bold',
    textAlign: 'center',
    alignSelf: 'stretch',
    flexShrink: 1,
  },


  errorCard: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(255,120,120,0.18)',
    backgroundColor: 'rgba(255,120,120,0.06)',
    padding: 18,
    marginBottom: 12,
  },

  errorText: {
    color: '#ff8c7a',
    fontSize: 14,
    lineHeight: 20,
    fontFamily: 'Sora_600SemiBold',
  },

  authModalSafe: {
    flex: 1,
    backgroundColor: '#000000',
  },

  authOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 200,
    backgroundColor: '#000000',
  },

  authScreen: {
    flex: 1,
    justifyContent: 'flex-start',
    backgroundColor: '#000000',
    paddingHorizontal: layout.screenPaddingX,
    paddingBottom: 10,
  },

  authContent: {
    flex: 1,
    justifyContent: 'center',
    paddingBottom: 18,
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
    fontSize: 14,
    lineHeight: 20,
    marginTop: 8,
    maxWidth: 320,
  },

  authCard: {
    marginTop: 18,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.surfaceSoft,
    paddingHorizontal: 16,
    paddingVertical: 16,
    gap: 14,
  },

  authCardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 14,
  },

  authCardErrorText: {
    flex: 1,
    textAlign: 'right',
    color: colors.red,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
  },

  dotsRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 12,
    minHeight: 14,
  },

  dot: {
    width: 12,
    height: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.surfaceSoft,
  },

  dotFilled: {
    borderColor: colors.accent,
    backgroundColor: colors.accent,
  },

  authCancelButton: {
    minHeight: 44,
    marginTop: 12,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },

  authCancelButtonText: {
    textTransform: 'uppercase',
    color: colors.textSoft,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: 'Sora_600SemiBold',
  },
});
