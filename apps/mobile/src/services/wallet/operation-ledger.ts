import storage from '../../privacy/async-storage';
import { acknowledgeRecordedTransfer, getRecordedTransfer, isRecordedTransferActive } from './recorded-transfer';
import type { OperationFeeApproval } from './operation-fee';
import { readSavedTransferIntent } from './transfer-fee';
import { getActiveRelaySwap } from '../swap/relay-client';

export type OperationLedger = {
  intentId?: string;
  identity: string;
  approval: OperationFeeApproval;
  rentalReservedSun: number;
  stages: Record<string, { txId: string; feeSun: number }>;
};
const key = (wallet: string, purpose: string) => `operation-fee:v1:${wallet}:${purpose}`;
const completedKey = (approval: OperationFeeApproval) => `operation-completed:v1:${approval.wallet}:${approval.purpose}:${approval.operationId}`;
const supersededKey = (approval: OperationFeeApproval) => `operation-superseded:v1:${approval.wallet}:${approval.purpose}:${approval.operationId}`;
const writes = new Map<string, Promise<unknown>>();
const executing = new Map<string, ContractPurpose | null>();
const executingRelays = new Map<string, Set<ContractPurpose>>();
export function isExecutingContract(wallet: string, purpose?: ContractPurpose) {
  if (executing.has(wallet)) {
    const owner = executing.get(wallet);
    return !purpose || !owner || owner === purpose;
  }
  const relays = executingRelays.get(wallet);
  return purpose ? relays?.has(purpose) === true : Boolean(relays?.size);
}
export function setExecutingContract(wallet: string, active: boolean, purpose?: ContractPurpose) {
  if (active) executing.set(wallet, purpose ?? null); else executing.delete(wallet);
}

// Legacy on-device sends keep the wallet-wide execution guard. Only paths
// handing off to server admission can overlap across different purposes.
export function beginContractRelayExecution(wallet: string, purpose: ContractPurpose): (() => void) | null {
  if (executing.has(wallet)) return null;
  const relays = executingRelays.get(wallet) ?? new Set<ContractPurpose>();
  if (relays.has(purpose)) return null;
  relays.add(purpose);
  executingRelays.set(wallet, relays);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    relays.delete(purpose);
    if (!relays.size) executingRelays.delete(wallet);
  };
}
function serialize<T>(wallet: string, purpose: string, action: () => Promise<T>): Promise<T> {
  const id = key(wallet, purpose);
  const promise = (writes.get(id) ?? Promise.resolve()).catch(() => {}).then(action);
  writes.set(id, promise);
  void promise.finally(() => { if (writes.get(id) === promise) writes.delete(id); }).catch(() => {});
  return promise;
}
export async function isSupersededOperation(approval: OperationFeeApproval) {
  return Boolean(approval.operationId && await storage.getItem(supersededKey(approval)) !== null);
}
export async function readCompletedOperation(approval: OperationFeeApproval): Promise<OperationLedger | null> {
  if (!approval.operationId) return null;
  const raw = await storage.getItem(completedKey(approval));
  if (raw === null) return null;
  const value = JSON.parse(raw) as OperationLedger;
  if (value.approval?.operationId !== approval.operationId || value.approval.wallet !== approval.wallet ||
      value.approval.purpose !== approval.purpose || !value.stages) throw new Error('Stored operation requires reconciliation');
  return value;
}
export async function readOperationLedger(wallet: string, purpose: string): Promise<OperationLedger | null> {
  const raw = await storage.getItem(key(wallet, purpose));
  if (raw === null) return null;
  const value = JSON.parse(raw) as OperationLedger;
  if (!value.identity || value.approval?.wallet !== wallet || value.approval?.purpose !== purpose ||
      !value.stages || !Number.isSafeInteger(value.rentalReservedSun) || value.rentalReservedSun < 0) {
    throw new Error('Stored operation requires reconciliation');
  }
  return value;
}
// A preflight can leave a journal before any rental payment or transaction is signed.
// Only that empty state may be discarded; every other state needs reconciliation.
export async function clearUnstartedOperationLedger(wallet: string, purpose: string, hasPendingRental: boolean): Promise<boolean> {
  return serialize(wallet, purpose, async () => {
  if (isExecutingContract(wallet)) return false;
  const ledger = await readOperationLedger(wallet, purpose);
  if (!ledger || hasPendingRental || ledger.rentalReservedSun !== 0 || Object.keys(ledger.stages).length) return false;
  if (ledger.approval.operationId && await storage.getItem(completedKey(ledger.approval)) !== null) return false;
  for (const stage of ['execute', 'approval', 'swap']) {
    if (await storage.getItem(`recorded-transfer:v1:operation:${wallet}:${purpose}:${stage}`) !== null) return false;
  }
  await storage.removeItem(key(wallet, purpose));
  return true;
  });
}
function write(value: OperationLedger) {
  return storage.setItem(key(value.approval.wallet, value.approval.purpose), JSON.stringify(value));
}
export function writeOperationLedger(value: OperationLedger) {
  return serialize(value.approval.wallet, value.approval.purpose, () => write(value));
}

