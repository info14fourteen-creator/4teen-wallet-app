import { formatOperationSun } from '../src/services/wallet/operation-fee';
import { OperationFeeDetails } from '../src/ui/operation-fee-details';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as LocalAuthentication from 'expo-local-authentication';
import { Image } from 'expo-image';

import ScreenBrow from '../src/ui/screen-brow';
import ScreenLoadingOverlay from '../src/ui/screen-loading-overlay';
import { useBriefOperationOverlay } from '../src/ui/use-brief-operation-overlay';
import { useApprovedOperationReview } from '../src/ui/use-approved-operation-review';
import { useOperationNotice } from '../src/ui/use-operation-notice';
import { usePendingDebitLabel } from '../src/ui/wallet-operation-status';
import { closeExpiredSendTransfer, closeSettledSendTransfer, detachSettledTransferRental, prepareSettledTransferRentalDetach, releaseAbsentRentalIntent, RentalDeliveryFailedError, RentalDeliveryPendingError } from '../src/services/energy-resale';
import { archiveUnsentTransfer, isSupersededOperation, readCompletedOperation, readOperationLedger } from '../src/services/wallet/operation-ledger';
import { matchPaidSend, paidSendResourcesReady, resolvePaidSendForReview, samePaidSend, type PaidSendResume } from '../src/services/wallet/paid-send-resume';
import { bandwidthRentalAfterPayment, matchesSavedTransferIntent, practicalTransferRental, readSavedTransferIntent } from '../src/services/wallet/transfer-fee';
import { isApprovedOperationActive } from '../src/services/wallet/approved-operation';
import { operationLabels } from '../src/services/wallet/operation-receipts';
import { operationHashFromJournal, pendingDebits, type PendingDebit } from '../src/services/wallet/pending-debit';
import ScreenLoadingState from '../src/ui/screen-loading-state';
import ApprovalAuthModal from '../src/ui/approval-auth-modal';
import { useNavigationInsets } from '../src/ui/navigation';
import { useBottomInset } from '../src/ui/use-bottom-inset';
import useChromeLoading from '../src/ui/use-chrome-loading';
import { goBackOrReplace } from '../src/ui/safe-back';
import { colors, layout, radius } from '../src/theme/tokens';
import { ui } from '../src/theme/ui';
import { useNotice } from '../src/notice/notice-provider';
import { useI18n } from '../src/i18n';
import {
  clearWalletRuntimeCaches,
  getTokenDetails,
  prependTokenHistoryCacheItem,
  prependWalletHistoryCacheItem,
  TRX_TOKEN_ID,
} from '../src/services/tron/api';
import {
  decimalToRaw,
  estimateAssetTransfer,
  rawToDecimalString,
  readSolidTransferReceipt,
  type SendAssetTransferEstimate,
} from '../src/services/wallet/send';
import { sendWithResources } from '../src/services/wallet/resource-transfer';
import { ConfirmationPendingError, TransactionFailedError } from '../src/services/wallet/confirmation-poll';
import { acknowledgeRecordedTransfer, checkRecordedSend, getRecordedTransfer } from '../src/services/wallet/recorded-transfer';
import { getActiveWallet } from '../src/services/wallet/storage';
import {
  getEnergyResaleQuote,
  getPendingEnergyRentalQuote,
  readRecordedRental,
  recoverSendRentalForReview,
  verifyDeliveredRental,
  completeEnergyRental,
  reconcileConfirmedSendRental,
  type EnergyResaleQuote,
} from '../src/services/energy-resale';
import {
  formatTrxFromSunAmount,
} from '../src/services/wallet/resources';
import { rememberRecentRecipient } from '../src/services/recent-recipients';
import {
  getBiometricsEnabled,
  verifyPasscode,
} from '../src/security/local-auth';
import { useWalletSession } from '../src/wallet/wallet-session';
import { useOperationFee } from '../src/services/wallet/use-operation-fee';

function resolveParam(value: string | string[] | undefined) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return String(value[0] || '');
  return '';
}

type SendAuthRequest = { review: SendAssetTransferEstimate; resume: PaidSendResume | null };
const sendPreviewIdentity = (review: SendAssetTransferEstimate) => JSON.stringify([
  review.wallet.address, review.token.tokenId, review.recipientAddress, review.token.amount,
]);
type PaidSendState = { review: SendAssetTransferEstimate; resume: PaidSendResume | null;
  status: 'ready' | 'resources_unavailable' | 'unverified' };

async function readPaidSendEvidence(wallet: string) {
  const [ledger, pending, send, execute] = await Promise.all([
    readOperationLedger(wallet, 'send_transfer'), getPendingEnergyRentalQuote('send_transfer', wallet),
    getRecordedTransfer(`send:${wallet}`), getRecordedTransfer(`operation:${wallet}:send_transfer:execute`),
  ]);
  const prior = pending ?? ledger?.approval.quote;
  const [payment, completed, superseded] = await Promise.all([
    prior ? readRecordedRental(prior) : null,
    ledger ? readCompletedOperation(ledger.approval) : null,
    ledger ? isSupersededOperation(ledger.approval) : false,
  ]);
  return { ledger, pending, prior, payment, hasFinalTransfer: !!(send || execute || completed), superseded };
}

