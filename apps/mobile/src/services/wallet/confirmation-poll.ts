export class ConfirmationPendingError extends Error {
  readonly txId: string;
  constructor(txId: string) {
    super(`Transaction confirmation is pending: ${txId}`);
    this.txId = txId;
  }
}

export class TransactionFailedError extends Error {
  readonly txId: string;
  readonly result: string;
  constructor(txId: string, result: string) {
    super(`Transaction failed: ${result} (${txId})`);
    this.txId = txId;
    this.result = result;
  }
}

type TransactionReceipt = { id?: string; blockNumber?: number; result?: string; receipt?: { result?: string } };

export async function pollTransactionReceipt(input: {
  txId: string;
  read: () => Promise<TransactionReceipt>;
  maxWaitMs?: number;
  requestTimeoutMs?: number;
  pollDelayMs?: number;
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
      if (info.id === input.txId && typeof info.blockNumber === 'number') {
        const result = info.receipt?.result || info.result;
        if (result && result !== 'SUCCESS') throw new TransactionFailedError(input.txId, result);
        return info;
      }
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