const extraHistoryPurposes = ['direct_buy', 'ambassador_registration', 'ambassador_withdraw', 'liquidity_execute'] as const;

async function readBuyRental(wallet: string): Promise<RentalCloseQuote | null> {
  const raw = await storage.getItem(`pending-rental:v1:${wallet}:direct_buy`);
  if (raw === null) return null;
  const quote = JSON.parse(raw) as RentalCloseQuote;
  if (quote.wallet !== wallet || quote.purpose !== 'direct_buy' || quote.mode !== 'tronix' || !quote.orderId) {
    throw new Error('Stored rental requires reconciliation');
  }
  return quote;
}

function readBuyIntent(identity: string | undefined): { buyContract: string; buyAmountSun: number } | undefined {
  if (!identity) return undefined;
  try {
    const value = JSON.parse(identity);
    if (Array.isArray(value) && value.length === 3 && value[0] === 'buy' &&
        typeof value[1] === 'string' && value[1] && Number.isSafeInteger(value[2]) && value[2] > 0) {
      return { buyContract: value[1], buyAmountSun: value[2] };
    }
  } catch { /* a legacy intent can still be closed by its operation or order ID */ }
}

export async function readPendingBuy(wallet: string) {
  const purpose = 'direct_buy' as const;
  const [ledger, record, rental] = await Promise.all([
    readOperationLedger(wallet, purpose),
    getRecordedTransfer(`operation:${wallet}:${purpose}:execute`),
    readBuyRental(wallet),
  ]);
  const txId = ledger?.stages.execute?.txId ?? record?.txId;
  // A success marker alone doesn't release an active BUY ledger. Keep the
  // recovery action until that ledger is archived, not just its notice emitted.
  if (!ledger && await isConfirmedForHistory(wallet, txId)) return null;
  if (!ledger && !record && !rental) return null;
  return { purpose, operationId: ledger?.approval.operationId,
    orderId: ledger?.approval.quote?.orderId ?? rental?.orderId, txId,
    ...readBuyIntent(ledger?.identity) };
}

async function isConfirmedForHistory(wallet: string, txId: string | undefined, ledger?: OperationLedger | null) {
  if (!txId || !/^[a-f0-9]{64}$/i.test(txId)) return false;
  // The monitor writes this only after matching a solid receipt to the final
  // transaction. Keep the original journal intact as the duplicate-send guard.
  const normalized = txId.toLowerCase();
  const seen = await storage.getItem(`seen-final-receipt:v1:${wallet}:${normalized}`) ??
    (txId !== normalized ? await storage.getItem(`seen-final-receipt:v1:${wallet}:${txId}`) : null);
  if (seen === 'confirmed') return true;
  if (!ledger) return false;
  const completed = await readCompletedOperation(ledger.approval);
  const stage = ledger.approval.purpose === 'swap' ? 'swap' : 'execute';
  return completed?.stages[stage]?.txId.toLowerCase() === normalized;
}

