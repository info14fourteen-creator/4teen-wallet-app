import { FOURTEEN_API_BASE_URL } from '../../config/tron';
import storage from '../../privacy/async-storage';
import * as secure from '../../privacy/secure-store';
import type { RelayEnvelope } from './relay-drafts';
import { isValidRentalFallback, type OperationFeeApproval } from '../wallet/operation-fee';
import type { TronWeb } from 'tronweb';
import type { TokenSendPlan } from '../wallet/send-planner';
import { CONTRACT_RELAY_KINDS, captureContractRelayPlan, type ContractRelayKind, type ContractRelayPlan } from '../wallet/contract-relay-planner';

export { CONTRACT_RELAY_KINDS };
type RelayKind = 'swap' | 'send_transfer' | ContractRelayKind;
const isContractKind = (kind: RelayKind): kind is ContractRelayKind => kind !== 'swap' && kind !== 'send_transfer';
const origin = (kind: RelayKind, version?: 2) =>
  `${FOURTEEN_API_BASE_URL}/${kind === 'swap' && version !== 2 ? 'swap-relay' : 'operation-relay'}`;
const key = (wallet: string, kind: RelayKind) => isContractKind(kind) ? `operation-relay:contract:v2:${wallet}:${kind}` :
  `${kind === 'swap' ? 'swap-relay:v1' : 'operation-relay:send:v2'}:${wallet}`;
const secretKey = (id: string) => `swap-relay.access.${id}`;
// Wallet deletion matches colon-delimited address segments in AsyncStorage.
const cancelledReceiptKey = (wallet: string, id: string) => `swap-relay:cancelled-receipt:v1:${wallet}:${id}`;
const hash = /^[a-f0-9]{64}$/;
const states = ['pending', 'confirmed', 'failed', 'expired', 'cancelled'] as const;
export type RelayState = typeof states[number];
export type LocalRelay = { id: string; txId: string; expiresAt: number; orderId?: string; paymentTxId?: string;
  relayVersion?: 2; // Swap jobs share the same admission slot across v1 and v2.
  recovery?: { approval: OperationFeeApproval; identity: string } };
export type CancelledPaidRelay = { id: string; wallet: string; txId: string; orderId: string; paymentTxId: string;
  paymentAddress?: string; amountSun?: string };
const paymentOutcomes = ['not-attempted', 'unknown', 'absent', 'failed', 'paid'] as const;
const approvalOutcomes = ['not-attempted', 'unknown', 'absent', 'failed', 'confirmed'] as const;
export type RelayStatus = { state: RelayState; stage?: string; included?: true; stopRequested?: true;
  paymentAttempted?: boolean; paymentTxId?: string; paymentOutcome?: typeof paymentOutcomes[number];
  approvalOutcome?: typeof approvalOutcomes[number] };
const locks = new Set<string>();
const clearLocks = new Map<string, { job: LocalRelay; done: Promise<boolean> }>();
const submittingIds = new Set<string>();

async function withRelayAdmission<T>(wallet: string, kind: RelayKind, id: string, run: () => Promise<T>): Promise<T> {
  const operationKey = key(wallet, kind);
  // Different kinds can reach server admission independently. The local job
  // slot is per kind, but the persisted capability and server ID are global.
  if (locks.has(operationKey) || clearLocks.has(operationKey) || submittingIds.has(id))
    throw new Error('Another operation is still processing.');
  locks.add(operationKey);
  submittingIds.add(id);
  try {
    if (await getActive(wallet, kind) || await secure.getItemAsync(secretKey(id)) !== null)
      throw new Error('Another operation is in progress.');
    return await run();
  } finally {
    submittingIds.delete(id);
    locks.delete(operationKey);
  }
}

