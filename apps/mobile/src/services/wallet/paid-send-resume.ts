import type { EnergyResaleQuote } from '../energy-resale';
import type { OperationLedger } from './operation-ledger';
import type { OperationFeeApproval } from './operation-fee';
import type { SendAssetTransferEstimate } from './send';
import { matchesSavedTransferIntent, readSavedTransferIntent } from './transfer-fee.ts';

export type PaidSendResume = {
  walletId: string;
  identity: string;
  approval: OperationFeeApproval & { quote: EnergyResaleQuote };
  resumePaidRental: { operationId: string; orderId: string; paymentTxId: string };
};

type Evidence = {
  ledger: OperationLedger | null;
  pending: EnergyResaleQuote | null;
  payment: { identity: string; txId: string } | null;
  hasFinalTransfer: boolean;
  superseded: boolean;
};

export function matchPaidSend(review: SendAssetTransferEstimate, evidence: Evidence): PaidSendResume | null {
  const { ledger, pending, payment } = evidence;
  const approval = ledger?.approval;
  const quote = approval?.quote;
  const { wallet, token, recipientAddress } = review;
  const identity = JSON.stringify(['send', token.tokenId, recipientAddress, token.amountRaw]);
  if (!ledger || !approval || !quote?.orderId || !approval.operationId || !pending || !payment ||
      evidence.hasFinalTransfer || evidence.superseded || Object.keys(ledger.stages).length ||
      review.requestedTokenId !== token.tokenId || token.isNative || wallet.kind === 'watch-only' ||
      ledger.identity !== identity || (ledger.intentId && ledger.intentId !== approval.operationId) ||
      approval.wallet !== wallet.address || approval.purpose !== 'send_transfer' || approval.reuseRentalFromOperationId ||
      quote.mode !== 'tronix' || quote.purpose !== approval.purpose || quote.wallet !== wallet.address ||
      !sameOrder(quote, pending) || !/^[0-9a-f]{64}$/i.test(payment.txId) ||
      payment.identity !== JSON.stringify([wallet.address, quote.orderId, quote.paymentAddress, quote.amountTrx])) return null;
  const price = Number(quote.amountSun);
  if (![price, approval.paymentSun, approval.feeSun, approval.maxFeeSun, ledger.rentalReservedSun]
      .every(value => Number.isSafeInteger(value) && value >= 0) ||
      price <= 0 || ledger.rentalReservedSun !== price + approval.paymentSun ||
      approval.feeSun > approval.maxFeeSun || ledger.rentalReservedSun >= approval.maxFeeSun) return null;
  return { walletId: wallet.id, identity, approval: { ...approval, quote },
    resumePaidRental: { operationId: approval.operationId, orderId: quote.orderId, paymentTxId: payment.txId } };
}

function sameOrder(a: EnergyResaleQuote, b: EnergyResaleQuote) {
  return a.orderId === b.orderId && a.mode === b.mode && a.wallet === b.wallet && a.purpose === b.purpose &&
    a.paymentAddress === b.paymentAddress && a.amountSun === b.amountSun && a.amountTrx === b.amountTrx &&
    a.energyQuantity === b.energyQuantity && (a.bandwidthQuantity ?? 0) === (b.bandwidthQuantity ?? 0);
}

export function samePaidSend(a: PaidSendResume, b: PaidSendResume | null) {
  return !!b && a.walletId === b.walletId && a.identity === b.identity &&
    a.resumePaidRental.operationId === b.resumePaidRental.operationId &&
    a.resumePaidRental.paymentTxId === b.resumePaidRental.paymentTxId &&
    a.approval.maxFeeSun === b.approval.maxFeeSun && a.approval.feeSun === b.approval.feeSun &&
    a.approval.paymentSun === b.approval.paymentSun &&
    a.approval.maxExecutionBurnSun === b.approval.maxExecutionBurnSun &&
    sameOrder(a.approval.quote, b.approval.quote);
}

export function paidSendResourcesReady(saved: PaidSendResume, { resources }: SendAssetTransferEstimate) {
  const { energyShortfall, energyPriceSun, bandwidthShortfall } = resources;
  const burnLimit = saved.approval.quote.energyQuantity > 0 ? 0 : (saved.approval.maxExecutionBurnSun ?? 0);
  return [energyShortfall, energyPriceSun, bandwidthShortfall, burnLimit]
    .every(value => Number.isSafeInteger(value) && value >= 0) &&
    energyPriceSun > 0 && bandwidthShortfall === 0 && energyShortfall * energyPriceSun <= burnLimit;
}

export async function reviewDeliveredPaidSend(review: SendAssetTransferEstimate, evidence: Evidence,
  verifyDelivery: () => Promise<string>, readFreshReview: () => Promise<SendAssetTransferEstimate>) {
  const hash = await verifyDelivery();
  const resume = matchPaidSend(review, evidence);
  if (!resume || hash !== resume.resumePaidRental.paymentTxId) return null;
  const fresh = await readFreshReview();
  if (!samePaidSend(resume, matchPaidSend(fresh, evidence))) return null;
  return { resume, ready: paidSendResourcesReady(resume, fresh) };
}

export async function resolvePaidSendForReview(review: SendAssetTransferEstimate, evidence: Evidence, input: {
  historyOrderId?: string;
  verifyDelivery: () => Promise<string>;
  readFreshReview: () => Promise<SendAssetTransferEstimate>;
  releaseSettledDraft: (orderId: string) => Promise<boolean>;
}): Promise<{ status: 'fresh' | 'unverified' } | { status: 'ready' | 'resources_unavailable'; resume: PaidSendResume }> {
  const { ledger, pending, payment } = evidence;
  const { wallet, requestedTokenId, token, recipientAddress } = review;
  const quote = ledger?.approval.quote;
  if (!ledger || !quote?.orderId || !payment || evidence.hasFinalTransfer ||
      Object.keys(ledger.stages).length || (pending && !sameOrder(quote, pending)) ||
      !readSavedTransferIntent(ledger.identity) || token.tokenId !== requestedTokenId || token.isNative ||
      wallet.kind === 'watch-only' || ledger.approval.purpose !== 'send_transfer' ||
      ledger.approval.wallet !== wallet.address || quote.wallet !== wallet.address ||
      quote.purpose !== 'send_transfer' || quote.mode !== 'tronix' || !/^[a-f0-9]{64}$/i.test(payment.txId) ||
      payment.identity !== JSON.stringify([wallet.address, quote.orderId, quote.paymentAddress, quote.amountTrx])) {
    return { status: 'unverified' };
  }

  const sameIntent = matchesSavedTransferIntent(ledger.identity, {
    tokenId: token.tokenId, recipient: recipientAddress, amountRaw: token.amountRaw,
  });
  if (input.historyOrderId && (input.historyOrderId !== quote.orderId || !sameIntent)) return { status: 'unverified' };
  if (sameIntent && !evidence.superseded) {
    const result = await reviewDeliveredPaidSend(review, evidence, input.verifyDelivery, input.readFreshReview);
    return result ? { status: result.ready ? 'ready' : 'resources_unavailable', resume: result.resume } : { status: 'unverified' };
  }
  if (input.historyOrderId || await input.verifyDelivery() !== payment.txId) return { status: 'unverified' };
  // The caller checks the ledger again under its lock. Never give the new draft
  // the old lease's authorization; only re-price against the current account.
  return { status: await input.releaseSettledDraft(quote.orderId) ? 'fresh' : 'unverified' };
}
