import { FOURTEEN_API_BASE_URL } from '../../config/tron';
import storage from '../../privacy/async-storage';
import * as secure from '../../privacy/secure-store';
import type { RelayEnvelope } from './relay-drafts';
import type { OperationFeeApproval } from '../wallet/operation-fee';
import type { TronWeb } from 'tronweb';
import type { TokenSendPlan } from '../wallet/send-planner';
import { CONTRACT_RELAY_KINDS, captureContractRelayPlan, type ContractRelayKind, type ContractRelayPlan } from '../wallet/contract-relay-planner';

export { CONTRACT_RELAY_KINDS };
type RelayKind = 'swap' | 'send_transfer' | ContractRelayKind;
const isContractKind = (kind: RelayKind): kind is ContractRelayKind => kind !== 'swap' && kind !== 'send_transfer';
const origin = (kind: RelayKind) => `${FOURTEEN_API_BASE_URL}/${kind === 'swap' ? 'swap-relay' : 'operation-relay'}`;
const key = (wallet: string, kind: RelayKind) => isContractKind(kind) ? `operation-relay:contract:v2:${wallet}:${kind}` :
  `${kind === 'swap' ? 'swap-relay:v1' : 'operation-relay:send:v2'}:${wallet}`;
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
const contractWalletLocks = new Set<string>();
const allRelayKinds = ['swap', 'send_transfer', ...CONTRACT_RELAY_KINDS] as const;

