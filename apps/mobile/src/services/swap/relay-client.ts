import { FOURTEEN_API_BASE_URL } from '../../config/tron';
import storage from '../../privacy/async-storage';
import * as secure from '../../privacy/secure-store';
import type { RelayEnvelope } from './relay-drafts';
import type { OperationFeeApproval } from '../wallet/operation-fee';

const origin = `${FOURTEEN_API_BASE_URL}/swap-relay`;
const key = (wallet: string) => `swap-relay:v1:${wallet}`;
const secretKey = (id: string) => `swap-relay.access.${id}`;
// Wallet deletion matches colon-delimited address segments in AsyncStorage.
const cancelledReceiptKey = (wallet: string, id: string) => `swap-relay:cancelled-receipt:v1:${wallet}:${id}`;
const hash = /^[a-f0-9]{64}$/;
const states = ['pending', 'confirmed', 'failed', 'expired', 'cancelled'] as const;
export type RelayState = typeof states[number];
export type LocalRelay = { id: string; txId: string; expiresAt: number; orderId?: string; paymentTxId?: string;
  recovery?: { approval: OperationFeeApproval; identity: string } };
export type CancelledPaidRelay = { id: string; wallet: string; txId: string; orderId: string; paymentTxId: string;
  paymentAddress?: string; amountSun?: string };
const paymentOutcomes = ['not-attempted', 'unknown', 'absent', 'failed', 'paid'] as const;
const approvalOutcomes = ['not-attempted', 'unknown', 'absent', 'failed', 'confirmed'] as const;
export type RelayStatus = { state: RelayState; stage?: string; included?: true; stopRequested?: true;
  paymentAttempted?: boolean; paymentTxId?: string; paymentOutcome?: typeof paymentOutcomes[number];
  approvalOutcome?: typeof approvalOutcomes[number] };
const locks = new Set<string>();
const clearLocks = new Map<string, Promise<void>>();

