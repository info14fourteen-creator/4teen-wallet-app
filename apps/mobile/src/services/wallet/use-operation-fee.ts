import { useEffect, useRef, useState } from 'react';
import { randomUUID } from 'expo-crypto';
import type { EnergyResalePurpose, EnergyResaleQuote } from '../energy-resale';
import { estimateAssetTransfer } from './send';
import { TRX_TOKEN_ID } from '../tron/api';
import { calculateOperationFee, calculateRentalExecutionFloor, calculateRentalMaximumSun, type OperationFeeApproval } from './operation-fee';
import { clearUnstartedOperationLedger, readOperationLedger } from './operation-ledger';
import { getPendingEnergyRentalQuote } from '../energy-resale';
import { calculateTransferFeeSun, practicalTransferRental } from './transfer-fee';

type ResourceCost = { estimatedEnergy?: number; energyPriceSun?: number; bandwidthPriceSun?: number;
  energyShortfall?: number; bandwidthShortfall?: number; estimatedBandwidth?: number;
  available?: { bandwidthStakedAvailable?: number };
};

export function useOperationFee(input: {
  wallet?: string; walletId?: string; purpose: EnergyResalePurpose; burnSun?: number;
  quote: EnergyResaleQuote | null; loading: boolean;
  resources?: ResourceCost & { approval?: ResourceCost | null; swap?: ResourceCost | null };
}) {
  const { wallet, walletId, purpose, burnSun, quote, loading, resources } = input;
  const [plan, setPlan] = useState<OperationFeeApproval | null>(null);
  const approved = useRef<OperationFeeApproval | null>(null);
  useEffect(() => {
    let cancelled = false;
    setPlan(null);
    if (!wallet || loading || burnSun === undefined) return;
    void (async () => {
      const pendingRental = await getPendingEnergyRentalQuote(purpose, wallet);
      await clearUnstartedOperationLedger(wallet, purpose, Boolean(pendingRental));
      const existing = await readOperationLedger(wallet, purpose);
      if (existing) { if (!cancelled) setPlan(existing.approval); return; }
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
      const calculated = calculateOperationFee({ burnSun, maxFeeSun,
        executionFloorSun,
        rentalSun: quote ? Number(quote.amountSun) : undefined, paymentSun });
      const residual = purpose === 'send_transfer' && calculated.rent && Number(quote?.energyQuantity ?? 0) === 0
        ? practicalTransferRental({
          energyShortfall: resources?.energyShortfall ?? 0, energyPriceSun: resources?.energyPriceSun ?? 0,
          estimatedBandwidth: resources?.estimatedBandwidth ?? 0, bandwidthShortfall: resources?.bandwidthShortfall ?? 0,
          bandwidthStakedAvailable: resources?.available?.bandwidthStakedAvailable ?? 0,
        }).uncoveredEnergySun : 0;
      if (!cancelled) setPlan({ operationId: randomUUID(), wallet, purpose, feeSun: calculated.feeSun + residual,
        maxFeeSun: calculated.maxFeeSun, paymentSun, quote: calculated.rent ? quote : null,
        maxExecutionBurnSun: purpose === 'send_transfer' ? (calculated.rent ? residual : calculated.feeSun) : undefined });
    })().catch(() => { if (!cancelled) setPlan(null); });
    return () => { cancelled = true; };
  }, [wallet, walletId, purpose, burnSun, quote, loading, resources]);
  return { plan, approved, capture: () => {
    if (!plan) throw new Error('Transaction fee is unavailable.');
    approved.current = plan;
  } };
}
