import test from 'node:test';
import assert from 'node:assert/strict';

const { pollTransactionReceipt, ConfirmationPendingError, TransactionFailedError } = await import('./confirmation-poll.ts');
const txId = 'a'.repeat(64);

test('a hung receipt request stops waiting and keeps the original transaction pending', async () => {
  const started = Date.now();
  await assert.rejects(
    pollTransactionReceipt({ txId, read: () => new Promise(() => {}), maxWaitMs: 40, requestTimeoutMs: 15, pollDelayMs: 1 }),
    error => error instanceof ConfirmationPendingError && error.txId === txId,
  );
  assert.ok(Date.now() - started < 250);
});

test('a confirmed receipt reports success and a failed receipt reports failure', async () => {
  const base = { txId, maxWaitMs: 40, requestTimeoutMs: 15, pollDelayMs: 1 };
  const success = await pollTransactionReceipt({ ...base, read: async () => ({ id: txId, blockNumber: 42, receipt: { result: 'SUCCESS' } }) });
  assert.equal(success.id, txId);
  await assert.rejects(
    pollTransactionReceipt({ ...base, read: async () => ({ id: txId, blockNumber: 42, receipt: { result: 'REVERT' } }) }),
    error => error instanceof TransactionFailedError && error.txId === txId && error.result === 'REVERT',
  );
});