async function relayFetch(path: string, options: RequestInit = {}, timeoutMs = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetch(`${origin}${path}`, { ...options, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}

export async function relayAvailable() {
  if (process.env.EXPO_PUBLIC_WALLET_SWAP_RELAY !== 'true') return false;
  const response = await relayFetch('/ready').catch(() => null);
  return response?.ok === true && (await response.json().catch(() => null))?.version === 1;
}
export async function getActiveRelaySwap(wallet: string): Promise<LocalRelay | null> {
  const raw = await storage.getItem(key(wallet));
  if (!raw) return null;
  const job = JSON.parse(raw) as LocalRelay;
  if (!/^[a-f0-9-]{36}$/.test(job.id) || !hash.test(job.txId) || !Number.isSafeInteger(job.expiresAt) ||
      (job.paymentTxId !== undefined && !hash.test(job.paymentTxId)))
    throw new Error('Previous operation requires reconciliation.');
  return job;
}
export async function getRelaySwapForHistory(wallet: string, id: string): Promise<LocalRelay | null> {
  const job = await getActiveRelaySwap(wallet);
  return job?.id === id ? job : null;
}
function parseResponse(value: unknown, job: LocalRelay): RelayStatus | null {
  const data = value as { id?: unknown; txId?: unknown; state?: unknown; stage?: unknown; paymentAttempted?: unknown;
    paymentTxId?: unknown; orderId?: unknown; included?: unknown; stopRequested?: unknown;
    paymentOutcome?: RelayStatus['paymentOutcome']; approvalOutcome?: RelayStatus['approvalOutcome'] } | null;
  return data?.id === job.id && data.txId === job.txId && states.includes(data.state as RelayState)
    ? { state: data.state as RelayState, paymentAttempted: data.paymentAttempted === true,
      ...(data.stopRequested === true ? { stopRequested: true as const } : {}),
      ...(data.paymentOutcome && paymentOutcomes.includes(data.paymentOutcome) ? { paymentOutcome: data.paymentOutcome } : {}),
      ...(data.approvalOutcome && approvalOutcomes.includes(data.approvalOutcome) ? { approvalOutcome: data.approvalOutcome } : {}),
      ...(data.state === 'pending' && data.stage === 'swap' && data.included === true ? { included: true as const } : {}),
      ...(data.orderId === job.orderId && typeof data.paymentTxId === 'string' &&
        hash.test(data.paymentTxId) && (!job.paymentTxId || job.paymentTxId === data.paymentTxId)
        ? { paymentTxId: data.paymentTxId } : {}),
      ...(typeof data.stage === 'string' && ['payment', 'approval', 'swap'].includes(data.stage) ? { stage: data.stage } : {}) } : null;
}
export async function handoffSwap(envelope: RelayEnvelope, secret: string, proof: string,
  recovery?: LocalRelay['recovery']): Promise<LocalRelay & RelayStatus> {
  const { wallet, id, expiresAt, order } = envelope;
  if (locks.has(wallet) || clearLocks.has(wallet)) throw new Error('Another operation is still processing.');
  locks.add(wallet);
  try {
    if (await getActiveRelaySwap(wallet)) throw new Error('Another operation is in progress.');
    const job: LocalRelay = { id, txId: envelope.steps.swap.txID, expiresAt, orderId: order?.id,
      paymentTxId: envelope.steps.payment?.txID, recovery };
    await secure.setItemAsync(secretKey(id), secret);
    try { await storage.setItem(key(wallet), JSON.stringify(job)); }
    catch (error) {
      await secure.deleteItemAsync(secretKey(id)).catch(() => {});
      throw error;
    }
    let response: Response | null = null;
    try {
      response = await relayFetch('/jobs', { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
        body: JSON.stringify({ envelope, proof }) }, 7000);
    } catch { /* Ambiguous: only consult the same job; never use local broadcast. */ }
    const result = response?.ok ? parseResponse(await response.json().catch(() => null), job) : null;
    if (result) {
      return { ...job, ...result };
    }
    if (response && [400, 401, 403].includes(response.status)) {
      await clearRelaySwap(wallet, job);
      throw new Error('Unable to build swap review.');
    }
    return { ...job, state: 'pending' };
  } finally { locks.delete(wallet); }
}
export async function getRelaySwapStatus(wallet: string, job: LocalRelay, cancel = false): Promise<RelayStatus | null> {
  if (locks.has(wallet) || clearLocks.has(wallet)) return null;
  const secret = await secure.getItemAsync(secretKey(job.id));
  if (!secret) return null;
  const response = await relayFetch(`/jobs/${job.id}`, {
    method: cancel ? 'DELETE' : 'GET', headers: { Authorization: `Bearer ${secret}` },
  }).catch(() => null);
  // Neither an expired local clock nor a missing API row proves that a
  // previously handed-off transaction was not dispatched or included.
  if (!response?.ok) return null;
  return parseResponse(await response.json().catch(() => null), job);
}
export function clearRelaySwap(wallet: string, job: LocalRelay) {
  if (clearLocks.has(wallet)) return clearLocks.get(wallet)!;
  const finish = (async () => {
    if ((await getActiveRelaySwap(wallet))?.id !== job.id) return;
    // Remove only this job's pointer. A partial failure before this point
    // leaves its secret intact so the same outcome can be fetched again.
    await storage.removeItem(key(wallet));
    await secure.deleteItemAsync(secretKey(job.id)).catch(() => {});
  })();
  clearLocks.set(wallet, finish);
  void finish.finally(() => clearLocks.delete(wallet)).catch(() => {});
  return finish;
}

export function retainPaidRelay(job: LocalRelay, status: RelayStatus) {
  if (!job.orderId || status.state === 'confirmed') return false;
  if (status.paymentOutcome === 'paid' || status.paymentOutcome === 'unknown') return true;
  if (status.state !== 'pending' && status.paymentOutcome) return false;
  // Older responses do not distinguish a definitive failure from an attempt.
  return status.paymentAttempted === true;
}

export function relayStatusUnresolved(job: LocalRelay, status: RelayStatus) {
  if (status.state === 'pending') return true;
  if (status.state === 'confirmed') return false;
  return status.approvalOutcome === 'unknown' ||
    (status.paymentOutcome !== 'paid' && retainPaidRelay(job, status));
}

export async function getCancelledPaidRelay(wallet: string, id: string): Promise<CancelledPaidRelay | null> {
  const raw = await storage.getItem(cancelledReceiptKey(wallet, id));
  if (!raw) return null;
  const receipt = JSON.parse(raw) as CancelledPaidRelay;
  if (receipt?.id !== id || receipt.wallet !== wallet || typeof receipt.orderId !== 'string' || !receipt.orderId ||
      !hash.test(receipt.txId) || !hash.test(receipt.paymentTxId)) return null;
  const { txId, orderId, paymentTxId, paymentAddress, amountSun } = receipt;
  return { id, wallet, txId, orderId, paymentTxId,
    ...(typeof paymentAddress === 'string' && { paymentAddress }), ...(typeof amountSun === 'string' && { amountSun }) };
}

export async function finalizeCancelledRelay(wallet: string, job: LocalRelay, status: RelayStatus) {
  if (status.state !== 'cancelled' || relayStatusUnresolved(job, status)) return false;
  if (status.paymentOutcome === 'paid') {
    const { paymentTxId } = status;
    if (!job.orderId || !paymentTxId || !hash.test(paymentTxId) ||
        (job.paymentTxId && job.paymentTxId !== paymentTxId)) return false;
    const quote = job.recovery?.approval.quote;
    const receipt: CancelledPaidRelay = { id: job.id, wallet, txId: job.txId, orderId: job.orderId, paymentTxId,
      ...(quote?.orderId === job.orderId && quote.wallet === wallet && {
        paymentAddress: quote.paymentAddress, amountSun: quote.amountSun,
      }) };
    // This is accounting evidence only: do not place it in the rental slot or
    // persist the approval plan, swap identity, or anything that can resume it.
    await storage.setItem(cancelledReceiptKey(wallet, job.id), JSON.stringify(receipt));
  }
  await clearRelaySwap(wallet, job);
  return true;
}
