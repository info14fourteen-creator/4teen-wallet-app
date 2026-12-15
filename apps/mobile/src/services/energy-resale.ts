import { FOURTEEN_API_BASE_URL, getFourteenApiBaseUrls } from '../config/tron';
import { translateNow } from '../i18n';
import { TRX_TOKEN_ID } from './tron/api';
import AsyncStorage from '../privacy/async-storage';
import { sendAssetTransfer } from './wallet/send';
import { getRecordedTransfer, runRecordedTransfer } from './wallet/recorded-transfer';
import { canDetachTransferRental } from './wallet/transfer-fee';

const API_BASE_URL = FOURTEEN_API_BASE_URL.replace(/\/+$/, '');

export type EnergyResalePurpose =
  | 'ambassador_registration'
  | 'send_transfer'
  | 'swap'
  | 'direct_buy'
  | 'liquidity_execute'
  | 'ambassador_withdraw';

export type EnergyResaleQuote = {
  purpose: string;
  mode: string;
  wallet: string | null;
  paymentAddress: string;
  amountSun: string;
  amountTrx: string;
  energyQuantity: number;
  bandwidthQuantity?: number;
  readyEnergy?: number;
  readyBandwidth?: number;
  requiredEnergy?: number;
  requiredBandwidth?: number;
  packageCount?: number;
  rentalPeriodSeconds?: number;
  label?: string;
  orderId?: string;
  quoteId?: string;
  slug?: string;
  expiresAt?: string | null;
};

export type EnergyResaleConfirmation = {
  status?: string;
  energy_quantity?: number;
  row_json?: unknown;
};

export type EnergyResaleStatus = {
  purpose: string;
  wallet: string;
  ready: boolean;
  requiredEnergy: number;
  requiredBandwidth?: number;
  energyState?: {
    energyLimit?: number;
    energyUsed?: number;
    availableEnergy?: number;
    bandwidthLimit?: number;
    bandwidthUsed?: number;
    availableBandwidth?: number;
  };
  lastOrder?: {
    status?: string;
    payment_tx_hash?: string;
    order_id?: string | null;
    error_message?: string | null;
  } | null;
};

export type EnergyResaleProgress = {
  step: 'payment-submitted' | 'waiting-energy' | 'energy-ready';
  message: string;
};

export class RentalDeliveryPendingError extends Error {
  constructor(readonly orderId: string, readonly paymentConfirmed = false, readonly proofCanBeRetried = false) {
    super('Rental delivery is pending. Do not pay again.');
  }
}
export class RentalDeliveryFailedError extends Error {
  constructor(readonly orderId: string, readonly status: 'paused' | 'failed' | 'refunding' | 'refunded' | 'payment_absent' | 'expired') {
    super(translateNow(status === 'paused'
      ? 'Resource delivery is paused. The transfer was not sent. Do not pay again.'
      : status === 'refunding' ? 'Rental refund is in progress. The transfer was not sent.'
      : status === 'refunded' ? 'Rental payment was refunded. The transfer was not sent.'
      : status === 'expired' ? 'The paid rental has expired. Do not pay again.'
      : status === 'payment_absent' ? 'The rental payment did not go through. Start the transaction again.'
      : 'The paid rental could not be used. Check the original order.'));
  }
}

// A saved hash is not proof of payment. The broker verifies it on-chain and
// reports both delivery and the exact hash that was credited to this order.
export async function readRecordedRental(quote: EnergyResaleQuote) {
  if (quote.mode !== 'tronix' || !quote.wallet || !quote.orderId) return null;
  const saved = await getRecordedTransfer(`rental:${quote.wallet}:${quote.orderId}`);
  if (!saved) return null;
  if (saved.identity !== JSON.stringify([quote.wallet, quote.orderId, quote.paymentAddress, quote.amountTrx])) {
    throw new Error('Stored rental requires reconciliation');
  }
  return saved;
}

function isExpiredResourceDelivery(order: Record<string, unknown>) {
  return order.paymentStatus === 'confirmed' && order.fulfillmentClosed === 'resources_expired' &&
    (order.fulfillmentStatus === 'completed' ||
      (order.fulfillmentStatus === 'partial' && order.fulfillmentPaused === true));
}