async function relayFetch(path: string, options: RequestInit = {}, timeoutMs = 3500, kind: RelayKind = 'swap') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetch(`${origin(kind)}${path}`, { ...options, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}

export async function relayAvailable() {
  if (process.env.EXPO_PUBLIC_WALLET_SWAP_RELAY !== 'true') return false;
  const response = await relayFetch('/ready').catch(() => null);
  return response?.ok === true && (await response.json().catch(() => null))?.version === 1;
}
export const operationRelayEnabled = () => typeof process !== 'undefined' &&
  process.env.EXPO_PUBLIC_WALLET_OPERATION_RELAY === 'true';

export async function getActiveRelaySwap(wallet: string): Promise<LocalRelay | null> {
  return getActive(wallet, 'swap');
}
export async function getActiveTokenSend(wallet: string): Promise<LocalRelay | null> {
  return getActive(wallet, 'send_transfer');
}
export async function getActiveContractJob(wallet: string, kind: ContractRelayKind): Promise<LocalRelay | null> {
  if (!CONTRACT_RELAY_KINDS.includes(kind)) throw new Error('Invalid contract operation.');
  return getActive(wallet, kind);
}
async function getActive(wallet: string, kind: RelayKind): Promise<LocalRelay | null> {
  const raw = await storage.getItem(key(wallet, kind));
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
function parseResponse(value: unknown, job: LocalRelay, kind: RelayKind): RelayStatus | null {
  const data = value as { id?: unknown; txId?: unknown; state?: unknown; stage?: unknown; paymentAttempted?: unknown;
    kind?: unknown;
    paymentTxId?: unknown; orderId?: unknown; included?: unknown; stopRequested?: unknown;
    paymentOutcome?: RelayStatus['paymentOutcome']; approvalOutcome?: RelayStatus['approvalOutcome'] } | null;
  return data?.id === job.id && data.txId === job.txId && (kind === 'swap' || data.kind === kind) &&
    states.includes(data.state as RelayState)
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
  return submit('swap', envelope, secret, proof, recovery);
}
export async function submitTokenSend(envelope: RelayEnvelope, secret: string, proof: string): Promise<LocalRelay & RelayStatus> {
  if (envelope.kind !== 'send_transfer') throw new Error('Invalid token transfer.');
  return submit('send_transfer', envelope, secret, proof);
}
export async function handoffTokenSend(input: {
  tron: TronWeb; owner: string; privateKey: string; plan: TokenSendPlan; token: string; recipient: string; amountRaw: string;
}) {
  const { tron, owner, privateKey, token, recipient, amountRaw } = input;
  const plan = structuredClonePlan(input.plan);
  if (plan.kind !== 'send_transfer' || plan.wallet !== owner || plan.token !== token || plan.recipient !== recipient ||
      plan.amountRaw !== amountRaw || !/^[a-f0-9-]{36}$/.test(plan.id) ||
      ![plan.bandwidthPriceSun, plan.feeLimitSun, plan.bandwidth, plan.feeBudgetSun].every(n => Number.isSafeInteger(n) && n > 0) ||
      ![plan.burnBudgetSun, plan.paymentBurnSun].every(n => Number.isSafeInteger(n) && n >= 0 && n <= plan.feeBudgetSun))
    throw new Error('Unable to verify the transfer.');
  if (await getActiveTokenSend(owner)) throw new Error('Another operation is in progress.');
  const { prepareRelayEnvelope } = await import('./relay-drafts');
  const { withApprovedSigning } = await import('../wallet/approved-operation');
  const { digestStringAsync, CryptoDigestAlgorithm, getRandomBytes } = await import('expo-crypto');
  const quote = plan.quote;
  const mixed = quote && quote.energyQuantity > 0 && (quote.bandwidthQuantity ?? 0) === 0;
  if (quote && (quote.wallet !== owner || quote.purpose !== 'send_transfer' || quote.mode !== 'tronix' ||
      !quote.orderId || !/^ord_[a-f0-9-]{36}$/i.test(quote.orderId) ||
      !/^[1-9]\d{0,15}$/.test(quote.amountSun) ||
      (mixed ? plan.burnBudgetSun > plan.bandwidth * plan.bandwidthPriceSun : plan.burnBudgetSun !== 0)))
    throw new Error('Unable to verify the transfer.');
  let revision: number | undefined;
  const signingGate: typeof withApprovedSigning = action => withApprovedSigning(current => {
    revision ??= current;
    if (revision !== current) throw new Error('Transaction fee expired. Refresh before approval.');
    return action(current);
  });
  const envelope = await prepareRelayEnvelope({
    id: plan.id, owner, tron, expiresAt: plan.expiresAt, extendExecutionExpiry: true,
    order: quote ? { id: quote.orderId!, paymentAddress: quote.paymentAddress, amountSun: Number(quote.amountSun),
      expiresAt: Date.parse(quote.expiresAt ?? ''), energy: quote.energyQuantity, bandwidth: quote.bandwidthQuantity ?? 0 } : null,
    feeBudgetSun: plan.feeBudgetSun, bandwidthPriceSun: plan.bandwidthPriceSun,
    transfer: { token, recipient, amountRaw },
    swap: { contractAddress: token, functionSelector: 'transfer(address,uint256)',
      parameters: [{ type: 'address', value: recipient }, { type: 'uint256', value: amountRaw }],
      callValue: 0, feeLimitSun: plan.feeLimitSun, maxBandwidth: plan.bandwidth },
    verifyFunding: async maximum => {
      if (await tron.trx.getBalance(owner) < maximum) throw new Error('Insufficient TRX balance.');
    },
    withApprovedSigning: signingGate, sign: tx => tron.trx.sign(tx, privateKey),
  });
  envelope.burnBudgetSun = plan.burnBudgetSun;
  envelope.paymentBurnSun = plan.paymentBurnSun;
  const secret = Array.from(getRandomBytes(32), byte => byte.toString(16).padStart(2, '0')).join('');
  const digest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, secret);
  const order = envelope.order;
  const message = ['4TEEN Operation Relay v2', 'send_transfer', token, recipient, amountRaw,
    envelope.id, digest, String(envelope.expiresAt), String(envelope.feeBudgetSun),
    String(envelope.burnBudgetSun), String(envelope.paymentBurnSun),
    ...(order ? [order.id, order.paymentAddress, order.amountSun, order.expiresAt, order.energy, order.bandwidth] : ['-']),
    envelope.steps.payment?.txID ?? '-', '-', envelope.steps.swap.txID].join('\n');
  const proof = await signingGate(() => tron.trx.signMessageV2(message, privateKey));
  return submitTokenSend(envelope, secret, proof);
}
function structuredClonePlan(plan: TokenSendPlan): TokenSendPlan {
  return { ...plan, quote: plan.quote ? { ...plan.quote } : null };
}
export async function handoffContractOperation(input: {
  tron: TronWeb; owner: string; privateKey: string; plan: ContractRelayPlan;
}): Promise<LocalRelay & RelayStatus> {
  const { tron, owner, privateKey } = input;
  // Take the wallet fence before looking for any unresolved server job or
  // waiting for the signing gate. Keep it until the durable submit completes.
  if (contractWalletLocks.has(owner) || allRelayKinds.some(kind => locks.has(key(owner, kind))))
    throw new Error('Another operation is still processing.');
  const plan = captureContractRelayPlan(input.plan, owner);
  contractWalletLocks.add(owner);
  try {
    if ((await Promise.all(allRelayKinds.map(kind => getActive(owner, kind)))).some(Boolean))
      throw new Error('Another operation is in progress.');
    const { prepareContractRelayEnvelope } = await import('./relay-drafts');
    const { withApprovedSigning } = await import('../wallet/approved-operation');
    const { digestStringAsync, CryptoDigestAlgorithm, getRandomBytes } = await import('expo-crypto');
    const [{ FOURTEEN_CONTRACT }, { FOURTEEN_CONTROLLER_ADDRESS }, { LIQUIDITY_BOOTSTRAPPER_ADDRESS }] = await Promise.all([
      import('../tron/api'), import('../ambassador'), import('../liquidity-controller'),
    ]);
    const { quote, kind } = plan;
    const principal = kind === 'direct_buy' ? plan.intent.callValueSun : 0;
    let revision: number | undefined;
    const signingGate: typeof withApprovedSigning = action => withApprovedSigning(current => {
      revision ??= current;
      if (current !== revision) throw new Error('Transaction fee expired. Refresh before approval.');
      return action(current);
    });
    const envelope = await prepareContractRelayEnvelope({
      ...plan, owner, tron, maxBandwidth: plan.bandwidth, extendExecutionExpiry: true,
      order: quote ? { id: quote.orderId!, paymentAddress: quote.paymentAddress, amountSun: Number(quote.amountSun),
        expiresAt: Date.parse(quote.expiresAt!), energy: quote.energyQuantity, bandwidth: quote.bandwidthQuantity ?? 0 } : null,
      verifyFunding: async maximum => {
        const balance = await tron.trx.getBalance(owner);
        if (!Number.isSafeInteger(balance) || BigInt(balance) < BigInt(maximum) + BigInt(principal))
          throw new Error('Insufficient TRX balance.');
      },
      withApprovedSigning: signingGate, sign: tx => tron.trx.sign(tx, privateKey),
    }, { token: FOURTEEN_CONTRACT, controller: FOURTEEN_CONTROLLER_ADDRESS, liquidity: LIQUIDITY_BOOTSTRAPPER_ADDRESS });
    envelope.burnBudgetSun = plan.burnBudgetSun;
    envelope.paymentBurnSun = plan.paymentBurnSun;
    const secret = Array.from(getRandomBytes(32), byte => byte.toString(16).padStart(2, '0')).join('');
    const digest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, secret);
    const { order, steps } = envelope;
    const message = ['4TEEN Operation Relay v2', kind, JSON.stringify(envelope.intent),
      envelope.id, digest, String(envelope.expiresAt), String(envelope.feeBudgetSun),
      String(envelope.burnBudgetSun), String(envelope.paymentBurnSun),
      ...(order ? [order.id, order.paymentAddress, order.amountSun, order.expiresAt, order.energy, order.bandwidth] : ['-']),
      steps.payment?.txID ?? '-', '-', steps.swap.txID].join('\n');
    const proof = await signingGate(() => {
      if (Math.min(envelope.expiresAt, steps.payment?.raw_data.expiration ?? Infinity) - Date.now() < 15_000)
        throw new Error('Transaction fee expired. Refresh before approval.');
      return tron.trx.signMessageV2(message, privateKey);
    });
    return await submit(kind, envelope, secret, proof);
  } finally { contractWalletLocks.delete(owner); }
}