async function relayFetch(path: string, options: RequestInit = {}, timeoutMs = 3500, kind: RelayKind = 'swap', version?: 2) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetch(`${origin(kind, version)}${path}`, { ...options, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}

export async function relayAvailable() {
  if (process.env.EXPO_PUBLIC_WALLET_SWAP_RELAY !== 'true') return false;
  const response = await relayFetch('/ready').catch(() => null);
  return response?.ok === true && (await response.json().catch(() => null))?.version === 1;
}
export async function rentalFallbackRelayAvailable() {
  const response = await relayFetch('/ready', {}, 3500, 'swap', 2).catch(() => null);
  const ready = response?.ok ? await response.json().catch(() => null) : null;
  return ready?.version === 2 && ready.rentalFallback === true;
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
      (job.relayVersion !== undefined && (job.relayVersion !== 2 || kind !== 'swap')) ||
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
  return data?.id === job.id && data.txId === job.txId && (data.kind === kind ||
    (kind === 'swap' && job.relayVersion !== 2 && data.kind === undefined)) &&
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
  const { kind, rentalFallbackSun } = envelope;
  const valid = kind === 'swap'
    ? envelope.order && envelope.steps.payment && typeof rentalFallbackSun === 'number' &&
      Number.isSafeInteger(rentalFallbackSun) && rentalFallbackSun > 0
    : kind === undefined && rentalFallbackSun === undefined;
  if (!valid) throw new Error('Unable to build swap review.');
  return submit('swap', envelope, secret, proof, recovery);
}
export async function submitTokenSend(envelope: RelayEnvelope, secret: string, proof: string): Promise<LocalRelay & RelayStatus> {
  if (envelope.kind !== 'send_transfer') throw new Error('Invalid token transfer.');
  return submit('send_transfer', envelope, secret, proof);
}
type TokenSendHandoff = {
  tron: TronWeb; owner: string; privateKey: string; plan: TokenSendPlan; token: string; recipient: string; amountRaw: string;
};
export async function handoffTokenSend(input: TokenSendHandoff) {
  const { tron, owner, privateKey, token, recipient, amountRaw } = input;
  const plan = structuredClonePlan(input.plan);
  if (plan.kind !== 'send_transfer' || plan.wallet !== owner || plan.token !== token || plan.recipient !== recipient ||
      plan.amountRaw !== amountRaw || !/^[a-f0-9-]{36}$/.test(plan.id) ||
      ![plan.bandwidthPriceSun, plan.feeLimitSun, plan.bandwidth, plan.feeBudgetSun].every(n => Number.isSafeInteger(n) && n > 0) ||
      ![plan.burnBudgetSun, plan.paymentBurnSun].every(n => Number.isSafeInteger(n) && n >= 0 && n <= plan.feeBudgetSun))
    throw new Error('Unable to verify the transfer.');
  return withRelayAdmission(owner, 'send_transfer', plan.id,
    () => draftAndSubmitTokenSend({ tron, owner, privateKey, plan, token, recipient, amountRaw }));
}

async function draftAndSubmitTokenSend({ tron, owner, privateKey, plan, token, recipient, amountRaw }: TokenSendHandoff) {
  const { prepareRelayEnvelope } = await import('./relay-drafts');
  const { withApprovedSigning } = await import('../wallet/approved-operation');
  const { digestStringAsync, CryptoDigestAlgorithm, getRandomBytes } = await import('expo-crypto');
  const quote = plan.quote;
  const mixed = quote && quote.energyQuantity > 0 && (quote.bandwidthQuantity ?? 0) === 0;
  const rentalSun = Number(quote?.amountSun ?? 0);
  if (!isValidRentalFallback(plan.rentalFallbackSun, rentalSun,
    quote?.bandwidthQuantity ? plan.bandwidth * plan.bandwidthPriceSun : 0,
    plan.feeBudgetSun - rentalSun - plan.paymentBurnSun - plan.burnBudgetSun))
    throw new Error('Unable to verify the transfer.');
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
  if (plan.rentalFallbackSun !== undefined) envelope.rentalFallbackSun = plan.rentalFallbackSun;
  const secret = Array.from(getRandomBytes(32), byte => byte.toString(16).padStart(2, '0')).join('');
  const digest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, secret);
  const order = envelope.order;
  const message = ['4TEEN Operation Relay v2', 'send_transfer', token, recipient, amountRaw,
    envelope.id, digest, String(envelope.expiresAt), String(envelope.feeBudgetSun),
    String(envelope.burnBudgetSun), String(envelope.paymentBurnSun),
    ...(order ? [order.id, order.paymentAddress, order.amountSun, order.expiresAt, order.energy, order.bandwidth] : ['-']),
    envelope.steps.payment?.txID ?? '-', '-', envelope.steps.swap.txID,
    ...(envelope.rentalFallbackSun ? [`rentalFallbackSun:${envelope.rentalFallbackSun}`] : [])].join('\n');
  const proof = await signingGate(() => tron.trx.signMessageV2(message, privateKey));
  return submitReserved('send_transfer', envelope, secret, proof);
}
function structuredClonePlan(plan: TokenSendPlan): TokenSendPlan {
  return { ...plan, quote: plan.quote ? { ...plan.quote } : null };
}
export async function handoffContractOperation(input: {
  tron: TronWeb; owner: string; privateKey: string; plan: ContractRelayPlan;
}): Promise<LocalRelay & RelayStatus> {
  const { tron, owner, privateKey } = input;
  const plan = captureContractRelayPlan(input.plan, owner);
  return withRelayAdmission(owner, plan.kind, plan.id, async () => {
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
    if (plan.rentalFallbackSun !== undefined) envelope.rentalFallbackSun = plan.rentalFallbackSun;
    const secret = Array.from(getRandomBytes(32), byte => byte.toString(16).padStart(2, '0')).join('');
    const digest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, secret);
    const { order, steps } = envelope;
    const message = ['4TEEN Operation Relay v2', kind, JSON.stringify(envelope.intent),
      envelope.id, digest, String(envelope.expiresAt), String(envelope.feeBudgetSun),
      String(envelope.burnBudgetSun), String(envelope.paymentBurnSun),
      ...(order ? [order.id, order.paymentAddress, order.amountSun, order.expiresAt, order.energy, order.bandwidth] : ['-']),
      steps.payment?.txID ?? '-', '-', steps.swap.txID,
      ...(envelope.rentalFallbackSun ? [`rentalFallbackSun:${envelope.rentalFallbackSun}`] : [])].join('\n');
    const proof = await signingGate(() => {
      if (Math.min(envelope.expiresAt, steps.payment?.raw_data.expiration ?? Infinity) - Date.now() < 15_000)
        throw new Error('Transaction fee expired. Refresh before approval.');
      return tron.trx.signMessageV2(message, privateKey);
    });
    return submitReserved(kind, envelope, secret, proof);
  });
}