export async function verifyDeliveredRental(quote: EnergyResaleQuote, options?: { allowActiveAdvance?: boolean }) {
  const saved = await readRecordedRental(quote);
  if (!saved || !quote.orderId) throw new Error('Stored rental requires reconciliation');
  const orderUrl = `https://tronix.rent/v1/energy/orders/${encodeURIComponent(quote.orderId)}`;
  const response = await fetchWithRentalTimeout(
    options?.allowActiveAdvance === true ? `${orderUrl}?walletExecutionVersion=2` : orderUrl, {})
    .catch(() => { throw new RentalDeliveryPendingError(quote.orderId!); });
  if (!response.ok) throw new RentalDeliveryPendingError(quote.orderId);
  const { ok, result } = (await readJson(response)) ?? {};
  if (!result || ok !== true) throw new RentalDeliveryPendingError(quote.orderId);
  if (ok !== true || !result || result.orderId !== quote.orderId || result.receiverAddress !== quote.wallet ||
      result.paymentAddress !== quote.paymentAddress || String(result.paymentAmountSun) !== quote.amountSun) {
    throw new Error(translateNow('Stored rental requires reconciliation'));
  }
  if (result.paymentTxHash === saved.txId) {
    if (isExpiredResourceDelivery(result)) {
      throw new RentalDeliveryFailedError(quote.orderId, 'expired');
    }
    if (result.paymentStatus === 'failed' && result.fulfillmentStatus === 'failed') {
      if (result.paymentFinality === 'payment_absent') throw new RentalDeliveryFailedError(quote.orderId, 'payment_absent');
      if (result.paymentFinality === 'payment_absent_provider_review') throw new RentalDeliveryFailedError(quote.orderId, 'paused');
    }
    if (result.paymentStatus === 'refunding' || result.paymentStatus === 'refunded') {
      throw new RentalDeliveryFailedError(quote.orderId, result.paymentStatus);
    }
    if (result.fulfillmentStatus !== 'completed' && result.fulfillmentPaused === true) {
      throw new RentalDeliveryFailedError(quote.orderId, 'paused');
    }
    if (result.paymentStatus === 'failed' || result.fulfillmentStatus === 'failed') {
      throw new RentalDeliveryFailedError(quote.orderId, 'failed');
    }
  }
  const advanceReady = options?.allowActiveAdvance === true && result.paymentStatus === 'submitted' &&
    result.walletExecutionReady === true && result.fulfillmentPaused !== true &&
    typeof result.walletExecutionExpiresAt === 'string' && Date.parse(result.walletExecutionExpiresAt) > Date.now();
  // A managed response can explicitly report expired or otherwise unusable resources,
  // even once payment has settled. Preserve the older non-managed flow only.
  const settledReady = result.paymentStatus === 'confirmed' &&
    ((result.providerCode !== 'wallet-funded' && result.walletExecutionReady === undefined &&
      result.walletExecutionExpiresAt === undefined) || (result.walletExecutionReady === true &&
      typeof result.walletExecutionExpiresAt === 'string' && Date.parse(result.walletExecutionExpiresAt) > Date.now()));
  // Early execution is permitted only by the broker's explicit proof for
  // this delivery. Recovery/closing paths still require a completed rental.
  const deliveryUsable = result.fulfillmentStatus === 'completed' ||
    (options?.allowActiveAdvance === true && result.providerCode === 'wallet-funded' &&
      result.fulfillmentStatus === 'partial' && result.walletExecutionStage === 'included' &&
      result.fulfillmentPaused !== true && result.walletExecutionReady === true);
  if (result.paymentTxHash !== saved.txId || (!settledReady && !advanceReady) || !deliveryUsable ||
      !(Number(result.energyAmount) >= Number(quote.energyQuantity)) ||
      !(Number(result.bandwidthAmount) >= Number(quote.bandwidthQuantity ?? 0))) {
    const matchedPayment = result.paymentTxHash === saved.txId;
    throw new RentalDeliveryPendingError(quote.orderId, matchedPayment && result.paymentStatus === 'confirmed',
      matchedPayment || !result.paymentTxHash);
  }
  return saved.txId;
}

// Closing only releases the local execution slot. Keep the payment journal
// and never treat a provider pause as a successful delivery or refund.
export async function verifySwapRentalCanBeClosed(quote: EnergyResaleQuote, options?: { explicitCancel?: boolean }) {
  if (quote.purpose !== 'swap' || !quote.orderId || !quote.wallet) throw new Error('Stored rental requires reconciliation');
  try {
    await verifyDeliveredRental(quote);
  } catch (error) {
    if (!(error instanceof RentalDeliveryFailedError)) throw error;
    if (error.status === 'expired') return;
    if (!options?.explicitCancel || error.status !== 'paused') throw error;
    await prepareSettledTransferRentalDetach(quote.wallet, quote.orderId, quote, 'explicit-paused-close', 'swap');
  }
}

// Only release the local slot. The original payment and provider record remain
// intact. A missing or still-processing order never authorizes a new payment.
export async function detachSettledTransferRental(wallet: string, orderId: string, expectedQuote?: EnergyResaleQuote) {
  const close = await prepareSettledTransferRentalDetach(wallet, orderId, expectedQuote);
  await close();
}