async function submit(kind: RelayKind, envelope: RelayEnvelope, secret: string, proof: string,
  recovery?: LocalRelay['recovery']): Promise<LocalRelay & RelayStatus> {
  const { wallet, id, expiresAt, order } = envelope;
  const operationKey = key(wallet, kind);
  const legacy = !isContractKind(kind);
  if (locks.has(operationKey) || clearLocks.has(operationKey) || legacy && contractWalletLocks.has(wallet))
    throw new Error('Another operation is still processing.');
  locks.add(operationKey);
  try {
    if (await getActive(wallet, kind) || legacy &&
        (await Promise.all(CONTRACT_RELAY_KINDS.map(contractKind => getActive(wallet, contractKind)))).some(Boolean))
      throw new Error('Another operation is in progress.');
    const job: LocalRelay = { id, txId: envelope.steps.swap.txID, expiresAt, orderId: order?.id,
      paymentTxId: envelope.steps.payment?.txID, recovery };
    await secure.setItemAsync(secretKey(id), secret);
    try { await storage.setItem(operationKey, JSON.stringify(job)); }
    catch (error) {
      await secure.deleteItemAsync(secretKey(id)).catch(() => {});
      throw error;
    }
    let response: Response | null = null;
    try {
      response = await relayFetch('/jobs', { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
        body: JSON.stringify({ envelope, proof }) }, 7000, kind);
    } catch { /* Ambiguous: only consult the same job; never use local broadcast. */ }
    const result = response?.ok ? parseResponse(await response.json().catch(() => null), job, kind) : null;
    if (result) {
      return { ...job, ...result };
    }
    if (!legacy && response?.status === 409) {
      // A matching acceptance takes precedence over a conflict (e.g. after an
      // intermediary retried the request). Recheck with the original capability
      // while still holding the wallet fence; never POST another package.
      const recheck = await fetchJobStatus(job.id, secret, false, kind);
      const accepted = recheck?.ok ? parseResponse(await recheck.json().catch(() => null), job, kind) : null;
      if (accepted) return { ...job, ...accepted };
      if (recheck?.status === 404) {
        // Only a rejected POST *and* an authenticated not-found on that exact
        // handle let us discard this unaccepted candidate. Neither alone does.
        await clear(wallet, job, kind);
        throw new Error('Another operation is in progress.');
      }
      return { ...job, state: 'pending' };
    }
    if (response && ([400, 401, 403].includes(response.status) || kind === 'send_transfer' && response.status === 409)) {
      await clear(wallet, job, kind);
      if (response.status === 409) throw new Error('Another operation is in progress.');
      if (isContractKind(kind)) throw new Error('Unable to verify the contract operation.');
      throw new Error(kind === 'swap' ? 'Unable to build swap review.' : 'Unable to verify the transfer.');
    }
    return { ...job, state: 'pending' };
  } finally { locks.delete(operationKey); }
}
export async function getRelaySwapStatus(wallet: string, job: LocalRelay, cancel = false): Promise<RelayStatus | null> {
  return getStatus(wallet, job, cancel, 'swap');
}
export async function getTokenSendStatus(wallet: string, job: LocalRelay, cancel = false): Promise<RelayStatus | null> {
  return getStatus(wallet, job, cancel, 'send_transfer');
}
async function getStatus(wallet: string, job: LocalRelay, cancel: boolean, kind: RelayKind): Promise<RelayStatus | null> {
  if (locks.has(key(wallet, kind)) || clearLocks.has(key(wallet, kind))) return null;
  const secret = await secure.getItemAsync(secretKey(job.id));
  if (!secret) return null;
  const response = await fetchJobStatus(job.id, secret, cancel, kind);
  // Neither an expired local clock nor a missing API row proves that a
  // previously handed-off transaction was not dispatched or included.
  if (!response?.ok) return null;
  return parseResponse(await response.json().catch(() => null), job, kind);
}
function fetchJobStatus(id: string, secret: string, cancel: boolean, kind: RelayKind) {
  return relayFetch(`/jobs/${id}`, {
    method: cancel ? 'DELETE' : 'GET', headers: { Authorization: `Bearer ${secret}` },
  }, 3500, kind).catch(() => null);
}
export function clearRelaySwap(wallet: string, job: LocalRelay) {
  return clear(wallet, job, 'swap');
}
export function clearTokenSend(wallet: string, job: LocalRelay) {
  return clear(wallet, job, 'send_transfer');
}
async function readContractStatus(wallet: string, job: LocalRelay, kind: ContractRelayKind, cancel: boolean) {
  const current = await getActiveContractJob(wallet, kind);
  if (!current || current.id !== job.id || current.txId !== job.txId) return null;
  return getStatus(wallet, current, cancel, kind);
}
export function getContractJobStatus(wallet: string, job: LocalRelay, kind: ContractRelayKind): Promise<RelayStatus | null> {
  return readContractStatus(wallet, job, kind, false);
}
export function stopContractJob(wallet: string, job: LocalRelay, kind: ContractRelayKind): Promise<RelayStatus | null> {
  return readContractStatus(wallet, job, kind, true);
}
export async function clearContractJob(wallet: string, job: LocalRelay, kind: ContractRelayKind): Promise<boolean> {
  const current = await getActiveContractJob(wallet, kind);
  if (!current || current.id !== job.id || current.txId !== job.txId) return false;
  const status = await getStatus(wallet, current, false, kind);
  if (!status || relayStatusUnresolved(current, status)) return false;
  if (status.state !== 'confirmed' && current.orderId) {
    if (!status.paymentOutcome) return false;
    if (status.paymentOutcome === 'paid') {
      if (!current.paymentTxId || current.paymentTxId !== status.paymentTxId) return false;
      // Keep accounting evidence without a spendable package or a resumable rental.
      const receipt: CancelledPaidRelay = { id: current.id, wallet, txId: current.txId,
        orderId: current.orderId, paymentTxId: current.paymentTxId };
      await storage.setItem(cancelledReceiptKey(wallet, current.id), JSON.stringify(receipt));
    }
  }
  await clear(wallet, current, kind);
  return true;
}
function clear(wallet: string, job: LocalRelay, kind: RelayKind) {
  const operationKey = key(wallet, kind);
  if (clearLocks.has(operationKey)) return clearLocks.get(operationKey)!;
  const finish = (async () => {
    if ((await getActive(wallet, kind))?.id !== job.id) return;
    // Remove only this job's pointer. A partial failure before this point
    // leaves its secret intact so the same outcome can be fetched again.
    await storage.removeItem(operationKey);
    await secure.deleteItemAsync(secretKey(job.id)).catch(() => {});
  })();
  clearLocks.set(operationKey, finish);
  void finish.finally(() => clearLocks.delete(operationKey)).catch(() => {});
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
