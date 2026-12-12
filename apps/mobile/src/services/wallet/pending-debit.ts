import type { EnergyResalePurpose } from '../energy-resale';
import { startApprovedOperation, type ApprovedOperationContext, type ApprovedOperationOptions } from './approved-operation.ts';

export type OutgoingPrincipal = { tokenId: string; symbol: string; amount: string; intent: string };
type Entry = OutgoingPrincipal & { key: string; wallet: string; purpose: EnergyResalePurpose; included?: true };
type Evidence = { txId?: string; orderId?: string };
type Outcome = 'confirmed' | 'failed' | 'intermediate';
const hashKey = (value: string) => /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : undefined;

// Presentation only. Never read a balance or feed this state into spend checks,
// signing, transfer history, or portfolio totals.
export function createPendingDebitStore() {
  const active = new Map<string, { entry: Entry; evidence: Evidence }>();
  const listeners = new Set<() => void>();
  let current: readonly Entry[] = [];
  const publish = () => {
    current = [...active.values()].map(item => item.entry);
    for (const listener of listeners) {
      try { listener(); } catch { /* A display subscriber must not interrupt an approved operation. */ }
    }
  };
  const remove = (key: string) => {
    if (active.delete(key)) publish();
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot: () => current,
    begin(wallet: string, purpose: EnergyResalePurpose, principal?: OutgoingPrincipal) {
      if (!principal || !/^\d+(?:\.\d+)?$/.test(principal.amount) || !/[1-9]/.test(principal.amount)) return;
      const key = JSON.stringify([wallet, purpose, principal.intent]);
      const item = {
        entry: { ...principal, wallet, purpose, key },
        evidence: { ...active.get(key)?.evidence },
      };
      active.set(key, item);
      publish();
      const owns = () => active.get(key) === item;
      const waitForReceipt = (txId: string) => {
        const hash = hashKey(txId);
        if (owns() && hash) item.evidence = { txId: hash };
      };
      const notSubmitted = () => {
        if (owns() && !item.evidence.txId && !item.evidence.orderId) remove(key);
      };
      return {
        waitForReceipt,
        waitForRental(orderId: string) {
          if (owns() && orderId && !item.evidence.txId) item.evidence = { orderId };
        },
        complete() { if (owns()) remove(key); },
        notSubmitted,
        async reconcileFailure(readMatchingHash: () => Promise<string | undefined>) {
          try {
            const hash = await readMatchingHash();
            if (hash) waitForReceipt(hash);
            else notSubmitted();
          } catch { /* Unreadable evidence is not a definitive stop. */ }
        },
      };
    },
    setSwapInclusion(wallet: string, txId: string, included: boolean) {
      const hash = hashKey(txId);
      if (!hash) return;
      for (const item of active.values()) {
        if (item.entry.wallet !== wallet || item.entry.purpose !== 'swap' || item.evidence.txId !== hash ||
            Boolean(item.entry.included) === included) continue;
        item.entry = { ...item.entry, included: included ? true : undefined };
        publish();
      }
    },
    settleReceipt(wallet: string, purpose: EnergyResalePurpose, txId: string, outcome: Outcome) {
      const hash = hashKey(txId);
      if (!hash) return;
      for (const [key, item] of active) {
        if (item.entry.wallet !== wallet || item.entry.purpose !== purpose || item.evidence.txId !== hash) continue;
        if (outcome === 'intermediate') item.evidence = {};
        else remove(key);
      }
    },
    settleRental(wallet: string, purpose: EnergyResalePurpose, orderId: string) {
      if (!orderId) return;
      for (const [key, { entry, evidence }] of active) {
        if (entry.wallet === wallet && entry.purpose === purpose && evidence.orderId === orderId) remove(key);
      }
    },
  };
}

export type PendingDebit = ReturnType<ReturnType<typeof createPendingDebitStore>['begin']>;
export const pendingDebits = createPendingDebitStore();

export function operationHashFromJournal(record: { txId: string; context?: unknown } | null, operationId?: string) {
  const context = record?.context;
  if (operationId && context && typeof context === 'object' && 'operationId' in context &&
      context.operationId === operationId) return record?.txId;
}

export function startApprovedOperationWithDebit<T>(
  wallet: string,
  purpose: EnergyResalePurpose,
  principal: OutgoingPrincipal | undefined,
  work: (context: ApprovedOperationContext, debit: PendingDebit) => T | Promise<T>,
  onBackground: () => void,
  store = pendingDebits,
  options?: ApprovedOperationOptions,
) {
  let preview: PendingDebit;
  const job = startApprovedOperation(wallet, purpose, context => work(context, preview), onBackground, options);
  // startApprovedOperation schedules work in a microtask. Do not show anything
  // for an approval rejected by the operation lock.
  if (job) preview = store.begin(wallet, purpose, principal);
  return job;
}