export default function SendConfirmScreen() {
  const router = useRouter();
  const notice = useNotice();
  const confirmedNotice = useOperationNotice();
  const { t } = useI18n();
  const { setChromeHidden, triggerWalletDataRefresh } = useWalletSession();
  const navInsets = useNavigationInsets({ topExtra: 14 });
  const contentBottomInset = useBottomInset();
  const params = useLocalSearchParams<{
    tokenId?: string | string[];
    address?: string | string[];
    amount?: string | string[];
    contactName?: string | string[];
    historyTxId?: string | string[];
    historyWalletId?: string | string[];
    historyRentalOrderId?: string | string[];
  }>();

  const tokenId = resolveParam(params.tokenId).trim();
  const address = resolveParam(params.address).trim();
  const amount = resolveParam(params.amount).trim();
  const contactName = resolveParam(params.contactName).trim();
  const historyTxId = resolveParam(params.historyTxId).trim();
  const historyWalletId = resolveParam(params.historyWalletId).trim();
  const historyRentalOrderId = resolveParam(params.historyRentalOrderId).trim();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const statusActionInFlight = useRef(false);
  const [closeBlocked, setCloseBlocked] = useState(false);
  const [sending, setSending] = useState(false);
  const [estimate, setEstimate] = useState<SendAssetTransferEstimate | null>(null);
  const [errorText, setErrorText] = useState('');
  const [previousTxId, setPreviousTxId] = useState<string | null>(null);
  const [checkingPrevious, setCheckingPrevious] = useState(false);
  const [confirmedRecovery, setConfirmedRecovery] = useState(false);
  const recoveredDraft = useRef<{ identity: string; txId: string } | null>(null);
  const [passcodeOpen, setPasscodeOpen] = useState(false);
  const [passcodeEntryOpen, setPasscodeEntryOpen] = useState(false);
  const [passcodeDigits, setPasscodeDigits] = useState('');
  const [passcodeError, setPasscodeError] = useState('');
  const [biometricsEnabled, setBiometricsEnabled] = useState(false);
  const [biometricLabel, setBiometricLabel] = useState(t('Biometrics'));
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [energyQuote, setEnergyQuote] = useState<EnergyResaleQuote | null>(null);
  const [energyQuoteLoading, setEnergyQuoteLoading] = useState(false);
  const [pendingTransfer, setPendingTransfer] = useState<{
    recipient?: string; rental?: { orderId: string; paymentConfirmed: boolean };
  } | null>(null);
  const [rentalFailure, setRentalFailure] = useState<RentalDeliveryFailedError | null>(null);
  const [paidSend, setPaidSend] = useState<PaidSendState | null>(null);
  const visiblePaidSend = paidSend?.review === estimate ? paidSend : null;
  const [pricedEstimate, setPricedEstimate] = useState<SendAssetTransferEstimate | null>(null);
  const feeIsCurrent = estimate !== null && pricedEstimate === estimate;
  const operationFee = useOperationFee({ wallet: estimate && !estimate.token.isNative ? estimate.wallet.address : undefined,
    walletId: estimate?.wallet.id,
    transferIntent: estimate ? { tokenId: estimate.token.tokenId, recipient: estimate.recipientAddress, amountRaw: estimate.token.amountRaw } : null,
    purpose: 'send_transfer', burnSun: estimate?.resources.estimatedBurnSun, resources: estimate?.resources,
    quote: feeIsCurrent ? energyQuote : null, loading: energyQuoteLoading || !feeIsCurrent || !!pendingTransfer,
    freshTransferOnly: true });
  const [transactionFeeSun, setTransactionFeeSun] = useState<number | null>(null);
  const energyRenting = sending;
  const sendLock = useRef(false);
  const approvedFeeRef = useRef<number | null>(null);
  const authRequest = useRef<SendAuthRequest | null>(null);
  const [approvalStatusTitle, setApprovalStatusTitle] = useState('');
  const [approvalStatusMessage, setApprovalStatusMessage] = useState('');
  const [pendingApprovalMode, setPendingApprovalMode] = useState<'send' | 'rent'>('send');
  const burnWarningShownRef = useRef(false);
  const preserveNoticeOnExitRef = useRef(false);
  const { runApproved, continueApproved, warnIfActive } = useApprovedOperationReview('/wallet', preserveNoticeOnExitRef);
  const canUseBiometrics = biometricAvailable && biometricsEnabled;

  useChromeLoading(loading || refreshing);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setErrorText('');
      setPreviousTxId(null);
      setCheckingPrevious(false);
      setConfirmedRecovery(false);
      setRentalFailure(null);
      setEstimate(null);
      setPricedEstimate(null);

      const wallet = await getActiveWallet();
      if ((historyRentalOrderId || (historyTxId && historyWalletId)) &&
          (!historyWalletId || wallet?.id !== historyWalletId)) {
        throw new Error(t('The original wallet is no longer available.'));
      }
      if (wallet) {
        const identity = JSON.stringify([wallet.address, tokenId, address, amount]);
        if (recoveredDraft.current?.identity === identity &&
            (!historyTxId || historyTxId === recoveredDraft.current.txId)) {
          setPreviousTxId(recoveredDraft.current.txId);
          setConfirmedRecovery(true);
          return;
        }
        const [ledger, stage] = await Promise.all([readOperationLedger(wallet.address, 'send_transfer'),
          getRecordedTransfer(`operation:${wallet.address}:send_transfer:execute`)]);
        const txId = ledger?.stages.execute?.txId ?? stage?.txId;
        const outcome = await checkRecordedSend({ wallet: wallet.address,
          expectedTxId: historyTxId || undefined,
          nextIdentity: identity,
          contract: txId ? { txId, identity: ledger?.identity } : null, readReceipt: readSolidTransferReceipt,
          isBusy: () => isApprovedOperationActive(wallet.address, 'send_transfer'),
          matchesCurrentContract: async saved => {
            const original = readSavedTransferIntent(saved);
            if (!original) return true; // Do not offer to resend an unclassifiable draft.
            if (original.tokenId !== tokenId || original.recipient !== address) return false;
            try {
              const token = await getTokenDetails(wallet.address, tokenId, false, wallet.id);
              if (token.tokenId !== tokenId) return true;
              return matchesSavedTransferIntent(saved, { tokenId, recipient: address, amountRaw: decimalToRaw(amount, token.decimals) });
            } catch { return true; }
          },
          finalize: (hash, receipt, isContract) => isContract
            ? reconcileConfirmedSendRental(wallet.address, hash, receipt) : Promise.resolve(true),
          finalizeFailed: (hash, receipt, isContract) => isContract
            ? reconcileConfirmedSendRental(wallet.address, hash, receipt, 'failed') : Promise.resolve(true),
        });
        if (outcome.status === 'confirmed' && outcome.txId) {
          if (outcome.belongsToCurrent) {
            recoveredDraft.current = { identity, txId: outcome.txId };
            setPreviousTxId(outcome.txId);
            setConfirmedRecovery(true);
          }
          clearWalletRuntimeCaches(wallet.address);
          triggerWalletDataRefresh(wallet.address);
          pendingDebits.settleReceipt(wallet.address, 'send_transfer', outcome.txId, 'confirmed');
          preserveNoticeOnExitRef.current = true;
          confirmedNotice(outcome.txId, wallet.address, t('{{operation}} confirmed on TRON.', { operation: t('Operation: Send') }), '/wallet', true);
          if (outcome.belongsToCurrent) return;
        } else if (outcome.status === 'failed' && outcome.txId) {
          const message = t('{{operation}} failed on TRON.', { operation: t('Operation: Send') });
          pendingDebits.settleReceipt(wallet.address, 'send_transfer', outcome.txId, 'failed');
          preserveNoticeOnExitRef.current = true;
          notice.showOperationResult(outcome.txId, 'error', message, wallet.address);
          if (outcome.belongsToCurrent) {
            setPreviousTxId(outcome.txId);
            setErrorText(message);
            return;
          }
          // The failed hash has a terminal chain receipt; the new draft will
          // obtain its own fresh price and still requires approval.
        } else if (outcome.status !== 'none') {
          setCheckingPrevious(true);
          if (outcome.txId && /^[a-f0-9]{64}$/i.test(outcome.txId)) setPreviousTxId(outcome.txId);
          throw new Error(isApprovedOperationActive(wallet.address, 'send_transfer')
            ? t('In progress: {{operation}}. Do not submit it again.', { operation: t(operationLabels.send_transfer) })
            : t('A previous transfer needs confirmation. No new payment was sent.'));
        }
      }
      if (historyTxId || !tokenId || !address || !amount) throw new Error(t('Send request is incomplete. Go back and enter address and amount again.'));
      const nextEstimate = await estimateAssetTransfer({
        tokenId,
        toAddress: address,
        amount,
        ...(historyRentalOrderId ? { expectedWalletId: historyWalletId, expectedWalletAddress: wallet?.address } : {}),
      });

      setEstimate(nextEstimate);
    } catch (error) {
      console.warn(error);
      setEstimate(null);
      setErrorText(error instanceof Error ? error.message : t('Failed to build send confirmation.'));
    } finally {
      setLoading(false);
    }
  }, [address, amount, confirmedNotice, historyRentalOrderId, historyTxId, historyWalletId, notice, t, tokenId, triggerWalletDataRefresh]);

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
    void loadBiometricsState();
  }, [loadBiometricsState]);

  useEffect(() => {
    if (!estimate || pendingTransfer || rentalFailure || visiblePaidSend || !feeIsCurrent) return;

    if (!estimate.trxCoverage.canCoverBurn && estimate.resources.energyShortfall === 0 && estimate.resources.bandwidthShortfall === 0) {
      if (burnWarningShownRef.current) return;

      burnWarningShownRef.current = true;
      notice.showErrorNotice(
        t('Not enough TRX. Top up at least {{amount}} TRX first.', {
          amount: formatTrxFromSunAmount(estimate.trxCoverage.missingTrxSun),
        }),
        3200
      );
      return;
    }

    burnWarningShownRef.current = false;
    notice.hideNotice();
  }, [estimate, feeIsCurrent, notice, pendingTransfer, rentalFailure, t, visiblePaidSend]);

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
    setChromeHidden(passcodeOpen);
  }, [passcodeOpen, setChromeHidden]);

  useEffect(() => () => { authRequest.current = null; }, [estimate]);

  const isApproveDisabled = sending || loading || !feeIsCurrent || !estimate || !!pendingTransfer || !!rentalFailure || !!visiblePaidSend || energyQuoteLoading || transactionFeeSun === null ||
    (!estimate.token.isNative && !operationFee.plan);
  const feeText = visiblePaidSend?.resume ? `${formatOperationSun(visiblePaidSend.resume.approval.feeSun)} TRX`
    : pendingTransfer || rentalFailure ? '—' : !feeIsCurrent ? t('Calculating...') : estimate?.token.isNative
    ? (transactionFeeSun === null ? t('Calculating...') : `${formatTrxFromSunAmount(transactionFeeSun)} TRX`)
    : operationFee.plan
      ? `${formatOperationSun(operationFee.plan.feeSun)} TRX`
      : t('Calculating...');
  const approvalProcessing = !passcodeOpen && (sending || energyRenting);
  const pendingDebitLabel = usePendingDebitLabel(estimate?.wallet.address, 'send_transfer');
  const briefApprovalOverlay = useBriefOperationOverlay(approvalProcessing);

  useEffect(() => {
    let cancelled = false;

    if (!estimate || estimate.wallet.kind === 'watch-only') {
      setEnergyQuote(null);
      setEnergyQuoteLoading(false);
      setPendingTransfer(null);
      return;
    }

    if (estimate.token.isNative && !historyRentalOrderId) {
      setEnergyQuote(null);
      setEnergyQuoteLoading(false);
      setTransactionFeeSun(estimate.resources.estimatedBurnSun);
      setPendingTransfer(null);
      setPricedEstimate(estimate);
      return;
    }

    setEnergyQuoteLoading(true);
    setEnergyQuote(null);
    setPaidSend(null);
    setPendingTransfer(null);
    setTransactionFeeSun(null);
    const { wallet, resources } = estimate;
    const needed = practicalTransferRental({
      ...resources, bandwidthStakedAvailable: resources.available.bandwidthStakedAvailable ?? 0,
    });
    void (async () => {
      const evidence = await readPaidSendEvidence(wallet.address);
      const { pending, ledger, prior, payment, hasFinalTransfer } = evidence;
      if (cancelled) return;
      if (historyRentalOrderId && (!payment || prior?.orderId !== historyRentalOrderId ||
          ledger?.approval.quote?.orderId !== historyRentalOrderId)) {
        return showUnresolved({ orderId: historyRentalOrderId, paymentConfirmed: false });
      }
      if (hasFinalTransfer || (ledger && Object.keys(ledger.stages).length > 0)) return showUnresolved();
      if (prior?.orderId && (payment || pending || ledger?.rentalReservedSun)) {
        try {
          if (payment) {
            try {
              const allowed = () => !cancelled && !isApprovedOperationActive(wallet.address, 'send_transfer');
              const refreshEstimate = () => estimateAssetTransfer({ tokenId: estimate.token.tokenId, toAddress: estimate.recipientAddress,
                amount: estimate.token.amount, expectedWalletAddress: wallet.address, expectedWalletId: wallet.id });
              const rental = await recoverSendRentalForReview(prior, allowed, !historyRentalOrderId);
              if (rental.status === 'closed') {
                if (!cancelled) {
                  clearWalletRuntimeCaches(wallet.address);
                  const fresh = await refreshEstimate();
                  if (!cancelled) setEstimate(fresh);
                }
                return;
              }
              const result = await resolvePaidSendForReview(estimate, evidence, {
                historyOrderId: historyRentalOrderId,
                verifyDelivery: async () => rental.txId,
                readFreshReview: refreshEstimate,
                releaseSettledDraft: async orderId => {
                  if (!allowed()) return false;
                  const active = await getActiveWallet();
                  return active?.id === wallet.id && active.address === wallet.address && allowed()
                    ? closeSettledSendTransfer(wallet.address, orderId) : false;
                },
              });
              if (result.status === 'fresh') {
                if (!cancelled) {
                  clearWalletRuntimeCaches(wallet.address);
                  const fresh = await refreshEstimate();
                  if (!cancelled) setEstimate(fresh);
                }
                return;
              }
              if (!cancelled) {
                setPendingTransfer({ recipient: ledger ? readSavedTransferIntent(ledger.identity)?.recipient : undefined,
                  rental: { orderId: prior.orderId, paymentConfirmed: true } });
                setPaidSend({ review: estimate, resume: 'resume' in result ? result.resume : null, status: result.status });
              }
              return;
            } catch (error) {
              // Only a verified refund can use the old settled-detach path.
              if (historyRentalOrderId || !(error instanceof RentalDeliveryFailedError) || error.status !== 'refunded') throw error;
            }
          }
          if (cancelled) return;
          const closed = ledger ? await archiveUnsentTransfer(wallet.address, prior.orderId,
            quote => prepareSettledTransferRentalDetach(wallet.address, prior.orderId!, quote))
            : (await detachSettledTransferRental(wallet.address, prior.orderId, prior), true);
          if (!closed) return showUnresolved({ orderId: prior.orderId, paymentConfirmed: false });
        } catch (error) {
          if (error instanceof RentalDeliveryFailedError) {
            if (!cancelled) setRentalFailure(error);
            return;
          }
          if (error instanceof RentalDeliveryPendingError) return showUnresolved(error);
          throw error;
        }
      }
      if (cancelled) return;
      if (historyRentalOrderId) return showUnresolved({ orderId: historyRentalOrderId, paymentConfirmed: false });
      const quote = await quoteForCurrentTransfer();
      if (!cancelled) {
        setEnergyQuote(quote);
        setTransactionFeeSun(resources.estimatedBurnSun);
        setPricedEstimate(estimate);
      }

      function showUnresolved(rental?: { orderId: string; paymentConfirmed: boolean }) {
        const original = ledger ? readSavedTransferIntent(ledger.identity) : null;
        if (!cancelled) setPendingTransfer({ recipient: original?.recipient, rental });
      }
    })().catch(() => {
      if (!cancelled) { setEnergyQuote(null); setErrorText(t('Unable to calculate transaction fee. Please try again.')); }
    }).finally(() => {
      if (!cancelled) setEnergyQuoteLoading(false);
    });
    async function quoteForCurrentTransfer() {
      if (!needed.energy && !needed.bandwidth) return null;
      let requestedBandwidth = needed.bandwidth;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const quote = await getEnergyResaleQuote({ purpose: 'send_transfer', wallet: wallet.address,
          requiredEnergy: needed.energy, requiredBandwidth: requestedBandwidth });
        if (quote?.mode !== 'tronix' || quote.wallet !== wallet.address || !quote.orderId ||
            quote.energyQuantity < needed.energy || Number(quote.bandwidthQuantity ?? 0) < requestedBandwidth ||
            (needed.energy === 0 && quote.energyQuantity !== 0)) return null;
        const payment = await estimateAssetTransfer({ tokenId: TRX_TOKEN_ID, toAddress: quote.paymentAddress,
          amount: quote.amountTrx, expectedWalletAddress: wallet.address, expectedWalletId: wallet.id });
        const requiredBandwidth = bandwidthRentalAfterPayment({
          transferBytes: resources.estimatedBandwidth,
          paymentBytes: payment.resources.estimatedBandwidth,
          free: payment.resources.available.bandwidthFreeAvailable ?? 0,
          staked: payment.resources.available.bandwidthStakedAvailable ?? 0,
        });
        if (Number(quote.bandwidthQuantity ?? 0) >= requiredBandwidth) return quote;
        requestedBandwidth = requiredBandwidth;
      }
      return null;
    }

    return () => {
      cancelled = true;
    };
  }, [estimate, historyRentalOrderId, t]);

  const handleReject = useCallback(() => {
    if (sending) return;
    preserveNoticeOnExitRef.current = true;
    notice.showNeutralNotice(t('Transfer rejected by user.'), 2200);
    goBackOrReplace(router, { fallback: '/send' });
  }, [notice, router, sending, t]);

  const executeApprovedSend = useCallback(async ({ isBackground, sendToBackground }: {
    isBackground: () => boolean; sendToBackground: () => boolean;
  }, request: SendAuthRequest, debit: PendingDebit) => {
    const { review: estimate, resume } = request;
    const approvedFeeSun = resume?.approval.maxFeeSun ?? approvedFeeRef.current;
    if (sendLock.current || approvedFeeSun === null) {
      debit?.notSubmitted();
      return;
    }
    sendLock.current = true;
    let completed = false;
    let verified = !resume;

    try {
      setSending(true);
      setApprovalStatusTitle(t('Sending transfer'));
      setApprovalStatusMessage(t('Submitting your transfer to the network...'));

      if (estimate.requestedTokenId !== estimate.token.tokenId) {
        throw new Error(
          t('Selected token changed before approval. Go back and rebuild the transfer.')
        );
      }

      if (resume) {
        setApprovalStatusMessage(t('Checking the paid rental before sending…'));
        const wallet = await getActiveWallet();
        if (wallet?.id !== resume.walletId || wallet.address !== resume.approval.wallet) {
          debit?.notSubmitted();
          setPaidSend({ review: estimate, resume: null, status: 'unverified' });
          return;
        }
        const [paymentTxId, freshReview] = await Promise.all([
          verifyDeliveredRental(resume.approval.quote),
          estimateAssetTransfer({ tokenId: estimate.token.tokenId, toAddress: estimate.recipientAddress,
            amount: estimate.token.amount, expectedWalletAddress: wallet.address, expectedWalletId: wallet.id }),
        ]);
        const fresh = matchPaidSend(freshReview, await readPaidSendEvidence(wallet.address));
        const activeWallet = await getActiveWallet();
        if (paymentTxId !== resume.resumePaidRental.paymentTxId || !samePaidSend(resume, fresh) ||
            activeWallet?.id !== wallet.id || activeWallet.address !== wallet.address) {
          debit?.notSubmitted();
          setPaidSend({ review: estimate, resume: null, status: 'unverified' });
          return;
        }
        if (!paidSendResourcesReady(resume, freshReview)) {
          debit?.notSubmitted();
          setPaidSend({ review: estimate, resume, status: 'resources_unavailable' });
          return;
        }
        verified = true;
      }
      const result = await sendWithResources({
        wallet: estimate.wallet.address,
        quote: resume?.approval.quote ?? energyQuote,
        review: estimate,
        approvedFeeSun,
        feeApproval: estimate.token.isNative ? undefined : resume?.approval ?? operationFee.approved.current ?? undefined,
        resumePaidRental: resume?.resumePaidRental,
        allowBurnFallback: !resume && !energyQuote,
        onProgress: progress => setApprovalStatusMessage(progress.step === 'energy-ready'
          ? t('Sending transfer...') : t('Preparing transfer...')),
        tokenId: estimate.token.tokenId,
        toAddress: estimate.recipientAddress,
        amount: estimate.token.amount,
        ...(estimate.token.recommendedFeeLimitSun > 0
          ? { feeLimitSun: estimate.token.recommendedFeeLimitSun }
          : {}),
      });

      completed = true;
      debit?.complete();
      preserveNoticeOnExitRef.current = true;
      confirmedNotice(result.txId, estimate.wallet.address, t('{{operation}} confirmed on TRON.', { operation: t('Operation: Send') }), '/wallet', isBackground());

      setPasscodeOpen(false);
      setPasscodeDigits('');
      setPasscodeError('');
      try {
        await rememberRecentRecipient({
          name: contactName || estimate.recipientAddress,
          address: estimate.recipientAddress,
        });
        const optimisticAmountFormatted = estimate.token.amount;
        await prependWalletHistoryCacheItem(estimate.wallet.address, {
          id: `${estimate.token.tokenId}:${result.txId}:SEND:${estimate.token.amountRaw}`,
          txHash: result.txId,
          type: 'OUT',
          displayType: 'SEND',
          amountRaw: estimate.token.amountRaw,
          amountFormatted: optimisticAmountFormatted,
          timestamp: Date.now(),
          from: estimate.wallet.address,
          to: estimate.recipientAddress,
          counterpartyAddress: estimate.recipientAddress,
          counterpartyLabel: contactName || estimate.recipientAddress,
          isKnownContact: Boolean(contactName),
          tronscanUrl: result.explorerUrl,
          tokenId: estimate.token.tokenId,
          tokenName: estimate.token.name,
          tokenSymbol: estimate.token.symbol,
          tokenLogo: estimate.token.logo || undefined,
        });
        await prependTokenHistoryCacheItem(estimate.wallet.address, estimate.token.tokenId, {
          id: result.txId,
          txHash: result.txId,
          type: 'OUT',
          displayType: 'SEND',
          amountRaw: estimate.token.amountRaw,
          amountFormatted: optimisticAmountFormatted,
          timestamp: Date.now(),
          from: estimate.wallet.address,
          to: estimate.recipientAddress,
          counterpartyAddress: estimate.recipientAddress,
          counterpartyLabel: contactName || estimate.recipientAddress,
          isKnownContact: Boolean(contactName),
          tronscanUrl: result.explorerUrl,
        });
      } catch (cacheError) {
        // A local history error is not a failure of an already confirmed transfer.
        console.warn('[4TEEN] Confirmed transfer history refresh pending', cacheError);
      }
      clearWalletRuntimeCaches(estimate.wallet.address);
      triggerWalletDataRefresh(estimate.wallet.address);
      try {
        // A direct TRX transfer never uses the separate token rental journal.
        if (!estimate.token.isNative) await completeEnergyRental('send_transfer', estimate.wallet.address, result.txId);
        await acknowledgeRecordedTransfer(`send:${estimate.wallet.address}`, result.txId);
      } catch (cleanupError) {
        // The transfer has already confirmed. Retain recovery state and report success.
        console.warn('[4TEEN] Confirmed transfer cleanup pending', cleanupError);
      }
    } catch (error) {
      console.warn(error);
      if (error instanceof RentalDeliveryFailedError) {
        if (error.status === 'paused') debit?.waitForRental(error.orderId);
        else debit?.complete();
        notice.showOperationResult(`rental:${error.orderId}`, 'error',
          t('{{operation}} was not sent. Check the original rental order.', { operation: t(operationLabels.send_transfer) }),
          estimate.wallet.address);
        setPaidSend(null);
        setPasscodeOpen(false);
        setPasscodeEntryOpen(false);
        setRentalFailure(error);
        return;
      }
      if (error instanceof RentalDeliveryPendingError) {
        debit?.waitForRental(error.orderId);
        setPaidSend(null);
        setPendingTransfer({ rental: error });
        return;
      }
      if (error instanceof ConfirmationPendingError) {
        debit?.waitForReceipt(error.txId);
        setPaidSend(null);
        setPasscodeOpen(false);
        // The app-wide receipt monitor will publish the confirmed or failed result.
        sendToBackground();
        return;
      }
      if (resume) setPaidSend({ review: estimate, resume: null, status: 'unverified' });
      if (!verified) {
        debit?.notSubmitted();
        return; // Status recheck failed before submission; show it inline.
      }
      if (error instanceof TransactionFailedError) {
        debit?.complete();
        notice.showOperationResult(error.txId, 'error',
          t('{{operation}} failed on TRON.', { operation: t('Operation: Send') }), estimate.wallet.address);
      } else {
        notice.showOperationError(estimate.wallet.address, error instanceof Error ? t(error.message) : t('Transaction broadcast failed.'),
          t('Transaction broadcast failed.'));
        await debit?.reconcileFailure(async () => {
          const wallet = estimate.wallet.address;
          const outer = await getRecordedTransfer(`send:${wallet}`);
          if (outer?.identity === sendPreviewIdentity(estimate)) return outer.txId;
          if (!estimate.token.isNative) return operationHashFromJournal(
            await getRecordedTransfer(`operation:${wallet}:send_transfer:execute`),
            resume?.approval.operationId ?? operationFee.approved.current?.operationId,
          );
        });
      }
    } finally {
      sendLock.current = completed;
      setSending(false);
      setApprovalStatusTitle('');
      setApprovalStatusMessage('');
    }
  }, [operationFee.approved, confirmedNotice, contactName, energyQuote, notice, t, triggerWalletDataRefresh]);

  const performSend = useCallback(async (request: SendAuthRequest) => {
    if (authRequest.current !== request || estimate !== request.review || sendLock.current) return;
    authRequest.current = null;
    const { wallet, token } = request.review;
    await runApproved(wallet.address, 'send_transfer', (context, debit) => executeApprovedSend(context, request, debit), {
      tokenId: token.tokenId, symbol: token.symbol, amount: rawToDecimalString(token.amountRaw, token.decimals),
      intent: sendPreviewIdentity(request.review),
    });
  }, [estimate, executeApprovedSend, runApproved]);

  const handlePasscodeSubmit = useCallback(async () => {
    const request = authRequest.current;
    if (!request || (sending || energyRenting) || passcodeDigits.length !== 6) return;

    try {
      const ok = await verifyPasscode(passcodeDigits);
      if (authRequest.current !== request) return;

      if (!ok) {
        setPasscodeError(t('Wrong passcode.'));
        setPasscodeDigits('');
        return;
      }

      setPasscodeOpen(false);
      setPasscodeEntryOpen(false);
      setPasscodeDigits('');
      setPasscodeError('');

      await performSend(request);
    } catch (error) {
      console.warn(error);
      setPasscodeError(t('Failed to verify passcode.'));
      setPasscodeDigits('');
    }
  }, [energyRenting, passcodeDigits, performSend, sending, t]);

  useEffect(() => {
    if (passcodeOpen && passcodeDigits.length === 6) {
      void handlePasscodeSubmit();
    }
  }, [handlePasscodeSubmit, passcodeDigits, passcodeOpen]);

  const handlePasscodeDigitPress = useCallback((digit: string) => {
    if (sending || energyRenting) return;
    setPasscodeError('');
    setPasscodeDigits((prev) => {
      if (prev.length >= 6) return prev;
      return `${prev}${digit}`;
    });
  }, [energyRenting, sending]);

  const handlePasscodeBackspace = useCallback(() => {
    if (sending || energyRenting) return;
    setPasscodeError('');
    setPasscodeDigits((prev) => prev.slice(0, -1));
  }, [energyRenting, sending]);

  const closeApprovalAuth = useCallback(() => {
    authRequest.current = null;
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

  const handleBiometricApproval = useCallback(async (mode: 'send' | 'rent' = pendingApprovalMode) => {
    const request = authRequest.current;
    if (!request) return;
    if (!canUseBiometrics) {
      openPasscodeEntry();
      return;
    }

    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage:
          mode === 'rent'
            ? t('Confirm Energy Rental')
            : t('Confirm Transaction'),
        fallbackLabel: t('Use Passcode'),
        cancelLabel: t('Cancel'),
      });
      if (authRequest.current !== request) return;

      if (!result.success) {
        if (result.error === 'user_fallback') {
          openPasscodeEntry();
        } else if (!passcodeOpen) {
          authRequest.current = null;
        }
        return;
      }

      setPasscodeOpen(false);
      setPasscodeEntryOpen(false);
      setPasscodeDigits('');
      setPasscodeError('');

      await performSend(request);
    } catch (error) {
      if (authRequest.current === request && !passcodeOpen) authRequest.current = null;
      console.warn(error);
    }
  }, [canUseBiometrics, openPasscodeEntry, passcodeOpen, pendingApprovalMode, performSend, t]);

  const openApprovalAuth = useCallback((mode: 'send' | 'rent', preferPasscode = false) => {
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
    if (estimate && warnIfActive(estimate.wallet.address, 'send_transfer')) return;
    if (isApproveDisabled || !estimate || authRequest.current || statusActionInFlight.current) return;
    const expiresAt = operationFee.plan?.quote?.expiresAt;
    if (expiresAt && Date.parse(expiresAt) <= Date.now()) {
      void load();
      return;
    }
    operationFee.approved.current = operationFee.plan;
    approvedFeeRef.current = estimate?.token.isNative ? transactionFeeSun : operationFee.plan?.maxFeeSun ?? null;
    authRequest.current = { review: estimate, resume: null };
    openApprovalAuth(operationFee.plan?.quote ? 'rent' : 'send');
  }, [isApproveDisabled, load, openApprovalAuth, transactionFeeSun, operationFee.plan, operationFee.approved, estimate, warnIfActive]);

  const handleResume = useCallback(() => {
    if (estimate && warnIfActive(estimate.wallet.address, 'send_transfer')) return;
    if (!estimate || visiblePaidSend?.status !== 'ready' || !visiblePaidSend.resume ||
        sending || loading || refreshing || sendLock.current || authRequest.current || statusActionInFlight.current) return;
    authRequest.current = { review: estimate, resume: visiblePaidSend.resume };
    openApprovalAuth('send');
  }, [estimate, loading, openApprovalAuth, refreshing, sending, visiblePaidSend, warnIfActive]);

  const handleRefresh = useCallback(async () => {
    if (sending || authRequest.current || statusActionInFlight.current) return;
    statusActionInFlight.current = true;
    setCloseBlocked(false);
    setRefreshing(true);

    try {
      if (rentalFailure?.status === 'payment_absent' && estimate) {
        const wallet = estimate.wallet.address;
        const quote = await getPendingEnergyRentalQuote('send_transfer', wallet).catch(() => null);
        if (quote?.orderId === rentalFailure.orderId) {
          await releaseAbsentRentalIntent('send_transfer', wallet, quote).catch(() => false);
        }
      }
      // Render the current status inline; don't queue a stale pending toast.
      await load();
    } finally {
      statusActionInFlight.current = false;
      setRefreshing(false);
    }
  }, [estimate, load, rentalFailure, sending]);

  const checkingRental = Boolean(estimate && pendingTransfer?.rental && !visiblePaidSend && !rentalFailure);
  useFocusEffect(useCallback(() => {
    if (!checkingRental) return;
    const onReturn = AppState.addEventListener('change', state => {
      if (state === 'active') void handleRefresh();
    });
    return () => onReturn.remove();
  }, [checkingRental, handleRefresh]));

  const closeableOrderId = rentalFailure?.status === 'expired' ? rentalFailure.orderId :
    visiblePaidSend?.status === 'resources_unavailable' ? visiblePaidSend.resume?.resumePaidRental.orderId : undefined;
  const handleCloseExpired = useCallback(async () => {
    if (!estimate || !closeableOrderId || sending || authRequest.current || statusActionInFlight.current) return;
    statusActionInFlight.current = true;
    setRefreshing(true);
    setCloseBlocked(false);
    try {
      const wallet = await getActiveWallet();
      const closed = wallet?.id === estimate.wallet.id && wallet.address === estimate.wallet.address &&
        !isApprovedOperationActive(wallet.address, 'send_transfer') &&
        await (rentalFailure?.status === 'expired' ? closeExpiredSendTransfer : closeSettledSendTransfer)(wallet.address, closeableOrderId);
      if (closed) {
        approvedFeeRef.current = null;
        operationFee.approved.current = null;
        clearWalletRuntimeCaches(estimate.wallet.address);
        triggerWalletDataRefresh(estimate.wallet.address);
      } else {
        setCloseBlocked(true);
      }
    } catch {
      setCloseBlocked(true);
    } finally {
      try { await load(); } finally {
        statusActionInFlight.current = false;
        setRefreshing(false);
      }
    }
  }, [closeableOrderId, estimate, load, operationFee.approved, rentalFailure?.status, sending, triggerWalletDataRefresh]);

  if (loading && !estimate) {
    return <ScreenLoadingState label={t('Loading send confirmation...')} />;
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
          message={refreshing ? t('Updating transfer review...') : [pendingDebitLabel, approvalStatusMessage].filter(Boolean).join('\n')}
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
          <ScreenBrow label={t('CONFIRM')} variant="back" />

          {errorText || !estimate ? (
            <View style={styles.errorWrap}>
              <Text style={confirmedRecovery ? styles.detailLabel : styles.errorText}>
                {confirmedRecovery ? t('{{operation}} confirmed on TRON.', { operation: t('Operation: Send') })
                  : errorText || t('Unable to build confirmation.')}
              </Text>
              {checkingPrevious ? (
                <TouchableOpacity accessibilityRole="button" style={styles.secondaryButton} onPress={() => void handleRefresh()}>
                  <Text style={styles.secondaryButtonText}>{t('Check status').toUpperCase()}</Text>
                </TouchableOpacity>
              ) : null}
              {previousTxId ? (
                <TouchableOpacity accessibilityRole="button" style={styles.secondaryButton}
                  onPress={() => void Linking.openURL(`https://tronscan.org/#/transaction/${previousTxId}`).catch(() => {})}>
                  <Text style={styles.secondaryButtonText}>{t('View on Tronscan').toUpperCase()}</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ) : (
            <>
              <View style={styles.heroCard}>
                {estimate.token.logo ? (
                  <Image
                    source={{ uri: estimate.token.logo }}
                    style={styles.heroTokenWatermark}
                    contentFit="contain"
                  />
                ) : null}

                <View style={styles.heroTopRow}>
                  <View style={styles.heroWalletBlock}>
                    <Text style={styles.heroWalletName}>{estimate.wallet.name}</Text>
                    <Text style={styles.heroFromLabel}>{t('FROM')}</Text>
                    <Text style={styles.heroFromAddress}>{estimate.wallet.address}</Text>
                  </View>
                </View>

                <View style={styles.heroAmountRow}>
                  <View style={styles.heroAmountBlock}>
                    <Text style={styles.heroAmount}>{estimate.token.amount}</Text>
                  </View>

                  <View style={styles.heroTokenSide}>
                    <Text style={styles.heroBurnSideLabel}>{t('Estimated total fee')}</Text>
                    <Text
                      style={[
                        styles.heroBurnSideValue,
                      ]}
                      numberOfLines={3}
                      adjustsFontSizeToFit
                    >
                      {feeText}
                    </Text>
                  </View>
                </View>

                <View style={styles.heroTransferMeta}>
                  <View style={styles.heroAddressCol}>
                    <Text style={styles.heroAddressLabel}>{t('TO')}</Text>
                    {contactName ? <Text style={styles.heroRecipientName}>{contactName}</Text> : null}
                    <Text style={styles.heroRecipientAddress}>{estimate.recipientAddress}</Text>
                  </View>
                </View>
              </View>

              {rentalFailure || pendingTransfer || visiblePaidSend ? (
                <View style={[styles.detailCard, styles.rentalStatusCard]}>
                  <View>
                    <Text accessibilityLiveRegion="polite" style={styles.detailLabel}>{rentalFailure?.message ||
                      (visiblePaidSend?.status === 'ready'
                        ? t('Rental paid. Authenticate to resume the original transfer without paying for another rental.')
                        : visiblePaidSend?.status === 'resources_unavailable'
                        ? t('The paid rental was delivered, but the required resources are no longer available. The transfer was not sent.')
                        : visiblePaidSend?.status === 'unverified'
                        ? t('The original paid transfer could not be verified. Check its status before trying again.')
                        : pendingTransfer?.rental ? pendingTransfer.rental.paymentConfirmed
                        ? t('Rental payment sent. Waiting for Energy and Bandwidth…')
                        : t('Rental delivery is pending. Do not pay again.')
                        : t('A previous transfer needs confirmation. No new payment was sent.'))}</Text>
                  </View>
                  {rentalFailure || pendingTransfer?.rental ? (
                    <Text style={styles.detailLabel}>{rentalFailure?.orderId ?? pendingTransfer?.rental?.orderId}</Text>
                  ) : null}
                  {pendingTransfer?.recipient ? <Text style={styles.detailLabel}>{pendingTransfer.recipient}</Text> : null}
                  {visiblePaidSend?.status === 'ready' ? (
                    <TouchableOpacity accessibilityRole="button"
                      style={[styles.primaryButton, styles.rentalStatusAction, (refreshing || sending) && styles.primaryButtonDisabled]}
                      disabled={refreshing || sending} onPress={handleResume}>
                      {sending ? <ActivityIndicator color={colors.white} /> : (
                        <Text style={styles.primaryButtonText}>{t('Resume paid transfer').toUpperCase()}</Text>
                      )}
                    </TouchableOpacity>
                  ) : null}
                  <TouchableOpacity accessibilityRole="button" style={[styles.secondaryButton, styles.rentalStatusAction]} disabled={refreshing || sending} onPress={() => void handleRefresh()}>
                    <Text style={styles.secondaryButtonText}>{t('Check status').toUpperCase()}</Text>
                  </TouchableOpacity>
                  {closeableOrderId ? (
                    <>
                      <Text style={styles.detailLabel}>
                        {t('Closing keeps the rental in history. No transfer, new payment, or refund is sent.')}
                      </Text>
                      {closeBlocked ? (
                        <Text accessibilityLiveRegion="polite" style={styles.detailLabel}>
                          {t('The previous transfer could not be closed. Check its status before trying again.')}
                        </Text>
                      ) : null}
                      <TouchableOpacity accessibilityRole="button" style={[styles.secondaryButton, styles.rentalStatusAction]}
                        disabled={refreshing || sending} onPress={() => void handleCloseExpired()}>
                        <Text style={styles.secondaryButtonText}>{t('Close previous transfer').toUpperCase()}</Text>
                      </TouchableOpacity>
                    </>
                  ) : null}
                </View>
              ) : <TouchableOpacity
                activeOpacity={0.9}
                style={[
                  styles.primaryButton,
                  isApproveDisabled && styles.primaryButtonDisabled,
                ]}
                onPress={() => void handleApprove()}
                disabled={isApproveDisabled}
              >
                {sending ? (
                  <ActivityIndicator color={colors.white} />
                ) : (
                  <Text
                    style={styles.primaryButtonText}
                    numberOfLines={2}
                    adjustsFontSizeToFit
                    minimumFontScale={0.78}
                  >
                    {t('APPROVE & SEND')}
                  </Text>
                )}
              </TouchableOpacity>}

              <View style={styles.sectionBlock}>
                <Text style={styles.sectionEyebrow}>{t('TRANSFER REVIEW')}</Text>
                <View style={styles.detailCard}>
                  <View style={styles.detailRowFirst}>
                    <Text style={styles.detailLabel}>{t('Asset')}</Text>
                    <Text style={styles.detailValue}>{estimate.token.name}</Text>
                  </View>

                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('Amount')}</Text>
                    <Text style={styles.detailValue}>{estimate.token.amountDisplay}</Text>
                  </View>

                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('Estimated total fee')}</Text>
                    <Text style={styles.detailValueAccent}>
                      {feeText}
                    </Text>
                  </View>
                  {feeIsCurrent && !pendingTransfer && !rentalFailure && <OperationFeeDetails plan={operationFee.plan} nativeFeeSun={estimate.token.isNative ? transactionFeeSun : null} rowStyle={styles.detailRow}
                    labelStyle={styles.detailLabel} valueStyle={styles.detailValue} />}

                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>{t('TRX Available')}</Text>
                    <Text style={styles.detailValue}>{estimate.trxCoverage.trxBalanceDisplay}</Text>
                  </View>

                </View>
              </View>

              <TouchableOpacity
                activeOpacity={0.9}
                style={styles.secondaryButton}
                onPress={() => {
                  if (sending || energyRenting) {
                    if (continueApproved()) return;
                    preserveNoticeOnExitRef.current = true;
                    router.replace('/wallet');
                  }
                  else void handleReject();
                }}
              >
                <Text
                  style={styles.secondaryButtonText}
                  numberOfLines={2}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                >
                  {sending || energyRenting ? t('Continue in background').toUpperCase() : t('REJECT')}
                </Text>
              </TouchableOpacity>
            </>
          )}
        </ScrollView>
        <ApprovalAuthModal
          visible={passcodeOpen}
          eyebrow={t('Transaction Approval')}
          actionLabel={t('transfer')}
          passcodeError={passcodeError}
          digitsLength={passcodeDigits.length}
          canUseBiometrics={canUseBiometrics}
          biometricLabel={biometricLabel}
          passcodeEntryOpen={passcodeEntryOpen}
          submitting={sending || energyRenting}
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
  },

  heroTokenWatermark: {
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
  },

  heroWalletBlock: {
    flex: 1,
  },

  heroWalletName: {
    color: colors.white,
    fontSize: 18,
    lineHeight: 24,
    fontFamily: 'Sora_700Bold',
  },

  heroFromLabel: {
    marginTop: 8,
    color: colors.accent,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.6,
  },

  heroFromAddress: {
    marginTop: 4,
    color: colors.textDim,
    fontSize: 12,
    lineHeight: 18,
    fontFamily: 'Sora_600SemiBold',
  },

  heroAmountRow: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 14,
  },

  heroTokenSide: {
    width: 120,
    maxWidth: '45%',
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    paddingBottom: 2,
  },

  heroBurnSideLabel: {
    color: colors.accent,
    fontSize: 10,
    lineHeight: 13,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0,
    textAlign: 'right',
  },

  heroBurnSideValue: {
    marginTop: 3,
    color: colors.white,
    fontSize: 11,
    lineHeight: 15,
    fontFamily: 'Sora_700Bold',
    textAlign: 'right',
  },

  heroAmountBlock: {
    flex: 1,
    minHeight: 38,
    justifyContent: 'flex-end',
  },

  heroAmount: {
    color: colors.white,
    fontSize: 32,
    lineHeight: 38,
    fontFamily: 'Sora_700Bold',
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

  heroRecipientAddress: {
    marginTop: 4,
    color: colors.textDim,
    fontSize: 12,
    lineHeight: 18,
    fontFamily: 'Sora_600SemiBold',
  },

  heroBurnValueRisk: {
    color: colors.red,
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

  detailCard: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.surfaceSoft,
    paddingHorizontal: 14,
  },
  rentalStatusCard: {
    marginTop: 14,
    paddingVertical: 14,
    gap: 10,
  },
  rentalStatusAction: {
    marginTop: 0,
  },

  detailRow: {
    minHeight: 50,
    borderTopWidth: 1,
    borderTopColor: colors.lineSoft,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
  },

  detailRowFirst: {
    minHeight: 50,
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

  resourcesInlineRow: {
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: colors.lineSoft,
    gap: 10,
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
  resourceInlineLabelRisk: { color: colors.red },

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

  actions: {
    marginTop: 18,
    flexDirection: 'row',
    gap: 12,
    paddingTop: 18,
  },

  secondaryButton: {
    marginTop: 14,
    minHeight: 54,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    backgroundColor: 'rgba(255,255,255,0.04)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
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
    minHeight: 58,
    borderRadius: radius.sm,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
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

  errorWrap: {
    marginTop: 0,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.surfaceSoft,
    padding: 18,
  },

  errorText: {
    color: colors.red,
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
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'center',
    paddingHorizontal: layout.screenPaddingX,
  },

  authContent: {
    paddingBottom: 18,
  },

  authCard: {
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.surfaceSoft,
    borderRadius: radius.md,
    paddingHorizontal: layout.screenPaddingX,
    paddingTop: 16,
    paddingBottom: 16,
    marginBottom: 20,
  },

  authCardHeaderRow: {
    minHeight: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },

  authCardErrorText: {
    flex: 1,
    color: colors.red,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
    textAlign: 'right',
  },

  authTitle: {
    marginTop: 8,
    color: colors.white,
    fontSize: 34,
    lineHeight: 40,
    fontFamily: 'Sora_700Bold',
    maxWidth: '96%',
  },

  authTitleAccent: {
    color: colors.accent,
    fontFamily: 'Sora_700Bold',
  },

  authLead: {
    ...ui.lead,
    marginTop: 14,
    marginBottom: 22,
  },

  dotsRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 14,
    marginTop: 18,
    marginBottom: 6,
  },

  dot: {
    width: 14,
    height: 14,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.bg,
  },

  dotFilled: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },

  authCancelButton: {
    marginTop: 16,
    minHeight: 48,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },

  authCancelButtonText: {
    textTransform: 'uppercase',
    color: colors.textDim,
    fontSize: 14,
    lineHeight: 18,
    fontFamily: 'Sora_700Bold',
  },
});