// Check the evidence before the caller archives its operation, but keep the
// pending rental slot until the caller has durably recorded that closure.
export async function prepareSettledTransferRentalDetach(wallet: string, orderId: string, expectedQuote?: EnergyResaleQuote,
  mode: 'settled' | 'explicit-expired-close' | 'explicit-paused-close' = 'settled',
  purpose: EnergyResalePurpose = 'send_transfer') {
  const key = pendingRentalKey(purpose, wallet);
  if (rentalInflight.has(key)) throw new RentalDeliveryPendingError(orderId);
  const pending = await getPendingEnergyRentalQuote(purpose, wallet);
  if (pending && pending.orderId !== orderId) throw new Error('Stored rental requires reconciliation');
  const recorded = pending ?? expectedQuote;
  if (!recorded || recorded.mode !== 'tronix' || recorded.wallet !== wallet ||
      recorded.purpose !== purpose || recorded.orderId !== orderId ||
      (expectedQuote && (expectedQuote.paymentAddress !== recorded.paymentAddress || expectedQuote.amountSun !== recorded.amountSun))) {
    throw new Error('Stored rental requires reconciliation');
  }
  const payment = await readRecordedRental(recorded);
  const response = await fetchWithRentalTimeout(`https://tronix.rent/v1/energy/orders/${encodeURIComponent(orderId)}`, {})
    .catch(() => { throw new RentalDeliveryPendingError(orderId); });
  const payload = response.ok ? await readJson(response) : null;
  const order = payload?.ok === true ? payload.result : null;
  const paymentConfirmed = Boolean(payment && order?.orderId === orderId && order.receiverAddress === wallet &&
    order.paymentAddress === recorded.paymentAddress && String(order.paymentAmountSun) === recorded.amountSun &&
    order.paymentTxHash === payment.txId && order.paymentStatus === 'confirmed');
  const expired = paymentConfirmed && isExpiredResourceDelivery(order);
  if (mode === 'explicit-expired-close') {
    if (!expired) throw new RentalDeliveryPendingError(orderId, paymentConfirmed);
  } else if (mode === 'explicit-paused-close') {
    if (!paymentConfirmed || order?.fulfillmentPaused !== true) throw new RentalDeliveryPendingError(orderId, paymentConfirmed);
  } else {
    if (expired) throw new RentalDeliveryFailedError(orderId, 'expired');
    if (paymentConfirmed && order.fulfillmentStatus !== 'completed' && order.fulfillmentPaused === true) {
      throw new RentalDeliveryFailedError(orderId, 'paused');
    }
    if (!order || !canDetachTransferRental(recorded, order, payment?.txId ?? null)) {
      throw new RentalDeliveryPendingError(orderId, paymentConfirmed);
    }
  }
  return async () => {
    if (rentalInflight.has(key)) throw new RentalDeliveryPendingError(orderId, paymentConfirmed);
    const current = await getPendingEnergyRentalQuote(purpose, wallet);
    if (!current) return;
    if (current.orderId !== orderId || current.paymentAddress !== recorded.paymentAddress || current.amountSun !== recorded.amountSun) {
      throw new Error('Stored rental requires reconciliation');
    }
    await AsyncStorage.removeItem(key);
  };
}

export async function closeExpiredSendTransfer(wallet: string, orderId: string) {
  const { archiveUnsentTransfer } = await import('./wallet/operation-ledger');
  try {
    return await archiveUnsentTransfer(wallet, orderId,
      quote => prepareSettledTransferRentalDetach(wallet, orderId, quote, 'explicit-expired-close'));
  } catch (error) {
    if (error instanceof RentalDeliveryPendingError) return false;
    throw error;
  }
}

export async function closeSettledSendTransfer(wallet: string, orderId: string) {
  const { archiveUnsentTransfer } = await import('./wallet/operation-ledger');
  return archiveUnsentTransfer(wallet, orderId, quote => prepareSettledTransferRentalDetach(wallet, orderId, quote));
}

export async function closeContractRentalFromHistory(wallet: string, purpose: EnergyResalePurpose, orderId?: string,
  operationId?: string) {
  const { isApprovedOperationActive } = await import('./wallet/approved-operation');
  const { archiveUnsentBuy, archiveUnsentRentalAfterCheck, readOperationLedger } = await import('./wallet/operation-ledger');
  if (isApprovedOperationActive(wallet, purpose)) return 'pending';
  const prepareClose = async (quote: EnergyResaleQuote) => {
    if (!orderId) throw new Error('Stored rental requires reconciliation');
    try {
      return await prepareSettledTransferRentalDetach(wallet, orderId, quote, 'settled', purpose);
    } catch (error) {
      if (!(error instanceof RentalDeliveryFailedError) ||
          (error.status !== 'expired' && error.status !== 'paused')) throw error;
      if (error.status === 'expired') {
        return prepareSettledTransferRentalDetach(wallet, orderId, quote, 'explicit-expired-close', purpose);
      }
      // A confirmed payment with a paused provider can still be accounted for.
      // Check it again before releasing the local execution slot.
      return prepareSettledTransferRentalDetach(wallet, orderId, quote, 'explicit-paused-close', purpose);
    }
  };
  if (purpose === 'direct_buy') return archiveUnsentBuy(wallet, { operationId, orderId }, prepareClose);
  if (!orderId) return 'changed';
  const stageKey = `operation:${wallet}:${purpose}:execute`;
  const ledger = await readOperationLedger(wallet, purpose);
  if (!ledger || (operationId !== undefined && ledger.approval.operationId !== operationId) ||
      ledger.approval.quote?.orderId !== orderId) return 'changed';
  if (ledger.stages.execute || await getRecordedTransfer(stageKey)) return 'submitted';
  const closed = await archiveUnsentRentalAfterCheck(wallet, purpose, orderId, prepareClose, ledger.approval.operationId);
  return closed ? 'canceled' : await getRecordedTransfer(stageKey) ? 'submitted' : 'pending';
}

