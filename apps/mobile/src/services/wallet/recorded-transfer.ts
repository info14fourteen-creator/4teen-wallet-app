import AsyncStorage from '../../privacy/async-storage';
import { receiptOutcome, type TransactionReceipt } from './confirmation-poll';
import type { EnergyResalePurpose } from '../energy-resale';

const inflight = new Map<string, { identity: string; promise: Promise<unknown> }>();
const journalWrites = new Map<string, Promise<unknown>>();
export const isRecordedTransferActive = (key: string) => inflight.has(key);
type OutgoingPushWatch = { wallet: string; hash: string; purpose: EnergyResalePurpose };
let registerOutgoing: ((watch: OutgoingPushWatch) => Promise<void>) | undefined;
export function setOutgoingPushRegistration(register: typeof registerOutgoing) {
  registerOutgoing = register;
  return () => { if (registerOutgoing === register) registerOutgoing = undefined; };
}

function outgoingWatch(key: string, hash: string): OutgoingPushWatch | null {
  const [category, wallet, purpose, stage, ...rest] = key.split(':');
  if (!wallet || rest.length) return null;
  if (category === 'send' && purpose === undefined) return { wallet, hash, purpose: 'send_transfer' };
  if (category === 'operation' && purpose === 'swap' && stage === 'swap') return { wallet, hash, purpose };
  if (category === 'operation' && stage === 'execute' && (purpose === 'send_transfer' || purpose === 'direct_buy' ||
      purpose === 'ambassador_registration' || purpose === 'ambassador_withdraw' || purpose === 'liquidity_execute'))
    return { wallet, hash, purpose };
  return null;
}