export async function readPendingWalletOperations(wallet: string) {
  const [ledger, send, finalSwap, sendLedger, sendStage, swapApproval, relayJob] = await Promise.all([
    readOperationLedger(wallet, 'swap'), getRecordedTransfer(`send:${wallet}`),
    getRecordedTransfer(`operation:${wallet}:swap:swap`),
    readOperationLedger(wallet, 'send_transfer'), getRecordedTransfer(`operation:${wallet}:send_transfer:execute`),
    getRecordedTransfer(`operation:${wallet}:swap:approval`),
    getActiveRelaySwap(wallet).catch(() => null),
  ]);
  const orderId = ledger?.approval.quote?.orderId;
  const txId = ledger?.stages.swap?.txId ?? finalSwap?.txId;
  const approvalOnly = Boolean(ledger && !txId && !ledger.rentalReservedSun &&
    (ledger.stages.approval?.txId || swapApproval?.txId));
  const swapIntent = ledger ? readSavedSwapIntent(ledger.identity) : null;
  const relayIntent = relayJob?.recovery ? readSavedSwapIntent(relayJob.recovery.identity) : null;
  let sendIntent: { tokenId: string; recipient: string; amount: string } | null = null;
  if (send) {
    try {
      const [owner, tokenId, recipient, amount] = JSON.parse(send.identity);
      if (owner === wallet && typeof tokenId === 'string' && typeof recipient === 'string' &&
          typeof amount === 'string' && /^\d+(?:\.\d+)?$/.test(amount)) {
        sendIntent = { tokenId, recipient, amount };
      }
    } catch { /* unresolved legacy record */ }
  }
  const contractSendId = sendLedger?.stages.execute?.txId ?? sendStage?.txId;
  const contractSend = !send && sendLedger && contractSendId ? readSavedTransferIntent(sendLedger.identity) : null;
  const [swapConfirmed, sendConfirmed] = await Promise.all([
    isConfirmedForHistory(wallet, txId, ledger),
    !send || !contractSendId || send.txId.toLowerCase() === contractSendId.toLowerCase()
      ? isConfirmedForHistory(wallet, send?.txId ?? contractSendId, sendLedger) : false,
  ]);
  const sendQuote = sendLedger?.approval.quote;
  const rentOrder = sendQuote?.orderId;
  const unsent = !send && !contractSendId && sendLedger?.approval.operationId && sendLedger.rentalReservedSun > 0 && rentOrder
    ? readSavedTransferIntent(sendLedger.identity) : null;
  const payment = unsent && rentOrder ? await getRecordedTransfer(`rental:${wallet}:${rentOrder}`).catch(() => null) : null;
  const paidSend = unsent && rentOrder && payment?.identity === JSON.stringify([wallet, rentOrder, sendQuote?.paymentAddress, sendQuote?.amountTrx])
    ? { ...unsent, orderId: rentOrder } : null;
  const contracts = (await Promise.all(extraHistoryPurposes.map(async purpose => {
    try {
      if (purpose === 'direct_buy') return await readPendingBuy(wallet);
      const [pending, record] = await Promise.all([readOperationLedger(wallet, purpose),
        getRecordedTransfer(`operation:${wallet}:${purpose}:execute`)]);
      const txId = pending?.stages.execute?.txId ?? record?.txId;
      if (await isConfirmedForHistory(wallet, txId, pending)) return null;
      const orderId = pending?.approval.quote?.orderId;
      return txId || (pending && pending.rentalReservedSun > 0 && orderId)
        ? { purpose, operationId: pending?.approval.operationId, orderId, txId, buyAmountSun: undefined } : null;
    } catch { return null; }
  }))).filter(item => item !== null);
  return {
    relaySwap: relayJob ? { job: relayJob, intent: relayIntent?.wallet === wallet ? relayIntent : null } : null,
    swap: !relayJob && !swapConfirmed && (txId || approvalOnly || (orderId && ledger && ledger.rentalReservedSun > 0))
      ? { orderId: approvalOnly ? undefined : orderId, txId, approvalOnly,
        operationId: ledger?.approval.operationId,
        approvalTxId: ledger?.stages.approval?.txId ?? swapApproval?.txId,
        approvalConfirmed: Boolean(ledger?.stages.approval),
        intent: swapIntent?.wallet === wallet ? swapIntent : null } : null,
    send: sendConfirmed ? null : send && sendIntent ? { ...sendIntent, txId: send.txId }
      : contractSend && contractSendId ? { ...contractSend, amount: '', txId: contractSendId } : null,
    paidSend,
    contracts,
  };
}

type ContractReceipt = { id?: string; blockNumber?: number; fee?: number; result?: string; receipt?: { result?: string } };
type ContractPurpose = OperationFeeApproval['purpose'];