export async function recoverSendRentalForReview(quote: EnergyResaleQuote, allowed: () => boolean, canClose = true):
  Promise<{ status: 'delivered'; txId: string } | { status: 'closed' }> {
  if (quote.purpose !== 'send_transfer' || !quote.wallet || !quote.orderId) {
    throw new Error('Stored rental requires reconciliation');
  }
  try {
    return { status: 'delivered', txId: await recoverRecordedRentalOnReturn(quote, allowed) };
  } catch (error) {
    if (!canClose || !(error instanceof RentalDeliveryFailedError) || error.status !== 'expired' || !allowed()) throw error;
    // The broker has reported terminal resource expiry, not merely an elapsed
    // payment window. The ledger close checks again and refuses a signed SEND.
    if (!await closeExpiredSendTransfer(quote.wallet, quote.orderId)) throw error;
    return { status: 'closed' };
  }
}

export async function reconcilePaidRental(quote: EnergyResaleQuote) {
  return recoverRecordedRentalOnReturn(quote);
}

const recoveryProofAttempts = new Map<string, number>();
const RECOVERY_PROOF_INTERVAL_MS = 30_000;

// Recover protocol delivery, not authorization to spend. This is safe to call
// from a status check or when returning to the app after a process restart.
export async function recoverRecordedRentalOnReturn(quote: EnergyResaleQuote, allowed = () => true) {
  try {
    return await verifyDeliveredRental(quote);
  } catch (error) {
    if (!(error instanceof RentalDeliveryPendingError) || !error.proofCanBeRetried ||
        !quote.wallet || !quote.orderId || !allowed()) throw error;
    const purpose = quote.purpose as EnergyResalePurpose;
    const key = pendingRentalKey(purpose, quote.wallet);
    if (rentalInflight.has(key)) throw error;
    const current = await getPendingEnergyRentalQuote(purpose, quote.wallet);
    if (!current || current.orderId !== quote.orderId || current.paymentAddress !== quote.paymentAddress ||
        current.amountSun !== quote.amountSun || current.amountTrx !== quote.amountTrx) throw error;
    const payment = await readRecordedRental(current);
    if (!payment || !allowed() || rentalInflight.has(key)) throw error;
    const proofKey = `${current.orderId}:${payment.txId}`;
    const now = Date.now();
    for (const [prior, timestamp] of recoveryProofAttempts) {
      if (now - timestamp >= RECOVERY_PROOF_INTERVAL_MS) recoveryProofAttempts.delete(prior);
    }
    if (recoveryProofAttempts.has(proofKey)) throw error;
    recoveryProofAttempts.set(proofKey, now);
    await registerRecordedRentalPayment(current, undefined, { expectedHash: payment.txId, allowed });
    if (!allowed()) throw error;
    return verifyDeliveredRental(current);
  }
}

async function registerRecordedRentalPayment(quote: EnergyResaleQuote, metadata?: Record<string, unknown>,
  recovery?: { expectedHash: string; allowed: () => boolean }) {
  const payment = await readRecordedRental(quote);
  if (!payment || !quote.orderId || !quote.wallet) throw new Error('Stored rental requires reconciliation');
  if (recovery && (payment.txId !== recovery.expectedHash || !recovery.allowed() ||
      rentalInflight.has(pendingRentalKey(quote.purpose, quote.wallet)))) return;
  const slug = quote.purpose === 'ambassador_registration' ? quote.slug : undefined;
  if (quote.purpose === 'ambassador_registration' && (typeof slug !== 'string' || !/^[a-z0-9_-]{3,24}$/.test(slug))) return;
  await confirmEnergyResalePayment({
    metadata: slug ? { ...metadata, slug } : metadata,
    purpose: quote.purpose as EnergyResalePurpose,
    wallet: quote.wallet,
    rentalOrderId: quote.orderId,
    paymentTxId: payment.txId,
    requiredEnergy: quote.requiredEnergy,
    requiredBandwidth: quote.requiredBandwidth,
    waitForDelivery: false,
    walletAdvanceRecoveryVersion: 1,
  }).catch(() => {}); // Ambiguous transport response: continue checking the original order.
}

class EnergyResaleApiError extends Error {
  status: number;
  details: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'EnergyResaleApiError';
    this.status = status;
    this.details = details;
  }
}

function isServerSideRentalError(error: unknown) {
  if (!(error instanceof EnergyResaleApiError)) {
    return false;
  }

  return error.status >= 500;
}

function toUserFacingEnergyResaleError(error: unknown) {
  if (isServerSideRentalError(error)) {
    return new Error(
      translateNow('Energy rental failed.')
    );
  }

  return error instanceof Error ? error : new Error(translateNow('Energy rental failed.'));
}

function toUserFacingEnergyResaleFailureMessage(message: string | null | undefined) {
  const text = String(message || '').trim();

  if (!text) {
    return translateNow('Energy rental failed.');
  }

  if (/operator wallet does not have enough confirmed trx|top up gas station deposit address/i.test(text)) {
    return translateNow(
      'Energy rental is temporarily unavailable. Your buy has not been sent yet.'
    );
  }

  return text;
}