function submit(kind: RelayKind, envelope: RelayEnvelope, secret: string, proof: string,
  recovery?: LocalRelay['recovery']) {
  const { wallet, id } = envelope;
  return withRelayAdmission(wallet, kind, id, () => {
    if (envelope.wallet !== wallet || envelope.id !== id) throw new Error('Previous operation requires reconciliation.');
    return submitReserved(kind, envelope, secret, proof, recovery);
  });
}

async function submitReserved(kind: RelayKind, envelope: RelayEnvelope, secret: string, proof: string,
  recovery?: LocalRelay['recovery']): Promise<LocalRelay & RelayStatus> {
  const { wallet, id, expiresAt, order } = envelope;
  const operationKey = key(wallet, kind);
  const job: LocalRelay = { id, txId: envelope.steps.swap.txID, expiresAt, orderId: order?.id,
    paymentTxId: envelope.steps.payment?.txID, recovery,
    ...(kind === 'swap' && envelope.kind === 'swap' ? { relayVersion: 2 } : {}) };
  const body = JSON.stringify({ envelope, proof });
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
      body }, 7000, kind, job.relayVersion);
  } catch { /* Ambiguous: only consult the same job; never use local broadcast. */ }
  const result = response?.ok ? parseResponse(await response.json().catch(() => null), job, kind) : null;
  if (result) return { ...job, ...result };
  if (response?.status === 409) {
    // An intermediary may have retried the request. Consult only the exact
    // job with its original capability; never POST a second package.
    const recheck = await fetchJobStatus(job.id, secret, false, kind, job.relayVersion);
    const accepted = recheck?.ok ? parseResponse(await recheck.json().catch(() => null), job, kind) : null;
    if (accepted) return { ...job, ...accepted };
    if (recheck?.status === 404) {
      // A rejected POST and authenticated not-found for this candidate
      // permit releasing only its kind slot, never a sibling reservation.
      await clear(wallet, job, kind, true);
      throw new Error('Another operation is in progress.');
    }
  } else if (response && [400, 401, 403].includes(response.status)) {
    await clear(wallet, job, kind, true);
    if (isContractKind(kind)) throw new Error('Unable to verify the contract operation.');
    throw new Error(kind === 'swap' ? 'Unable to build swap review.' : 'Unable to verify the transfer.');
  }
  return { ...job, state: 'pending' };
}
export async function getRelaySwapStatus(wallet: string, job: LocalRelay, cancel = false): Promise<RelayStatus | null> {
  return getStatus(wallet, job, cancel, 'swap');
}
export async function getTokenSendStatus(wallet: string, job: LocalRelay, cancel = false): Promise<RelayStatus | null> {
  return getStatus(wallet, job, cancel, 'send_transfer');
}
async function getStatus(wallet: string, job: LocalRelay, cancel: boolean, kind: RelayKind): Promise<RelayStatus | null> {
  const operationKey = key(wallet, kind);
  const busy = () => locks.has(operationKey) || clearLocks.has(operationKey);
  if (busy()) return null;
  const current = await getActive(wallet, kind);
  if (!sameJob(current, job) || busy()) return null;
  const secret = await secure.getItemAsync(secretKey(job.id));
  if (!secret || !sameJob(await getActive(wallet, kind), job) || busy()) return null;
  const response = await fetchJobStatus(job.id, secret, cancel, kind, current.relayVersion);
  // Neither an expired local clock nor a missing API row proves that a
  // previously handed-off transaction was not dispatched or included.
  if (!response?.ok) return null;
  return parseResponse(await response.json().catch(() => null), current, kind);
}
const sameJob = (current: LocalRelay | null, job: LocalRelay): current is LocalRelay =>
  current?.id === job.id && current.txId === job.txId;
