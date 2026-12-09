import { receiptOutcome, type TransactionReceipt } from './confirmation-poll';
import type { EnergyResalePurpose } from '../energy-resale';

export const operationPurposes = [
  'send_transfer', 'direct_buy', 'swap', 'ambassador_registration', 'ambassador_withdraw', 'liquidity_execute',
] as const satisfies readonly EnergyResalePurpose[];

export const operationLabels = {
  send_transfer: 'Operation: Send', direct_buy: 'Operation: Buy', swap: 'Operation: Swap',
  ambassador_registration: 'Operation: Ambassador registration', ambassador_withdraw: 'Operation: Ambassador withdrawal',
  liquidity_execute: 'Operation: Liquidity',
} as const satisfies Record<EnergyResalePurpose, string>;

type FinalReceipt = { wallet: string; purpose: EnergyResalePurpose; txId: string; contract: boolean; stage?: 'approval' };

export function finalReceiptTarget(wallet: string, journal: string, identity: string, txId: string): FinalReceipt | null {
  if (!/^[a-f0-9]{64}$/i.test(txId)) return null;
  if (journal === `send:${wallet}`) {
    try {
      const [owner, token] = JSON.parse(identity);
      if (owner !== wallet || typeof token !== 'string' || !token) return null;
      return { wallet, purpose: 'send_transfer', txId, contract: token !== 'trx' };
    } catch { return null; }
  }
  if (journal === `operation:${wallet}:swap:approval`) return { wallet, purpose: 'swap', txId, contract: true, stage: 'approval' };
  for (const purpose of operationPurposes) {
    if (journal === `operation:${wallet}:${purpose}:${purpose === 'swap' ? 'swap' : 'execute'}`) {
      return { wallet, purpose, txId, contract: true };
    }
  }
  return null;
}

export function getFinalReceiptOutcome(info: TransactionReceipt, target: FinalReceipt) {
  const outcome = receiptOutcome(info, target.txId, target.contract);
  // Confirmed approval grants an allowance; it never means the swap succeeded.
  return target.stage === 'approval' && outcome === 'confirmed' ? 'intermediate' : outcome;
}