function shouldRetryAcrossOrigins(error: unknown) {
  if (!(error instanceof EnergyResaleApiError)) {
    return true;
  }

  return error.status >= 500;
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildApiUrl(path: string, params?: Record<string, string>) {
  const url = new URL(`${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`);

  Object.entries(params || {}).forEach(([key, value]) => {
    if (value) {
      url.searchParams.set(key, value);
    }
  });

  return url.toString();
}

async function readJson(response: Response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function fetchWithRentalTimeout(url: string, options: RequestInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonOrThrow<T>(url: string, options: RequestInit): Promise<T> {
  const response = await fetchWithRentalTimeout(url, options);
  const payload = await readJson(response);

  if (!response.ok || response.status === 202 || payload?.ok === false) {
    throw new EnergyResaleApiError(
      payload?.error ||
        translateNow('Request failed with status {{status}}.', {
          status: String(response.status),
        }),
      response.status,
      payload?.details
    );
  }

  return payload as T;
}

async function fetchJsonAcrossApiOrigins<T>(
  path: string,
  optionsFactory: (baseUrl: string) => { url: string; options: RequestInit }
): Promise<T> {
  const origins = getFourteenApiBaseUrls();
  let lastError: unknown = null;

  for (const baseUrl of origins) {
    try {
      const { url, options } = optionsFactory(baseUrl);
      return await fetchJsonOrThrow<T>(url, options);
    } catch (error) {
      lastError = error;
      if (!shouldRetryAcrossOrigins(error)) {
        throw error;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(translateNow('4TEEN API is unavailable'));
}

export async function getManagedSwapRentalPreview(wallet: string, requiredEnergy: number, requiredBandwidth: number,
  bandwidthStages?: number[]) {
  const path = '/resources/rental/preview';
  try {
    const payload = await fetchJsonAcrossApiOrigins<{ result?: {
      quoteId: string; receiverAddress: string; energyAmount: number; bandwidthAmount: number;
      amountSun: string; expiresAt: string; paymentBandwidth?: number; paymentBurnBytes?: number;
    } }>(path, baseUrl => ({
      url: buildApiUrl(path).replace(API_BASE_URL, baseUrl.replace(/\/+$/, '')),
      options: { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wallet, requiredEnergy, requiredBandwidth, bandwidthStages }) },
    }));
    return payload.result ?? null;
  } catch (error) {
    if (error instanceof EnergyResaleApiError && [404, 503].includes(error.status)) {
      return error.status === 404 ? undefined : null;
    }
    throw error;
  }
}

export async function getEnergyResaleQuote(input: {
  purpose: EnergyResalePurpose;
  wallet: string;
  requiredEnergy?: number;
  requiredBandwidth?: number;
  bandwidthStages?: number[];
  metadata?: Record<string, unknown>;
}): Promise<EnergyResaleQuote | null> {
  try {
    const payload = await fetchJsonAcrossApiOrigins<{ ok?: boolean; result?: EnergyResaleQuote }>(
      '/resources/rental/quote',
      (baseUrl) => ({
        url: buildApiUrl('/resources/rental/quote').replace(API_BASE_URL, baseUrl.replace(/\/+$/, '')),
        options: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(input.metadata || {}),
            purpose: input.purpose,
            wallet: input.wallet,
            requiredEnergy: input.requiredEnergy,
            requiredBandwidth: input.requiredBandwidth,
            bandwidthStages: input.bandwidthStages,
          }),
        },
      })
    );

    const quote = payload.result;
    // TRON does not allow a native payment to its own sender. Such a
    // fresh quote is not executable; review the network fee without it.
    if (quote?.paymentAddress?.trim() === input.wallet.trim()) return null;
    return quote || null;
  } catch (error) {
    console.info('[4TEEN] energy resale quote unavailable:', error);
    return null;
  }
}

export async function confirmEnergyResalePayment(input: {
  purpose: EnergyResalePurpose;
  wallet: string;
  paymentTxId: string;
  rentalOrderId?: string;
  requiredEnergy?: number;
  requiredBandwidth?: number;
  metadata?: Record<string, unknown>;
  onProgress?: (progress: EnergyResaleProgress) => void;
  waitForDelivery?: boolean;
  walletAdvanceRecoveryVersion?: 1;
}): Promise<EnergyResaleConfirmation> {
  try {
    const payload = await fetchJsonAcrossApiOrigins<{
      ok?: boolean;
      result?: EnergyResaleConfirmation;
    }>(
      '/resources/rental/confirm',
      (baseUrl) => ({
        url: buildApiUrl('/resources/rental/confirm').replace(API_BASE_URL, baseUrl.replace(/\/+$/, '')),
        options: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(input.metadata || {}),
            purpose: input.purpose,
            wallet: input.wallet,
            paymentTxId: input.paymentTxId,
            walletAdvanceRecoveryVersion: input.walletAdvanceRecoveryVersion,
            rentalOrderId: input.rentalOrderId,
            requiredEnergy: input.requiredEnergy,
            requiredBandwidth: input.requiredBandwidth,
          }),
        },
      })
    );

    if (!payload.result || payload.result.status !== 'completed') {
      throw new EnergyResaleApiError('Energy delivery pending', 202);
    }
    if (input.waitForDelivery !== false) await waitForEnergyResaleReady(input);
    return payload.result;
  } catch (error) {
    if (input.waitForDelivery === false) throw error;
    if (isServerSideRentalError(error)) {
      throw toUserFacingEnergyResaleError(error);
    }

    if (!(error instanceof EnergyResaleApiError) || error.status !== 202) {
      throw toUserFacingEnergyResaleError(error);
    }

    input.onProgress?.({
      step: 'waiting-energy',
      message: translateNow(
        'Energy rental payment confirmed. Waiting for Energy delivery. The final transaction has not been sent yet.'
      ),
    });

    const status = await waitForEnergyResaleReady({
      purpose: input.purpose,
      wallet: input.wallet,
      rentalOrderId: input.rentalOrderId,
      requiredEnergy: input.requiredEnergy,
      requiredBandwidth: input.requiredBandwidth,
      onProgress: input.onProgress,
    });

    return {
      status: 'completed',
      row_json: {
        mode: 'resale',
        energyState: status.energyState,
      },
    };
  }
}