export function reconcileConfirmedSendLedger(wallet: string, txId: string, receipt: ContractReceipt,
  clearMatchingRental: (orderId?: string) => Promise<void>, outcome: 'confirmed' | 'failed' = 'confirmed') {
  return reconcileFinalOperationLedger(wallet, 'send_transfer', txId, receipt, clearMatchingRental, outcome);
}

export function reconcileFinalOperationLedger(wallet: string, purpose: ContractPurpose, txId: string, receipt: ContractReceipt,
  clearMatchingRental: (orderId?: string) => Promise<void>, outcome: 'confirmed' | 'failed') {
  return serialize(wallet, purpose, async () => {
    const feeSun = Number(receipt.fee ?? 0);
    const result = receipt.result === 'FAILED' ? 'FAILED' : receipt.receipt?.result || receipt.result;
    const matchesOutcome = outcome === 'failed' ? Boolean(result && result !== 'SUCCESS') :
      receipt.result !== 'FAILED' && receipt.receipt?.result === 'SUCCESS';
    if (!/^[a-f0-9]{64}$/i.test(txId) || receipt.id !== txId || !Number.isSafeInteger(receipt.blockNumber) || !matchesOutcome ||
        !Number.isSafeInteger(feeSun) || feeSun < 0 || isExecutingContract(wallet)) return false;
    const ledger = await readOperationLedger(wallet, purpose);
    const stage = purpose === 'swap' ? 'swap' : 'execute';
    const stageKey = `operation:${wallet}:${purpose}:${stage}`;
    const record = await getRecordedTransfer(stageKey);
    if (!ledger || (ledger.stages[stage]?.txId ?? record?.txId) !== txId ||
        (record && record.txId !== txId) || isExecutingContract(wallet)) return false;
    setExecutingContract(wallet, true);
    try {
      const settled = { ...ledger, stages: { ...ledger.stages, [stage]: { txId, feeSun } } };
      // Persist the terminal hash first so interrupted cleanup can retry safely.
      await write(settled);
      if (outcome === 'failed') {
        await storage.setItem(`operation-failed:v1:${wallet}:${purpose}:${txId}`, JSON.stringify({ ...settled, receipt }));
        if (ledger.approval.operationId) await storage.setItem(supersededKey(ledger.approval), ledger.intentId ?? ledger.approval.operationId);
      } else if (ledger.approval.operationId) {
        await storage.setItem(completedKey(ledger.approval), JSON.stringify(settled));
      }
      await clearMatchingRental(ledger.approval.quote?.orderId);
      if (purpose === 'swap' && ledger.stages.approval) {
        await acknowledgeRecordedTransfer(`operation:${wallet}:swap:approval`, ledger.stages.approval.txId);
      }
      await acknowledgeRecordedTransfer(stageKey, txId);
      await storage.removeItem(key(wallet, purpose));
      return true;
    } finally {
      setExecutingContract(wallet, false);
    }
  });
}

export async function reconcileRecordedContract(
  wallet: string, purpose: ContractPurpose, readReceipt: (txId: string) => Promise<ContractReceipt>,
  options?: { stage?: 'approval'; matchesIntent?: (identity: string) => boolean; expectedTxId?: string },
) {
  const ledger = await readOperationLedger(wallet, purpose);
  if (!ledger || (options?.matchesIntent && !options.matchesIntent(ledger.identity))) return null;
  const stage = options?.stage ?? (purpose === 'swap' ? 'swap' : 'execute');
  const transferKey = `operation:${wallet}:${purpose}:${stage}`;
  const saved = await getRecordedTransfer(transferKey);
  const txId = ledger.stages[stage]?.txId ?? saved?.txId;
  if (!txId || (options?.expectedTxId && txId !== options.expectedTxId)) return null;
  if (!/^[a-f0-9]{64}$/i.test(txId) || (saved && saved.txId !== txId)) throw new Error('Stored operation requires reconciliation');
  const receipt = await readReceipt(txId);
  if (receipt.id !== txId || !Number.isSafeInteger(receipt.blockNumber)) {
    throw new Error('Transaction confirmation is pending.');
  }
  const result = receipt.receipt?.result;
  if (receipt.result === 'FAILED' || (result && result !== 'SUCCESS')) {
    throw new Error(`Transaction failed: ${result || receipt.result}`);
  }
  if (result !== 'SUCCESS') throw new Error('Transaction confirmation is pending.');
  const feeSun = Number(receipt.fee ?? 0);
  if (!Number.isSafeInteger(feeSun) || feeSun < 0) throw new Error('Stored operation requires reconciliation');
  return serialize(wallet, purpose, async () => {
    const current = await readOperationLedger(wallet, purpose);
    if (!current || isExecutingContract(wallet) || current.approval.operationId !== ledger.approval.operationId ||
        current.identity !== ledger.identity ||
        (current.stages[stage]?.txId ?? (await getRecordedTransfer(transferKey))?.txId) !== txId) return null;
    await write({ ...current, stages: { ...current.stages, [stage]: { txId, feeSun } } });
    return txId;
  });
}

