import { useEffect, useRef, useState } from 'react';
import { randomUUID } from 'expo-crypto';
import type { EnergyResalePurpose, EnergyResaleQuote } from '../energy-resale';
import { estimateAssetTransfer } from './send';
import { TRX_TOKEN_ID } from '../tron/api';
import { calculateOperationFee, calculateRentalExecutionFloor, calculateRentalMaximumSun, type OperationFeeApproval } from './operation-fee';
import { clearUnstartedOperationLedger, readOperationLedger } from './operation-ledger';
import { getPendingEnergyRentalQuote, releaseAbsentRentalIntent } from '../energy-resale';
import { calculateTransferFeeSun, matchesSavedTransferIntent, practicalTransferRental, readSavedTransferIntent } from './transfer-fee';

type ResourceCost = { estimatedEnergy?: number; energyPriceSun?: number; bandwidthPriceSun?: number;
  energyShortfall?: number; bandwidthShortfall?: number; estimatedBandwidth?: number;
  available?: { bandwidthStakedAvailable?: number };
};

export function useOperationFee(input: {
  wallet?: string; walletId?: string; purpose: EnergyResalePurpose; burnSun?: number;
  transferIntent?: ReturnType<typeof readSavedTransferIntent>;
  freshTransferOnly?: boolean;
  quote: EnergyResaleQuote | null; loading: boolean;
  resources?: ResourceCost & { approval?: ResourceCost | null; swap?: ResourceCost | null };
}) {
  const { wallet, walletId, purpose, burnSun, quote, loading, resources, transferIntent } = input;
  const tokenId = transferIntent?.tokenId, recipient = transferIntent?.recipient, amountRaw = transferIntent?.amountRaw;
  const [priced, setPriced] = useState<{ plan: OperationFeeApproval; resources: typeof resources; quote: typeof quote } | null>(null);
  const plan = !loading && priced?.resources === resources && priced?.quote === quote ? priced.plan : null;
  const approved = useRef<OperationFeeApproval | null>(null);
  useEffect(() => {
    let cancelled = false;
    setPriced(null);
    if (!wallet || loading || burnSun === undefined) return;
    void (async () => {
      let pendingRental = await getPendingEnergyRentalQuote(purpose, wallet);
      if (pendingRental && purpose !== 'send_transfer' && await releaseAbsentRentalIntent(purpose, wallet, pendingRental)) pendingRental = null;
      await clearUnstartedOperationLedger(wallet, purpose, Boolean(pendingRental));
      const existing = await readOperationLedger(wallet, purpose);
      if (existing) {
        if (purpose !== 'send_transfer' || (tokenId && recipient && amountRaw &&
            matchesSavedTransferIntent(existing.identity, { tokenId, recipient, amountRaw }) &&
            existing.approval.quote?.orderId === quote?.orderId && !input.freshTransferOnly)) {
          if (!cancelled) setPriced({ plan: existing.approval, resources, quote });
          return;
        }
      }
      let paymentSun = 0;
      if (quote) {
        const payment = await estimateAssetTransfer({ tokenId: TRX_TOKEN_ID, toAddress: quote.paymentAddress, amount: quote.amountTrx,
          expectedWalletAddress: wallet, expectedWalletId: walletId });
        if (payment.wallet.address !== wallet) throw new Error('Active wallet changed');
        paymentSun = payment.resources.estimatedBurnSun;
        calculateTransferFeeSun(burnSun, quote, paymentSun);
      }
      const parts = resources?.swap ? [resources.approval, resources.swap].filter(Boolean) : [resources];
      const fullBurn = parts.reduce((sum, part) => sum + Math.ceil(
        Number(part?.estimatedEnergy || 0) * Number(part?.energyPriceSun || 0) +
        2000 * Number(part?.bandwidthPriceSun || 0)), 0);
      const executionFloorSun = quote ? calculateRentalExecutionFloor({
        stages: parts.map(part => part || {}), rentedEnergy: Number(quote.energyQuantity || 0),
      }) : fullBurn;
      // TRON fee_limit must cover the full caller Energy allowance even when
      // delegated Energy is expected to pay for it. It is a cap, not a charge.
      const maxFeeSun = quote
        ? calculateRentalMaximumSun({ rentalSun: Number(quote.amountSun), paymentSun,
            stages: parts.map(part => part || {}) })
        : Math.max(burnSun, Math.ceil(fullBurn * 1.15));
      const residual = purpose === 'send_transfer' && quote && Number(quote.energyQuantity ?? 0) === 0
        ? practicalTransferRental({
          energyShortfall: resources?.energyShortfall ?? 0, energyPriceSun: resources?.energyPriceSun ?? 0,
          estimatedBandwidth: resources?.estimatedBandwidth ?? 0, bandwidthShortfall: resources?.bandwidthShortfall ?? 0,
          bandwidthStakedAvailable: resources?.available?.bandwidthStakedAvailable ?? 0,
        }).uncoveredEnergySun : 0;
      const calculated = calculateOperationFee({ burnSun, maxFeeSun, executionFloorSun, residualSun: residual,
        rentalSun: quote ? Number(quote.amountSun) : undefined, paymentSun });
      if (!cancelled) setPriced({ resources, quote, plan: { operationId: randomUUID(), wallet, purpose,
        feeSun: calculated.feeSun + (calculated.rent ? residual : 0), burnEstimateSun: burnSun,
        maxFeeSun: calculated.rent ? calculated.maxFeeSun : Math.max(burnSun, Math.ceil(fullBurn * 1.15)), paymentSun: calculated.rent ? paymentSun : 0, quote: calculated.rent ? quote : null,
        maxExecutionBurnSun: !calculated.rent ? burnSun : purpose === 'send_transfer' ? residual : undefined } });
    })().catch(() => { if (!cancelled) setPriced(null); });
    return () => { cancelled = true; };
  }, [wallet, walletId, purpose, burnSun, quote, loading, resources, tokenId, recipient, amountRaw, input.freshTransferOnly]);
  return { plan, approved, capture: () => {
    if (!plan) throw new Error('Transaction fee is unavailable.');
    approved.current = plan;
  } };
}