export async function getEnergyResaleStatus(input: {
  purpose: EnergyResalePurpose;
  wallet: string;
  rentalOrderId?: string;
  requiredEnergy?: number;
  requiredBandwidth?: number;
}): Promise<EnergyResaleStatus> {
  let payload: { ok?: boolean; result?: EnergyResaleStatus };

  try {
    payload = await fetchJsonAcrossApiOrigins<{ ok?: boolean; result?: EnergyResaleStatus }>(
      '/resources/rental/status',
      (baseUrl) => ({
        url: buildApiUrl('/resources/rental/status', {
          purpose: input.purpose,
          wallet: input.wallet,
          rentalOrderId: input.rentalOrderId || '',
          requiredEnergy: input.requiredEnergy ? String(input.requiredEnergy) : '',
          requiredBandwidth: input.requiredBandwidth ? String(input.requiredBandwidth) : '',
        }).replace(API_BASE_URL, baseUrl.replace(/\/+$/, '')),
        options: { method: 'GET' },
      })
    );
  } catch (error) {
    throw toUserFacingEnergyResaleError(error);
  }

  if (!payload.result) {
    throw new Error(translateNow('Energy resale status is unavailable'));
  }

  return payload.result;
}

async function waitForEnergyResaleReady(input: {
  purpose: EnergyResalePurpose;
  wallet: string;
  rentalOrderId?: string;
  requiredEnergy?: number;
  requiredBandwidth?: number;
  onProgress?: (progress: EnergyResaleProgress) => void;
}) {
  let lastStatus: EnergyResaleStatus | null = null;

  for (let attempt = 0; attempt < 20; attempt += 1) {
    lastStatus = await getEnergyResaleStatus(input);

    if (lastStatus.lastOrder?.status === 'failed') {
      throw new Error(toUserFacingEnergyResaleFailureMessage(lastStatus.lastOrder.error_message));
    }
    const resourcesReady =
      Number(lastStatus.energyState?.availableEnergy ?? -1) >= Number(input.requiredEnergy || 0) &&
      Number(lastStatus.energyState?.availableBandwidth ?? -1) >= Number(input.requiredBandwidth || 0);
    if (lastStatus.ready && resourcesReady) {
      input.onProgress?.({
        step: 'energy-ready',
        message: translateNow('Energy is live. Continuing transaction...'),
      });
      return lastStatus;
    }

    if (lastStatus.lastOrder?.status === 'failed') {
      throw new Error(
        toUserFacingEnergyResaleFailureMessage(lastStatus.lastOrder.error_message)
      );
    }

    input.onProgress?.({
      step: 'waiting-energy',
      message:
        attempt < 5
          ? translateNow('Waiting for Energy delivery. Keep this screen open.')
          : translateNow('Energy is still pending. Keep this screen open. The final transaction will continue automatically as soon as Energy arrives.'),
    });

    await wait(attempt < 5 ? 3000 : 5000);
  }

  const available = lastStatus?.energyState?.availableEnergy ?? 0;
  throw new Error(
    translateNow('Energy rental is still pending. Available Energy: {{amount}}. Pull to refresh in a moment.', {
      amount: available,
    })
  );
}

const rentalInflight = new Map<string, ReturnType<typeof rentEnergyOnce>>();
function pendingRentalKey(purpose: string, wallet: string) {
  return `pending-rental:v1:${wallet}:${purpose}`;
}

export async function getPendingEnergyRentalQuote(purpose: EnergyResalePurpose, wallet: string): Promise<EnergyResaleQuote | null> {
  const raw = await AsyncStorage.getItem(pendingRentalKey(purpose, wallet));
  if (raw === null) return null;
  const quote = JSON.parse(raw) as EnergyResaleQuote;
  if (quote.wallet !== wallet || quote.purpose !== purpose || !quote.orderId || quote.mode !== 'tronix') {
    throw new Error('Stored rental requires reconciliation');
  }
  return quote;
}