export async function readRenewablePaidSwap(wallet: string) {
  const ledger = await readOperationLedger(wallet, 'swap');
  if (!ledger?.approval.operationId || !ledger.approval.quote?.orderId ||
      ledger.rentalReservedSun <= 0 || ledger.stages.swap ||
      await readCompletedOperation(ledger.approval) ||
      await getRecordedTransfer(`operation:${wallet}:swap:swap`)) return null;
  const recordedApproval = await getRecordedTransfer(`operation:${wallet}:swap:approval`);
  if (recordedApproval && ledger.stages.approval?.txId !== recordedApproval.txId) return null;
  return ledger;
}

export async function readSwapAfterApproval(wallet: string) {
  const ledger = await readOperationLedger(wallet, 'swap');
  const recorded = await getRecordedTransfer(`operation:${wallet}:swap:approval`);
  const stage = ledger?.stages.approval;
  if (!ledger?.approval.operationId || (ledger.approval.quote && !ledger.approval.reuseApprovalFromOperationId) ||
      ledger.rentalReservedSun !== 0 ||
      !stage || !/^[a-f0-9]{64}$/i.test(stage.txId) || !Number.isSafeInteger(stage.feeSun) || stage.feeSun < 0 ||
      Object.keys(ledger.stages).some(key => key !== 'approval') || (recorded && recorded.txId !== stage.txId) ||
      await readCompletedOperation(ledger.approval) || await getRecordedTransfer(`operation:${wallet}:swap:swap`)) return null;
  return ledger;
}

// Rebind the mined allowance to the same intent. Never re-submit it and
// never replace a signed exchange or an order whose payment may be in flight.
export function renewSwapAfterApproval(input: { wallet: string; approval: OperationFeeApproval; identity: string }) {
  const { wallet, approval, identity } = input;
  return serialize(wallet, 'swap', async () => {
    const previous = await readSwapAfterApproval(wallet);
    const intent = readSavedSwapIntent(identity);
    if (!previous || !intent || intent.wallet !== wallet ||
        !matchesPaidSwapIntent(previous.identity, intent) || approval.wallet !== wallet || approval.purpose !== 'swap' ||
        !approval.operationId || approval.operationId === previous.approval.operationId ||
        approval.reuseRentalFromOperationId || approval.reuseApprovalFromOperationId !== previous.approval.operationId ||
        !Number.isSafeInteger(approval.maxFeeSun) || !Number.isSafeInteger(approval.feeSun) || approval.feeSun < 0 ||
        approval.maxFeeSun < approval.feeSun + previous.stages.approval.feeSun) {
      throw new Error('Previous operation requires reconciliation.');
    }
    const renewed = { ...previous, intentId: previous.intentId ?? previous.approval.operationId, approval, identity };
    await storage.setItem(supersededKey(previous.approval), renewed.intentId!);
    await write(renewed);
    return renewed;
  });
}

function canonicalDecimal(value: unknown) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(',', '.');
  if (!/^\d+(?:\.\d*)?$/.test(trimmed)) return null;
  const [whole, fraction = ''] = trimmed.split('.');
  const tail = fraction.replace(/0+$/, '');
  return whole.replace(/^0+(?=\d)/, '') + (tail ? '.' + tail : '');
}

export function readSavedSwapIntent(identity: string) {
  try {
    const value = JSON.parse(identity);
    if (!Array.isArray(value) || value[0] !== 'swap') return null;
    const [, wallet, source, amount, slippage, route] = value;
    if (typeof wallet !== 'string' || typeof source !== 'string' || !canonicalDecimal(amount) ||
        !canonicalDecimal(slippage) || typeof route?.fromTokenId !== 'string' || !route.fromTokenId ||
        typeof route?.toTokenId !== 'string' || !route.toTokenId) return null;
    return { wallet: wallet as string, source: source as string, amount: amount as string,
      slippage: slippage as string, sourceTokenId: route.fromTokenId as string, targetTokenId: route.toTokenId as string };
  } catch { return null; }
}

