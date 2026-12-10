import { FOURTEEN_API_BASE_URL } from '../../config/tron';
import storage from '../../privacy/async-storage';
import * as secure from '../../privacy/secure-store';
import type { RelayEnvelope } from './relay-drafts';
import type { OperationFeeApproval } from '../wallet/operation-fee';

const origin = `${FOURTEEN_API_BASE_URL}/swap-relay`;
const key = (wallet: string) => `swap-relay:v1:${wallet}`;
const secretKey = (id: string) => `swap-relay.access.${id}`;
const states = ['pending', 'confirmed', 'failed', 'expired', 'cancelled'] as const;
export type RelayState = typeof states[number];
export type LocalRelay = { id: string; txId: string; expiresAt: number; orderId?: string;
  recovery?: { approval: OperationFeeApproval; identity: string } };
type Status = { state: RelayState; stage?: string; included?: true; paymentAttempted?: boolean; paymentTxId?: string };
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
  if (!/^[a-f0-9-]{36}$/.test(job.id) || !/^[a-f0-9]{64}$/.test(job.txId) || !Number.isSafeInteger(job.expiresAt))
    throw new Error('Previous operation requires reconciliation.');
  return job;
}
function parseResponse(value: unknown, job: LocalRelay): Status | null {
  const data = value as { id?: unknown; txId?: unknown; state?: unknown; stage?: unknown; paymentAttempted?: unknown;
    paymentTxId?: unknown; orderId?: unknown; included?: unknown } | null;
  return data?.id === job.id && data.txId === job.txId && states.includes(data.state as RelayState)
    ? { state: data.state as RelayState, paymentAttempted: data.paymentAttempted === true,
      ...(data.state === 'pending' && data.stage === 'swap' && data.included === true ? { included: true as const } : {}),
      ...(data.orderId === job.orderId && typeof data.paymentTxId === 'string' &&
        /^[a-f0-9]{64}$/.test(data.paymentTxId) ? { paymentTxId: data.paymentTxId } : {}),
      ...(typeof data.stage === 'string' && ['payment', 'approval', 'swap'].includes(data.stage) ? { stage: data.stage } : {}) } : null;
}
export async function handoffSwap(envelope: RelayEnvelope, secret: string, proof: string,
  recovery?: LocalRelay['recovery']): Promise<LocalRelay & Status> {
  const { wallet, id, expiresAt, order } = envelope;
  if (locks.has(wallet) || clearLocks.has(wallet)) throw new Error('Another operation is still processing.');
  locks.add(wallet);
  try {
    if (await getActiveRelaySwap(wallet)) throw new Error('Another operation is in progress.');
    const job: LocalRelay = { id, txId: envelope.steps.swap.txID, expiresAt, orderId: order?.id, recovery };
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
export async function getRelaySwapStatus(wallet: string, job: LocalRelay, cancel = false): Promise<Status | null> {
  if (locks.has(wallet) || clearLocks.has(wallet)) return null;
  const secret = await secure.getItemAsync(secretKey(job.id));
  if (!secret) return null;
  const response = await relayFetch(`/jobs/${job.id}`, {
    method: cancel ? 'DELETE' : 'GET', headers: { Authorization: `Bearer ${secret}` },
  }).catch(() => null);
  if (response?.status === 404 && Date.now() > job.expiresAt + 15_000)
    return { state: 'expired' }; // API cannot accept expired jobs; never infer from a network error.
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

export function retainPaidRelay(job: LocalRelay, status: Status) {
  return Boolean(job.orderId && status.paymentAttempted && status.state !== 'confirmed');
}