// Persist only proof of the existing relay payment, not a spendable transaction.
// Used after the relay has permanently stopped dispatching this job.
export async function adoptPaidSwapRental(quote: EnergyResaleQuote, paymentTxId: string) {
  if (quote.mode !== 'tronix' || quote.purpose !== 'swap' || !quote.wallet || !quote.orderId ||
      !/^[a-f0-9]{64}$/.test(paymentTxId)) throw new Error('Stored rental requires reconciliation');
  const url = `https://tronix.rent/v1/energy/orders/${encodeURIComponent(quote.orderId)}`;
  const response = await fetchWithRentalTimeout(url, {});
  const payload = response.ok ? await readJson(response) : null;
  const order = payload?.result;
  if (payload?.ok !== true || order?.orderId !== quote.orderId || order.receiverAddress !== quote.wallet ||
      order.paymentAddress !== quote.paymentAddress || String(order.paymentAmountSun) !== quote.amountSun ||
      order.paymentTxHash !== paymentTxId || order.paymentStatus !== 'confirmed')
    throw new Error('Stored rental requires reconciliation');
  const existing = await getPendingEnergyRentalQuote('swap', quote.wallet);
  const recorded = await readRecordedRental(quote);
  if (existing && existing.orderId !== quote.orderId || recorded && recorded.txId !== paymentTxId)
    throw new Error('Stored rental requires reconciliation');
  const paymentKey = `recorded-transfer:v1:rental:${quote.wallet}:${quote.orderId}`;
  await AsyncStorage.multiSet([[paymentKey, JSON.stringify({ version: 1, txId: paymentTxId,
    identity: JSON.stringify([quote.wallet, quote.orderId, quote.paymentAddress, quote.amountTrx]) })],
  [pendingRentalKey('swap', quote.wallet), JSON.stringify(quote)]]);
}

// Only an explicit, matching finality verdict can release a locally signed rental.
// Never archive a pending provider outcome, a signed main transaction, or the original payment journal.
export async function releaseAbsentRentalIntent(purpose: EnergyResalePurpose, wallet: string, quote: EnergyResaleQuote) {
  if (quote.purpose !== purpose || quote.wallet !== wallet || !quote.orderId || rentalInflight.has(pendingRentalKey(purpose, wallet))) return false;
  const saved = await readRecordedRental(quote);
  if (!saved) return false;
  const response = await fetchWithRentalTimeout(`https://tronix.rent/v1/energy/orders/${encodeURIComponent(quote.orderId)}`, {})
    .catch(() => null);
  if (!response?.ok) return false;
  const payload = await readJson(response);
  if (payload?.ok !== true || payload.result?.paymentFinality !== 'payment_absent' ||
      !canDetachTransferRental(quote, payload.result, saved.txId)) return false;
  const { archiveUnsentRental } = await import('./wallet/operation-ledger');
  return archiveUnsentRental(wallet, purpose, quote.orderId, async () => {
    const current = await getPendingEnergyRentalQuote(purpose, wallet);
    if (current && current.orderId !== quote.orderId) throw new Error('Stored rental requires reconciliation');
    if (current) await AsyncStorage.removeItem(pendingRentalKey(purpose, wallet));
  });
}

export async function detachDeliveredSwapRental(wallet: string, orderId: string) {
  const key = pendingRentalKey('swap', wallet);
  if (rentalInflight.has(key)) throw new Error('The original rental is still processing.');
  const pending = await getPendingEnergyRentalQuote('swap', wallet);
  if (pending && pending.orderId !== orderId) throw new Error('Stored rental requires reconciliation');
  if (pending) await AsyncStorage.removeItem(key);
  // The payment hash remains in the journal under the original rental order ID.
}

export async function completeEnergyRental(purpose: EnergyResalePurpose, wallet: string, txId: string) {
  const { finishOperationLedger, readOperationLedger } = await import('./wallet/operation-ledger');
  const clear = () => AsyncStorage.removeItem(pendingRentalKey(purpose, wallet));
  if (purpose === 'send_transfer' && !await readOperationLedger(wallet, purpose) &&
      (await getRecordedTransfer(`send:${wallet}`))?.txId === txId) {
    await clear();
    return true;
  }
  return finishOperationLedger(wallet, purpose, txId, clear);
}

export async function reconcileConfirmedSendRental(wallet: string, txId: string,
  receipt: Parameters<typeof import('./wallet/operation-ledger').reconcileConfirmedSendLedger>[2],
  outcome: 'confirmed' | 'failed' = 'confirmed') {
  const { reconcileConfirmedSendLedger } = await import('./wallet/operation-ledger');
  return reconcileConfirmedSendLedger(wallet, txId, receipt, async orderId => {
    if (!orderId) return;
    const pending = await getPendingEnergyRentalQuote('send_transfer', wallet);
    if (pending?.orderId === orderId) await AsyncStorage.removeItem(pendingRentalKey('send_transfer', wallet));
    // Keep the matching rental payment proof and never clear an unrelated lease.
  }, outcome);
}

export async function reconcileFinalContractHistory(wallet: string, purpose: EnergyResalePurpose, txId: string,
  receipt: Parameters<typeof import('./wallet/operation-ledger').reconcileFinalOperationLedger>[3],
  outcome: 'confirmed' | 'failed') {
  const { reconcileFinalOperationLedger } = await import('./wallet/operation-ledger');
  return reconcileFinalOperationLedger(wallet, purpose, txId, receipt, async orderId => {
    if ((await getPendingEnergyRentalQuote(purpose, wallet))?.orderId === orderId && orderId) {
      await AsyncStorage.removeItem(pendingRentalKey(purpose, wallet));
    }
  }, outcome);
}