export function matchesPaidSwapIntent(identity: string, intent: {
  wallet: string; source: string; targetTokenId: string; amount: string; slippage: string;
}) {
  try {
    const value = JSON.parse(identity);
    return Array.isArray(value) && value[0] === 'swap' && value[1] === intent.wallet &&
      value[2] === intent.source && canonicalDecimal(value[3]) !== null &&
      canonicalDecimal(value[3]) === canonicalDecimal(intent.amount) &&
      canonicalDecimal(value[4]) !== null && canonicalDecimal(value[4]) === canonicalDecimal(intent.slippage) &&
      value[5]?.toTokenId === intent.targetTokenId;
  } catch { return false; }
}

export async function archiveUnsentSwap(wallet: string, operationId: string, orderId: string, onClose: () => Promise<void>) {
  return serialize(wallet, 'swap', async () => {
    if (isExecutingContract(wallet)) return false;
    setExecutingContract(wallet, true);
    try {
      const ledger = await readRenewablePaidSwap(wallet);
      if (!ledger || ledger.approval.operationId !== operationId || ledger.approval.quote?.orderId !== orderId) return false;
      // Keep the order, fee and stage history, and reject delayed taps on the old approval.
      await storage.setItem(`operation-closed:v1:${wallet}:swap:${operationId}`, JSON.stringify(ledger));
      await storage.setItem(supersededKey(ledger.approval), ledger.intentId ?? operationId);
      if (ledger.stages.approval) {
        await acknowledgeRecordedTransfer(`operation:${wallet}:swap:approval`, ledger.stages.approval.txId);
      }
      await onClose();
      await storage.removeItem(key(wallet, 'swap'));
      return true;
    } finally {
      setExecutingContract(wallet, false);
    }
  });
}

export async function archiveApprovalOnlySwap(wallet: string, operationId: string, approvalTxId: string,
  readReceipt: (txId: string) => Promise<ContractReceipt>,
  detachUnusedQuote?: (orderId: string) => Promise<void>): Promise<'canceled' | 'submitted' | 'pending' | 'changed'> {
  return serialize(wallet, 'swap', async () => {
    const prefix = `operation:${wallet}:swap:`;
    if (isExecutingContract(wallet) || isRecordedTransferActive(prefix + 'approval') ||
        isRecordedTransferActive(prefix + 'swap')) return 'pending';
    setExecutingContract(wallet, true);
    try {
      const ledger = await readOperationLedger(wallet, 'swap');
      if (!operationId || !ledger || ledger.approval.operationId !== operationId) return 'changed';
      if (ledger.stages.swap || await getRecordedTransfer(prefix + 'swap') ||
          await readCompletedOperation(ledger.approval)) return 'submitted';
      if (ledger.rentalReservedSun !== 0 || Object.keys(ledger.stages).some(stage => stage !== 'approval')) return 'pending';
      const approval = await getRecordedTransfer(prefix + 'approval');
      if (!/^[a-f0-9]{64}$/i.test(approvalTxId) ||
          (ledger.stages.approval?.txId ?? approval?.txId) !== approvalTxId ||
          (approval && approval.txId !== approvalTxId)) return 'changed';
      const order = ledger.approval.quote?.orderId;
      const paymentInFlight = async () => order && (await getRecordedTransfer(`rental:${wallet}:${order}`) ||
        isRecordedTransferActive(`rental:${wallet}:${order}`));
      if (await paymentInFlight()) return 'pending';
      const receipt = await readReceipt(approvalTxId);
      if (await getRecordedTransfer(prefix + 'swap') || isRecordedTransferActive(prefix + 'swap')) return 'submitted';
      const result = receipt.result === 'FAILED' ? 'FAILED' : receipt.receipt?.result || receipt.result;
      const feeSun = Number(receipt.fee ?? ledger.stages.approval?.feeSun ?? 0);
      if (receipt.id !== approvalTxId || !Number.isSafeInteger(receipt.blockNumber) || !result ||
          !Number.isSafeInteger(feeSun) || feeSun < 0) return 'pending';
      if (await paymentInFlight()) return 'pending';
      if (order && detachUnusedQuote) await detachUnusedQuote(order);
      await storage.setItem(`operation-closed:v1:${wallet}:swap:${operationId}`, JSON.stringify({
        ...ledger, stages: { approval: { txId: approvalTxId, feeSun } }, approvalReceipt: receipt,
      }));
      await storage.setItem(supersededKey(ledger.approval), ledger.intentId ?? operationId);
      if (approval) await acknowledgeRecordedTransfer(prefix + 'approval', approvalTxId);
      await storage.removeItem(key(wallet, 'swap'));
      return 'canceled';
    } finally {
      setExecutingContract(wallet, false);
    }
  });
}

