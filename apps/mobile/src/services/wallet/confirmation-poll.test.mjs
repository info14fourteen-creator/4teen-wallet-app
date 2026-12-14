import test from 'node:test';
import assert from 'node:assert/strict';

const { pollTransactionReceipt, ConfirmationPendingError } = await import('./confirmation-poll.ts');
const txId = 'a'.repeat(64);

test('a hung receipt request stops waiting and keeps the original transaction pending', async () => {
  const started = Date.now();
  await assert.rejects(
    pollTransactionReceipt({
      txId,
      read: () => new Promise(() => {}),
      maxWaitMs: 40,
      requestTimeoutMs: 15,
      pollDelayMs: 1,
    }),
    error => error instanceof ConfirmationPendingError && error.txId === txId,
  );
  assert.ok(Date.now() - started < 250);
});

test('a confirmed receipt reports success and a failed receipt reports failure', async () => {
  const base = { txId, maxWaitMs: 40, requestTimeoutMs: 15, pollDelayMs: 1 };
  const success = await pollTransactionReceipt({ ...base, read: async () => ({
    id: txId, blockNumber: 42, receipt: { result: 'SUCCESS' },
  }) });
  assert.equal(success.id, txId);
  await assert.rejects(
    pollTransactionReceipt({ ...base, read: async () => ({
      id: txId, blockNumber: 42, receipt: { result: 'REVERT' },
    }) }),
    /REVERT/,
  );
});

test('a contract operation does not turn green on a receipt without a contract result', async () => {
  let checks = 0;
  const result = await pollTransactionReceipt({
    txId, requireContractSuccess: true, maxWaitMs: 100, pollDelayMs: 1,
    read: async () => ++checks === 1 ? { id: txId, blockNumber: 42 } : {
      id: txId, blockNumber: 42, receipt: { result: 'SUCCESS' },
    },
  });
  assert.equal(checks, 2);
  assert.equal(result.receipt.result, 'SUCCESS');
});