type RentalInput = {
  maxPaymentNetworkFeeSun?: number;
  beforePaymentSign?: () => void;
  purpose: EnergyResalePurpose;
  wallet: string;
  walletId?: string;
  quote: EnergyResaleQuote;
  metadata?: Record<string, unknown>;
  onProgress?: (progress: EnergyResaleProgress) => void;
};

export function rentEnergyForPurpose(input: RentalInput) {
  const key = pendingRentalKey(input.purpose, input.wallet);
  const existing = rentalInflight.get(key);
  if (existing) return existing;
  const promise = rentEnergyOnce(input);
  rentalInflight.set(key, promise);
  void promise.finally(() => rentalInflight.delete(key)).catch(() => {});
  return promise;
}

async function rentEnergyOnce(input: RentalInput) {
  const saved = await getPendingEnergyRentalQuote(input.purpose, input.wallet);
  if (saved && saved.orderId !== input.quote.orderId) {
    throw new RentalDeliveryPendingError(saved.orderId!);
  }
  let quote = saved || input.quote;
  if (quote.mode !== 'tronix' || !quote.orderId || quote.wallet !== input.wallet || quote.purpose !== input.purpose) {
    throw new Error('A valid TronixRent order is required before payment');
  }
  const orderId = quote.orderId;
  if (quote.purpose === 'ambassador_registration') {
    const slug = quote.slug ?? input.quote.slug ?? input.metadata?.slug;
    if (typeof slug !== 'string' || !/^[a-z0-9_-]{3,24}$/.test(slug) ||
        (input.quote.slug !== undefined && input.quote.slug !== slug) ||
        (input.metadata?.slug !== undefined && input.metadata.slug !== slug)) {
      throw new Error('The original ambassador slug is required to confirm this rental.');
    }
    if (quote.slug !== slug) quote = { ...quote, slug };
  }
  if (quote.expiresAt && Date.parse(quote.expiresAt) <= Date.now()) {
    const payment = await getRecordedTransfer(`rental:${input.wallet}:${quote.orderId}`);
    if (!payment) {
      if (saved) await AsyncStorage.removeItem(pendingRentalKey(input.purpose, input.wallet));
      throw new Error('Transaction fee expired. Refresh before approval.');
    }
  }
  if (saved !== quote) await AsyncStorage.setItem(pendingRentalKey(input.purpose, input.wallet), JSON.stringify(quote));
  const paymentKey = `rental:${input.wallet}:${quote.orderId}`;
  const payment = await runRecordedTransfer({
    key: paymentKey,
    identity: JSON.stringify([input.wallet, quote.orderId, quote.paymentAddress, quote.amountTrx]),
    send: beforeBroadcast => sendAssetTransfer({
      tokenId: TRX_TOKEN_ID,
      toAddress: quote.paymentAddress,
      amount: quote.amountTrx,
      expectedWalletAddress: input.wallet,
      expectedWalletId: input.walletId,
      approvedSigningPurpose: input.purpose,
      beforeApprovedSign: () => {
        if (quote.expiresAt && Date.parse(quote.expiresAt) <= Date.now()) {
          throw new Error('Transaction fee expired. Refresh before approval.');
        }
        input.beforePaymentSign?.();
      },
      maxNetworkFeeSun: input.maxPaymentNetworkFeeSun,
      beforeBroadcast,
    }),
    confirm: async txId => ({ txId, explorerUrl: `https://tronscan.org/#/transaction/${txId}`, receipt: null }),
  }).catch(async error => {
    const recorded = await readRecordedRental(quote);
    if (!recorded) throw error;
    return { txId: recorded.txId, explorerUrl: `https://tronscan.org/#/transaction/${recorded.txId}`, receipt: null };
  });

  input.onProgress?.({
    step: 'payment-submitted',
    message: translateNow(
      'Waiting for Energy distribution...'
    ),
  });

  // The broker verifies the payment (and can find it independently as well).
  // A slow local receipt is not a reason to restart or fund another rental.
  let proofInFlight: Promise<void> | undefined;
  for (let attempt = 0; attempt < 67; attempt += 1) {
    try {
      await verifyDeliveredRental(quote, { allowActiveAdvance: true });
      input.onProgress?.({ step: 'energy-ready', message: translateNow('Energy is live. Continuing transaction...') });
      return { payment, confirmation: { status: 'completed' } };
    } catch (error) {
      if (!(error instanceof RentalDeliveryPendingError)) throw error;
      if (attempt === 66) throw error;
      if (!proofInFlight && error.proofCanBeRetried && (attempt < 4 || attempt % 6 === 0)) {
        // Poll delivery independently of a slow first-block lookup. This is the
        // same already-signed payment proof, never another broadcast.
        proofInFlight = registerRecordedRentalPayment(quote, input.metadata)
          .catch(() => {})
          .finally(() => { proofInFlight = undefined; });
      }
      await wait(attempt < 5 ? 2000 : 5000);
    }
  }
  throw new RentalDeliveryPendingError(orderId);
}
