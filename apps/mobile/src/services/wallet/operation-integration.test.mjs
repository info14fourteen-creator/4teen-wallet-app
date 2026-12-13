import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
test('iOS liquidity opens the shared rental-aware confirmation route', () => {
  assert.match(read('../../../app/liquidity-confirm.ios.tsx'), /export \{ default \} from '\.\/liquidity-confirm\.tsx'/);
  const controller = read('../../../app/liquidity-controller.tsx');
  assert.match(controller, /router\.push\('\/liquidity-confirm'\)/);
  assert.doesNotMatch(controller, /Platform\.OS/);
});
const screens = [
  '../../../app/buy-confirm.tsx',
  '../../../app/liquidity-confirm.tsx',
  '../../../app/ambassador-confirm.tsx',
  '../../../app/ambassador-withdraw-confirm.tsx',
];
test('token Send takes its displayed fee and approved handoff from the same server plan', () => {
  const source = read('../../../app/send-confirm.tsx');
  assert.match(source, /tokenSendFeeReview\(preparedTokenSend\.plan\)/);
  assert.match(source, /kind: 'relay', prepared: preparedTokenSend/);
  assert.match(source, /sendAssetTransfer\(\{ mode: 'relay', review: estimate, prepared: request\.prepared \}\)/);
  assert.doesNotMatch(source, /getEnergyResaleQuote\(|useOperationFee\(/);
});
test('accepted token Send leaves the debit pending and bypasses legacy broadcast and success history', () => {
  const source = read('../../../app/send-confirm.tsx');
  assert.match(source, /getActiveTokenSend\(wallet\.address\)/);
  const relay = source.slice(source.indexOf("if (request.kind === 'relay')"), source.indexOf('const result = await sendWithResources'));
  assert.match(relay, /waitForReceipt\(result\.txId\)/);
  assert.match(relay, /sendToBackground\(\);\s*return;/);
  assert.match(relay, /if \(isBackground\(\)\) notice\.showNeutralNotice\(message\)/);
  assert.doesNotMatch(relay, /confirmedNotice|prepend.*HistoryCacheItem|debit\?\.complete/);
});
for (const path of screens) {
  test(`${path} separates the expected fee from the rental and ceiling`, () => {
    const source = read(path);
    assert.match(source, /useOperationFee\(/);
    assert.match(source, /formatOperationSun\(operationFee\.plan\.feeSun\)/);
    assert.match(source, /OperationFeeDetails plan=\{operationFee\.plan\}/);
    assert.match(source, /operationFee\.approved\.current/);
    assert.doesNotMatch(source, /<EnergyResaleCard|<ConfirmNetworkLoadCard/);
  });
}
test('swap confirmation displays and executes the same selected fee plan', () => {
  const source = read('../../features/native-swap/swap-confirm-screen.android.tsx');
  assert.match(source, /formatOperationSun\(review\.feeApproval\.feeSun\)/);
  assert.match(source, /OperationFeeDetails plan=\{review\.feeApproval\}/);
  assert.match(source, /feeApproval: review\.feeApproval/);
  assert.match(source, /expiresAt: review\.expiresAt/);
  assert.doesNotMatch(source, /useOperationFee\(|rentEnergyForPurpose\(/);
});
test('ordinary TRX transfers bypass the contract rental approval', () => {
  assert.match(read('../../../app/send-confirm.tsx'), /feeApproval: estimate\.token\.isNative \? undefined/);
});
test('all wallet contract services use the durable operation executor', () => {
  for (const path of ['../direct-buy.ts', '../liquidity-controller.ts', '../ambassador.ts', '../swap/sunio.ts']) {
    const source = read(path);
    assert.match(source, /executeContractOperation\(/);
    assert.doesNotMatch(source, /\.send\(/);
  }
});