function fetchJobStatus(id: string, secret: string, cancel: boolean, kind: RelayKind, version?: 2) {
  return relayFetch(`/jobs/${id}`, {
    method: cancel ? 'DELETE' : 'GET', headers: { Authorization: `Bearer ${secret}` },
  }, 3500, kind, version).catch(() => null);
}
export function clearRelaySwap(wallet: string, job: LocalRelay) {
  return clear(wallet, job, 'swap');
}
export function clearTokenSend(wallet: string, job: LocalRelay) {
  return clear(wallet, job, 'send_transfer');
}
export function getContractJobStatus(wallet: string, job: LocalRelay, kind: ContractRelayKind): Promise<RelayStatus | null> {
  return CONTRACT_RELAY_KINDS.includes(kind) ? getStatus(wallet, job, false, kind) : Promise.resolve(null);
}
export function stopContractJob(wallet: string, job: LocalRelay, kind: ContractRelayKind): Promise<RelayStatus | null> {
  return CONTRACT_RELAY_KINDS.includes(kind) ? getStatus(wallet, job, true, kind) : Promise.resolve(null);
}
export async function clearContractJob(wallet: string, job: LocalRelay, kind: ContractRelayKind): Promise<boolean> {
  const current = await getActiveContractJob(wallet, kind);
  if (!sameJob(current, job)) return false;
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
  return clear(wallet, current, kind);
}
function clear(wallet: string, job: LocalRelay, kind: RelayKind, rejectedSubmit = false) {
  const operationKey = key(wallet, kind);
  // Public cleanup cannot discard the durable pointer during an ambiguous
  // handoff. Only submit's definitive rejection path may clear under its lock.
  if (locks.has(operationKey) && !rejectedSubmit) return Promise.resolve(false);
  const clearing = clearLocks.get(operationKey);
  if (clearing) return sameJob(clearing.job, job) ? clearing.done : Promise.resolve(false);
  const finish = (async () => {
    if (!sameJob(await getActive(wallet, kind), job)) return false;
    // Remove only this job's pointer. A partial failure before this point
    // leaves its secret intact so the same outcome can be fetched again.
    await storage.removeItem(operationKey);
    await secure.deleteItemAsync(secretKey(job.id)).catch(() => {});
    return true;
  })();
  clearLocks.set(operationKey, { job, done: finish });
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
  return clearRelaySwap(wallet, job);
}
