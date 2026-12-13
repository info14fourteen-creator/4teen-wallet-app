import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// Exercise the history row without booting Expo or loading fonts, assets, and
// wallet networking. Its existing shared PendingHistoryRow is the UI boundary.
function loadRow() {
  const source = ts.createSourceFile('wallet.tsx', readFileSync(new URL('../../app/wallet.tsx', import.meta.url), 'utf8'),
    ts.ScriptTarget.ESNext, false, ts.ScriptKind.TSX);
  const row = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'ContractRelayHistoryRow');
  assert.ok(row, 'Wallet has a contract relay history row');
  const { outputText } = ts.transpileModule(row.getText(source), { compilerOptions: { jsx: ts.JsxEmit.React } });
  return new Function('React', 'PendingHistoryRow', 'operationLabels', 'formatShortHash',
    `${outputText}; return ContractRelayHistoryRow;`)(
    { createElement: (_component, props) => props }, () => {},
    { direct_buy: 'Operation: Buy' }, value => value,
  );
}

test('Wallet relay history routes Check Status, Cancel, and paid abandonment to different actions', () => {
  const row = loadRow();
  const calls = [];
  const job = { id: 'original', txId: 'contract-tx', orderId: 'original-rental' };
  const props = { item: { kind: 'direct_buy', job }, t: text => text, busy: false, onAction: action => calls.push(action) };
  const unresolved = row(props);
  assert.equal(unresolved.title, 'Operation: Buy');
  assert.equal(unresolved.reference, 'Resource rental: original-rental');
  assert.equal(unresolved.cancel, 'CANCEL OPERATION');
  unresolved.onPress();
  unresolved.onCancel();

  const paid = row({ ...props, item: { ...props.item, paid: { orderId: job.orderId, paymentTxId: 'original-payment' } } });
  assert.match(paid.details, /original-payment/);
  assert.equal(paid.cancel, 'ABANDON OPERATION');
  paid.onPress();
  paid.onCancel();
  assert.deepEqual(calls, ['check', 'stop', 'check', 'abandon']);
});
