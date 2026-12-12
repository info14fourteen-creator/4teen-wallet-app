import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as poll from './confirmation-poll.ts';

const code = ts.transpileModule(readFileSync(new URL('./operation-receipts.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exports = {};
new Function('exports', 'require', code)(exports, () => poll);
const { finalReceiptTarget, getFinalReceiptOutcome, operationPurposes } = exports;
const txId = '1'.repeat(64), owner = 'wallet';

test('all contract purposes need a successful receipt; payment and token approval never count as the final Swap', () => {
  assert.equal(finalReceiptTarget(owner, 'rental:wallet:order', '', txId), null);
  const approval = finalReceiptTarget(owner, 'operation:wallet:swap:approval', '', txId);
  assert.ok(approval, 'track the token approval for late rejects');
  assert.equal(approval.stage, 'approval');
  assert.equal(getFinalReceiptOutcome({ id: txId, blockNumber: 3, receipt: { result: 'REVERT' } }, approval), 'failed');
  assert.equal(getFinalReceiptOutcome({ id: txId, blockNumber: 3, receipt: { result: 'SUCCESS' } }, approval), 'intermediate');
  for (const purpose of operationPurposes) {
    const stage = purpose === 'swap' ? 'swap' : 'execute';
    const target = finalReceiptTarget(owner, `operation:wallet:${purpose}:${stage}`, '', txId);
    assert.equal(target.purpose, purpose);
    assert.equal(getFinalReceiptOutcome({ id: txId, blockNumber: 3 }, target), 'pending');
    assert.equal(getFinalReceiptOutcome({ id: txId, blockNumber: 3, receipt: { result: 'REVERT' } }, target), 'failed');
    assert.equal(getFinalReceiptOutcome({ id: txId, blockNumber: 3, receipt: { result: 'SUCCESS' } }, target), 'confirmed');
  }
});
test('native sends accept a solid receipt; TRC-20 sends require contract success', () => {
  const receipt = { id: txId, blockNumber: 3 };
  const native = finalReceiptTarget(owner, 'send:wallet', JSON.stringify([owner, 'trx']), txId);
  const token = finalReceiptTarget(owner, 'send:wallet', JSON.stringify([owner, 'usdt']), txId);
  assert.equal(getFinalReceiptOutcome(receipt, native), 'confirmed');
  assert.equal(getFinalReceiptOutcome(receipt, token), 'pending');
  assert.equal(finalReceiptTarget(owner, 'send:wallet', '["other","trx"]', txId), null);
});
