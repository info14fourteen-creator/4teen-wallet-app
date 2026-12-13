import storage from '../privacy/async-storage';
import type { EnergyResalePurpose } from '../services/energy-resale';

const listeners = new Set<(txId?: string) => void>();
const stopKey = (wallet: string, purpose: EnergyResalePurpose, orderId: string) =>
  `paid-operation-stopped:v1:${wallet}:${purpose}:${orderId}`;

export function subscribeToReceiptMonitorWake(listener: (txId?: string) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Call only after the exact journaled transaction is acknowledged by the node.
// This is a wake-up, not evidence of chain inclusion, and never owns reporting.
export function notifyReceiptBroadcastAcknowledged(txId?: string) {
  for (const listener of listeners) {
    try { listener(txId); } catch { /* An observer must not affect an approved operation. */ }
  }
}

type PaidPrebroadcastStop = {
  wallet: string;
  purpose: EnergyResalePurpose;
  orderId: string;
  operationId: string;
  paymentTxId: string;
};

// The operation owner must have verified payment and made an explicit decision
// to stop before broadcasting the final action. Never call on delivery alone,
// an uncertain broadcast, or a recoverable wait. Retain the original journal.
export async function recordPaidOperationStoppedBeforeBroadcast(stop: PaidPrebroadcastStop) {
  if (!stop.wallet || !stop.orderId || !stop.operationId || !/^[a-f0-9]{64}$/i.test(stop.paymentTxId)) {
    throw new Error('Invalid paid operation stop');
  }
  await storage.setItem(stopKey(stop.wallet, stop.purpose, stop.orderId), JSON.stringify({
    operationId: stop.operationId, paymentTxId: stop.paymentTxId,
  }));
  notifyReceiptBroadcastAcknowledged();
}

export async function readPaidOperationStop(stop: PaidPrebroadcastStop) {
  const raw = await storage.getItem(stopKey(stop.wallet, stop.purpose, stop.orderId));
  if (!raw) return false;
  const saved = JSON.parse(raw);
  return saved?.operationId === stop.operationId && saved?.paymentTxId === stop.paymentTxId;
}