type RentalCloseQuote = NonNullable<OperationFeeApproval['quote']>;
type PrepareRentalClose = (quote: RentalCloseQuote) => Promise<() => Promise<void>>;

export function archiveUnsentBuy(wallet: string, expected: { operationId?: string; orderId?: string }, prepareClose: PrepareRentalClose) {
  const purpose = 'direct_buy';
  const stage = `operation:${wallet}:${purpose}:execute`;
  return serialize(wallet, purpose, async (): Promise<'canceled' | 'submitted' | 'pending' | 'changed'> => {
    if (isExecutingContract(wallet) || isRecordedTransferActive(stage)) return 'pending';
    setExecutingContract(wallet, true, purpose);
    try {
      const [ledger, record, rental] = await Promise.all([
        readOperationLedger(wallet, purpose), getRecordedTransfer(stage), readBuyRental(wallet),
      ]);
      const quote = ledger?.approval.quote ?? rental;
      if (!ledger && !record && !rental || (!expected.operationId && !expected.orderId) ||
          expected.operationId !== ledger?.approval.operationId || expected.orderId !== quote?.orderId) return 'changed';
      if (record || ledger?.stages.execute || (ledger && await readCompletedOperation(ledger.approval))) return 'submitted';
      if (ledger && Object.keys(ledger.stages).length) return 'pending';
      if (rental && ledger?.approval.quote?.orderId && ledger.approval.quote.orderId !== rental.orderId) return 'pending';
      if (ledger?.rentalReservedSun && !quote?.orderId) return 'pending';
      // A reservation precedes payment. Only skip the broker if neither a
      // local rental slot nor an old signed payment exists for this exact order.
      const payment = quote?.orderId ? await getRecordedTransfer(`rental:${wallet}:${quote.orderId}`) : null;
      if (quote?.orderId && isRecordedTransferActive(`rental:${wallet}:${quote.orderId}`)) return 'pending';
      const detach = quote && (rental || payment) ? await prepareClose(quote) : undefined;
      if (await getRecordedTransfer(stage)) return 'submitted';
      if (isRecordedTransferActive(stage)) return 'pending';
      if (ledger && expected.operationId) {
        await storage.setItem(`operation-closed:v1:${wallet}:${purpose}:${expected.operationId}`, JSON.stringify(ledger));
        await storage.setItem(supersededKey(ledger.approval), ledger.intentId ?? expected.operationId);
      }
      await detach?.();
      if (ledger) await storage.removeItem(key(wallet, purpose));
      return 'canceled';
    } catch { return 'pending'; }
    finally { setExecutingContract(wallet, false); }
  });
}

export function archiveUnsentTransfer(wallet: string, orderId: string, prepareClose: PrepareRentalClose) {
  return archiveUnsentRentalAfterCheck(wallet, 'send_transfer', orderId, prepareClose);
}

export function archiveUnsentRental(wallet: string, purpose: ContractPurpose, orderId: string,
  onClose: (quote: RentalCloseQuote) => Promise<void>, expectedOperationId?: string) {
  return archiveUnsentRentalAfterCheck(wallet, purpose, orderId, async quote => () => onClose(quote), expectedOperationId);
}

