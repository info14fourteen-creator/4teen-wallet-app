import assert from 'node:assert/strict';
import test from 'node:test';
import { matchPaidSend, samePaidSend, paidSendResourcesReady, reviewDeliveredPaidSend } from './paid-send-resume.ts';

const wallet = { id: 'original-wallet-id', address: 'sender', kind: 'seed' };
const quote = { orderId: 'original-order', purpose: 'send_transfer', mode: 'tronix', wallet: wallet.address,
  paymentAddress: 'broker', amountSun: '3202410', amountTrx: '3.202410', energyQuantity: 65000,
  bandwidthQuantity: 350, expiresAt: '2000-01-01T00:00:00Z' };
const approval = { operationId: 'original-approval', wallet: wallet.address, purpose: 'send_transfer', quote,
  maxFeeSun: 10_000_000, feeSun: 3_202_410, paymentSun: 1000, maxExecutionBurnSun: 0 };
const review = { wallet, requestedTokenId: 'USDT', token: { tokenId: 'USDT', amountRaw: '1000000' },
  recipientAddress: 'recipient', resources: { energyShortfall: 0, energyPriceSun: 100, bandwidthShortfall: 0 } };
const hash = 'a'.repeat(64);
const payment = { identity: JSON.stringify([wallet.address, quote.orderId, quote.paymentAddress, quote.amountTrx]), txId: hash };
const ledger = { identity: JSON.stringify(['send', 'USDT', 'recipient', '1000000']),
  approval, intentId: approval.operationId, rentalReservedSun: 3_203_410, stages: {} };
const evidence = { ledger, pending: quote, payment, hasFinalTransfer: false, superseded: false };

test('retains the exact paid order, operation ID and cap even after the payment quote expires', () => {
  const saved = matchPaidSend(review, evidence);
  assert.deepEqual(saved.approval, approval);
  assert.equal(saved.approval.maxFeeSun, 10_000_000);
  assert.deepEqual(saved.resumePaidRental, { operationId: 'original-approval', orderId: 'original-order', paymentTxId: hash });
});

test('rejects any different token, recipient, raw amount or wallet', () => {
  for (const changed of [
    { ...review, requestedTokenId: 'OTHER' },
    { ...review, requestedTokenId: 'OTHER', token: { ...review.token, tokenId: 'OTHER' } },
    { ...review, token: { ...review.token, amountRaw: '1000001' } },
    { ...review, recipientAddress: 'someone-else' },
    { ...review, wallet: { ...wallet, address: 'another-wallet' } },
  ]) assert.equal(matchPaidSend(changed, evidence), null);
});

test('fails closed when the original paid evidence disappears or SEND already has a hash', () => {
  for (const changed of [
    { payment: null }, { pending: null }, { hasFinalTransfer: true }, { superseded: true },
    { pending: { ...quote, orderId: 'different' } }, { pending: { ...quote, amountTrx: '9' } },
    { payment: { ...payment, identity: 'different' } },
    { ledger: { ...ledger, stages: { execute: { txId: hash } } } },
    { ledger: { ...ledger, rentalReservedSun: 0 } },
  ]) assert.equal(matchPaidSend(review, { ...evidence, ...changed }), null);
});

test('reauthentication cannot switch wallet record, original payment, operation ID or fee cap', () => {
  const saved = matchPaidSend(review, evidence);
  assert.ok(samePaidSend(saved, matchPaidSend(review, evidence)));
  assert.equal(samePaidSend(saved, matchPaidSend({ ...review, wallet: { ...wallet, id: 'different' } }, evidence)), false);
  assert.equal(samePaidSend(saved, matchPaidSend(review, { ...evidence, payment: { ...payment, txId: 'b'.repeat(64) } })), false);
  for (const change of [{ operationId: 'replacement' }, { maxFeeSun: 20_000_000 }]) {
    const nextApproval = { ...approval, ...change };
    assert.equal(samePaidSend(saved, matchPaidSend(review, { ...evidence,
      ledger: { ...ledger, intentId: nextApproval.operationId, approval: nextApproval } })), false);
  }
});

test('completed rental alone is not enough: live bandwidth and Energy must still cover the send', () => {
  const saved = matchPaidSend(review, evidence);
  assert.equal(paidSendResourcesReady(saved, review), true);
  assert.equal(paidSendResourcesReady(saved, { ...review, resources: { ...review.resources, energyShortfall: 1 } }), false);
  assert.equal(paidSendResourcesReady(saved, { ...review, resources: { ...review.resources, bandwidthShortfall: 1 } }), false);
  assert.equal(paidSendResourcesReady(saved, { ...review, resources: { ...review.resources, energyPriceSun: NaN } }), false);
});

test('paid SEND reads fresh resources after delivery, not the review acquired while the order was pending', async () => {
  const stale = { ...review, resources: { ...review.resources, energyShortfall: 65000, bandwidthShortfall: 300 } };
  const result = await reviewDeliveredPaidSend(stale, evidence, async () => hash, async () => review);
  assert.equal(result?.ready, true);
  assert.equal(result?.resume.resumePaidRental.orderId, quote.orderId);
});

test('a different transfer at the fresh quote cannot use the original rental', async () => {
  const result = await reviewDeliveredPaidSend(review, evidence, async () => hash,
    async () => ({ ...review, recipientAddress: 'other' }));
  assert.equal(result, null);
});

test('an unmatched payment never reaches the resource estimate', async () => {
  const result = await reviewDeliveredPaidSend(review, evidence, async () => 'b'.repeat(64),
    async () => assert.fail('payment mismatch must stop before review'));
  assert.equal(result, null);
});