function writeJournal<T>(key: string, work: () => Promise<T>) {
  const next = (journalWrites.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
  journalWrites.set(key, next);
  void next.finally(() => { if (journalWrites.get(key) === next) journalWrites.delete(key); }).catch(() => {});
  return next;
}

export async function getRecordedTransfer(key: string): Promise<{ identity: string; txId: string; context?: unknown } | null> {
  const raw = await AsyncStorage.getItem(`recorded-transfer:v1:${key}`);
  if (raw === null) return null;
  const saved = JSON.parse(raw);
  if (saved.version !== 1 || typeof saved.identity !== 'string' || !/^[a-fA-F0-9]{64}$/.test(saved.txId)) {
    throw new Error('Stored transaction requires reconciliation');
  }
  return saved;
}

export async function acknowledgeRecordedTransfer(key: string, txId: string) {
  return writeJournal(key, async () => {
    if (inflight.has(key)) throw new Error('Transaction is still processing');
    const storageKey = `recorded-transfer:v1:${key}`;
    const raw = await AsyncStorage.getItem(storageKey);
    if (raw === null) return;
    const saved = JSON.parse(raw);
    if (saved.txId !== txId) throw new Error('Transaction acknowledgement mismatch');
    await AsyncStorage.removeItem(storageKey);
  });
}

// Release a stale SEND journal only after a terminal receipt for its own hash.
// The currently entered transfer is never signed or sent by reconciliation.
export async function reconcilePreviousSend(input: {
  wallet: string;
  nextIdentity: string;
  readReceipt: (txId: string) => Promise<TransactionReceipt>;
  finalize: (txId: string, receipt: TransactionReceipt) => Promise<void>;
}) {
  const key = `send:${input.wallet}`;
  const saved = await getRecordedTransfer(key);
  if (!saved) return 'none';
  if (saved.identity === input.nextIdentity) return 'same';
  if (isRecordedTransferActive(key)) return 'pending';
  let previous: unknown;
  try { previous = JSON.parse(saved.identity); } catch { return 'pending'; }
  if (!Array.isArray(previous) || previous[0] !== input.wallet ||
      typeof previous[1] !== 'string' || !previous[1]) return 'pending';
  const receipt = await input.readReceipt(saved.txId).catch(() => null);
  if (!receipt || isRecordedTransferActive(key) ||
      (await getRecordedTransfer(key))?.txId !== saved.txId) return 'pending';
  const outcome = receiptOutcome(receipt, saved.txId, previous[1] !== 'trx');
  if (outcome !== 'confirmed') return outcome;
  await input.finalize(saved.txId, receipt);
  await acknowledgeRecordedTransfer(key, saved.txId);
  return 'confirmed';
}

function sameSendDraft(saved: string, current?: string) {
  if (saved === current) return true;
  if (!current) return false;
  const normalizeAmount = (amount: unknown) => {
    if (typeof amount !== 'string') return null;
    const decimal = amount.trim().replace(',', '.');
    if (!/^\d+(?:\.\d+)?$/.test(decimal)) return null;
    const [whole, fraction = ''] = decimal.split('.');
    return `${whole.replace(/^0+(?=\d)/, '')}.${fraction.replace(/0+$/, '')}`;
  };
  try {
    const a = JSON.parse(saved), b = JSON.parse(current);
    return Array.isArray(a) && a.length === 4 && Array.isArray(b) && b.length === 4 &&
      a[0] === b[0] && a[1] === b[1] && a[2] === b[2] &&
      normalizeAmount(a[3]) !== null && normalizeAmount(a[3]) === normalizeAmount(b[3]);
  } catch { return false; }
}

export async function checkRecordedSend(input: {
  wallet: string; expectedTxId?: string; nextIdentity?: string; contract?: { txId: string; identity?: string } | null;
  matchesCurrentContract?: (identity: string) => Promise<boolean>;
  isBusy?: () => boolean;
  readReceipt: (txId: string) => Promise<TransactionReceipt>;
  finalize: (txId: string, receipt: TransactionReceipt, isContract: boolean) => Promise<boolean>;
  finalizeFailed?: (txId: string, receipt: TransactionReceipt, isContract: boolean) => Promise<boolean>;
}) {
  const key = `send:${input.wallet}`;
  const outer = await getRecordedTransfer(key);
  const txId = outer?.txId ?? input.contract?.txId;
  if (input.expectedTxId && input.expectedTxId !== txId) {
    const hash = input.expectedTxId;
    const receipt = /^[a-f0-9]{64}$/i.test(hash) ? await input.readReceipt(hash).catch(() => null) : null;
    // A stale history entry can read its own status without touching another
    // operation. Only accept a contract receipt here, not a generic TRX result.
    return { status: receipt ? receiptOutcome(receipt, hash, true) : 'pending', txId: hash, belongsToCurrent: true } as const;
  }
  const busy = () => Boolean(input.isBusy?.() || isRecordedTransferActive(key) ||
    isRecordedTransferActive(`operation:${input.wallet}:send_transfer:execute`));
  let belongsToCurrent = Boolean(input.expectedTxId || !outer || sameSendDraft(outer.identity, input.nextIdentity));
  const pending = { status: 'pending', txId, belongsToCurrent } as const;
  if (busy() || (input.contract && outer && input.contract.txId !== outer.txId)) return pending;
  if (!txId) return { status: 'none', txId: undefined, belongsToCurrent: false } as const;
  if (!/^[a-f0-9]{64}$/i.test(txId)) return pending;
  let requireContract = Boolean(input.contract);
  if (outer) {
    let identity: unknown;
    try { identity = JSON.parse(outer.identity); } catch { return pending; }
    if (!Array.isArray(identity) || identity[0] !== input.wallet || typeof identity[1] !== 'string' || !identity[1]) return pending;
    requireContract ||= identity[1] !== 'trx';
  }
  const receipt = await input.readReceipt(txId).catch(() => null);
  if (!receipt || busy() || (await getRecordedTransfer(key))?.txId !== outer?.txId) return pending;
  const status = receiptOutcome(receipt, txId, requireContract);
  if (status === 'pending' || (status === 'failed' && !input.finalizeFailed)) return { status, txId, belongsToCurrent };
  if (!outer && !input.expectedTxId && input.contract?.identity && input.matchesCurrentContract) {
    belongsToCurrent = await input.matchesCurrentContract(input.contract.identity);
  }
  const current = await getRecordedTransfer(key);
  if (busy() || current?.txId !== outer?.txId) return pending;
  if (status === 'failed' && outer) {
    await AsyncStorage.setItem(`recorded-send-failure:v1:${input.wallet}:${txId}`,
      JSON.stringify({ txId, identity: outer.identity, receipt }));
  }
  const finalize = status === 'confirmed' ? input.finalize : input.finalizeFailed!;
  if (!await finalize(txId, receipt, Boolean(input.contract))) return pending;
  if (outer) await acknowledgeRecordedTransfer(key, txId);
  return { status, txId, belongsToCurrent } as const;
}

// Persist the hash before broadcast. An uncertain response must never authorize
// a newly signed payment. Pending/failed hashes require reconciliation, not expiry.
export function runRecordedTransfer<T>(input: {
  key: string;
  identity: string;
  context?: unknown;
  send: (beforeBroadcast: (txId: string, signedTransaction?: unknown) => Promise<void>) => Promise<unknown>;
  confirm: (txId: string, signedTransaction?: unknown) => Promise<T>;
}): Promise<T> {
  const existing = inflight.get(input.key);
  if (existing) {
    if (existing.identity !== input.identity) return Promise.reject(new Error('Transaction intent mismatch'));
    return existing.promise as Promise<T>;
  }
  const promise = (async () => {
    const key = `recorded-transfer:v1:${input.key}`;
    const raw = await writeJournal(input.key, () => AsyncStorage.getItem(key));
    let txId: string | undefined;
    let signedTransaction: unknown;
    if (raw !== null) {
      const saved = JSON.parse(raw);
      if (saved.version !== 1 || saved.identity !== input.identity || !/^[a-fA-F0-9]{64}$/.test(saved.txId)) {
        throw new Error('Stored transaction requires reconciliation');
      }
      txId = saved.txId;
      signedTransaction = saved.signedTransaction;
    } else {
      await input.send(async (hash, transaction) => {
        if (!/^[a-fA-F0-9]{64}$/.test(hash)) throw new Error('Invalid transaction hash');
        await writeJournal(input.key, () => AsyncStorage.setItem(key,
          JSON.stringify({ version: 1, identity: input.identity, txId: hash, signedTransaction: transaction, context: input.context })));
        txId = hash;
        signedTransaction = transaction;
        const watch = outgoingWatch(input.key, hash.toLowerCase());
        const enqueue = registerOutgoing;
        if (watch && enqueue) void Promise.resolve().then(() => enqueue(watch)).catch(() => {});
      });
    }
    if (!txId) throw new Error('Transaction hash was not recorded');
    return input.confirm(txId, signedTransaction);
  })();
  inflight.set(input.key, { identity: input.identity, promise });
  void promise.finally(() => inflight.delete(input.key)).catch(() => {});
  return promise;
}
