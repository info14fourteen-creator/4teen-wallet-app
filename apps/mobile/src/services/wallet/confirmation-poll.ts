export class ConfirmationPendingError extends Error {
  readonly txId: string;
  constructor(txId: string) {
    super(`Transaction confirmation is pending: ${txId}`);
    this.txId = txId;
  }
}

export type TransactionReceipt = { id?: string; blockNumber?: number; fee?: number; result?: string; receipt?: { result?: string } };
export class TransactionFailedError extends Error {
  readonly txId: string;
  constructor(txId: string, reason?: string) {
    super(`Transaction failed: ${reason ?? 'FAILED'} (${txId})`);
    this.txId = txId;
  }
}

export function receiptOutcome(info: TransactionReceipt, txId: string, requireContractSuccess: boolean) {
  if (info.id !== txId || !Number.isSafeInteger(info.blockNumber)) return 'pending';
  const result = info.result === 'FAILED' ? 'FAILED' : info.receipt?.result || info.result;
  if (result && result !== 'SUCCESS') return 'failed';
  return !requireContractSuccess || info.receipt?.result === 'SUCCESS' ? 'confirmed' : 'pending';
}

export async function pollTransactionReceipt(input: {
  txId: string;
  read: () => Promise<TransactionReceipt>;
  maxWaitMs?: number;
  requestTimeoutMs?: number;
  pollDelayMs?: number;
  requireContractSuccess?: boolean;
}): Promise<TransactionReceipt> {
  const deadline = Date.now() + (input.maxWaitMs ?? 30_000);
  const requestTimeoutMs = input.requestTimeoutMs ?? 5_000;
  const pollDelayMs = input.pollDelayMs ?? 2_000;
  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const info = await Promise.race([
        input.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new ConfirmationPendingError(input.txId)),
            Math.min(remaining, requestTimeoutMs));
        }),
      ]);
      const outcome = receiptOutcome(info, input.txId, Boolean(input.requireContractSuccess));
      if (outcome === 'failed') throw new TransactionFailedError(input.txId, info.receipt?.result || info.result);
      if (outcome === 'confirmed') return info;
    } catch (error) {
      if (error instanceof TransactionFailedError) throw error;
      // RPC failures and timeouts do not prove that a signed transaction failed.
    } finally {
      if (timer) clearTimeout(timer);
    }
    const delay = Math.min(pollDelayMs, Math.max(0, deadline - Date.now()));
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
  }
  throw new ConfirmationPendingError(input.txId);
}