export function archiveUnsentRentalAfterCheck(wallet: string, purpose: ContractPurpose, orderId: string, prepareClose: PrepareRentalClose,
  expectedOperationId?: string) {
  return serialize(wallet, purpose, async () => {
    const sendKey = `send:${wallet}`;
    const stageKey = `operation:${wallet}:send_transfer:execute`;
    const sendActive = () => purpose === 'send_transfer' &&
      (isRecordedTransferActive(sendKey) || isRecordedTransferActive(stageKey));
    if (isExecutingContract(wallet) || sendActive()) return false;
    setExecutingContract(wallet, true);
    try {
      const ledger = await readOperationLedger(wallet, purpose);
      if (!ledger?.approval.quote || ledger.approval.quote.orderId !== orderId || !ledger.approval.operationId ||
          (expectedOperationId && ledger.approval.operationId !== expectedOperationId) ||
          Object.keys(ledger.stages).length || await readCompletedOperation(ledger.approval) ||
          (await Promise.all(['execute','approval','swap'].map(stage => getRecordedTransfer(`operation:${wallet}:${purpose}:${stage}`)))).some(Boolean) ||
          (purpose === 'send_transfer' && await getRecordedTransfer(`send:${wallet}`))) return false;
      const close = await prepareClose(ledger.approval.quote);
      // A SEND may start while the broker lookup is in flight. Never release
      // an original slot if either of its transaction journals is now active.
      if (purpose === 'send_transfer' &&
          ((await Promise.all([getRecordedTransfer(sendKey), getRecordedTransfer(stageKey)])).some(Boolean) || sendActive())) return false;
      await storage.setItem(`operation-closed:v1:${wallet}:${purpose}:${ledger.approval.operationId}`, JSON.stringify(ledger));
      await storage.setItem(supersededKey(ledger.approval), ledger.intentId ?? ledger.approval.operationId);
      await close();
      await storage.removeItem(key(wallet, purpose));
      return true;
    } finally {
      setExecutingContract(wallet, false);
    }
  });
}

export async function renewPaidSwapApproval(input: { wallet: string; approval: OperationFeeApproval; identity: string }) {
  const { approval, wallet } = input;
  return serialize(wallet, 'swap', async () => {
  const previous = await readRenewablePaidSwap(wallet);
  let replacement;
  try { replacement = JSON.parse(input.identity); } catch { throw new Error('Previous operation requires reconciliation.'); }
  if (!previous || approval.purpose !== 'swap' || approval.wallet !== wallet ||
      !matchesPaidSwapIntent(previous.identity, {
        wallet, source: replacement?.[2], amount: replacement?.[3], slippage: replacement?.[4],
        targetTokenId: replacement?.[5]?.toTokenId,
      }) ||
      !approval.reuseRentalFromOperationId || !approval.operationId ||
      approval.reuseRentalFromOperationId !== previous.approval.operationId ||
      !approval.quote || !previous.approval.quote ||
      approval.quote.orderId !== previous.approval.quote.orderId ||
      approval.quote.amountSun !== previous.approval.quote.amountSun ||
      approval.quote.paymentAddress !== previous.approval.quote.paymentAddress ||
      approval.paymentSun !== previous.approval.paymentSun ||
      approval.maxFeeSun < previous.rentalReservedSun) {
    throw new Error('Previous operation requires reconciliation.');
  }
  const renewed = { ...previous, intentId: previous.intentId ?? previous.approval.operationId, approval, identity: input.identity };
  // Tombstone first: interruption between these writes must not allow the superseded quote to execute.
  await storage.setItem(supersededKey(previous.approval), renewed.intentId!);
  await write(renewed);
  return renewed;
  });
}
export async function finishOperationLedger(wallet: string, purpose: string, expectedTxId?: string, onFinish?: () => Promise<void>) {
  return serialize(wallet, purpose, async () => {
    if (isExecutingContract(wallet)) return false;
    const ledger = await readOperationLedger(wallet, purpose);
    if (!ledger) return false;
    const final = ledger.stages[purpose === 'swap' ? 'swap' : 'execute'];
    if (!final) throw new Error('Operation is not confirmed');
    if (expectedTxId && final.txId !== expectedTxId) return false;
    if (ledger.approval.operationId) await storage.setItem(completedKey(ledger.approval), JSON.stringify(ledger));
    for (const [stage, result] of Object.entries(ledger.stages)) {
      await acknowledgeRecordedTransfer(`operation:${wallet}:${purpose}:${stage}`, result.txId);
    }
    await onFinish?.();
    await storage.removeItem(key(wallet, purpose));
    return true;
  });
}
