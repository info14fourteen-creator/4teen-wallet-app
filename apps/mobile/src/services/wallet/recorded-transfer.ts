import AsyncStorage from '../../privacy/async-storage';
import { receiptOutcome, type TransactionReceipt } from './confirmation-poll';

const inflight = new Map<string, { identity: string; promise: Promise<unknown> }>();
export const isRecordedTransferActive = (key: string) => inflight.has(key);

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
  if (inflight.has(key)) throw new Error('Transaction is still processing');
  const storageKey = `recorded-transfer:v1:${key}`;
  const raw = await AsyncStorage.getItem(storageKey);
  if (raw === null) return;
  const saved = JSON.parse(raw);
  if (saved.txId !== txId) throw new Error('Transaction acknowledgement mismatch');
  await AsyncStorage.removeItem(storageKey);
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
    const raw = await AsyncStorage.getItem(key);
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
        await AsyncStorage.setItem(key, JSON.stringify({ version: 1, identity: input.identity, txId: hash, signedTransaction: transaction, context: input.context }));
        txId = hash;
        signedTransaction = transaction;
      });
    }
    if (!txId) throw new Error('Transaction hash was not recorded');
    return input.confirm(txId, signedTransaction);
  })();
  inflight.set(input.key, { identity: input.identity, promise });
  void promise.finally(() => inflight.delete(input.key)).catch(() => {});
  return promise;
}
