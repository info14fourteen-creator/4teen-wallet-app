import type { TronWeb } from 'tronweb';
import { rentEnergyForPurpose, getPendingEnergyRentalQuote, verifyDeliveredRental } from '../energy-resale';
import { getRecordedTransfer, runRecordedTransfer } from './recorded-transfer';
import { waitForTransferConfirmation } from './send';
import { getResourceUnitPricing, estimateSignedTransactionBandwidth } from './resources';
import { remainingOperationFee, rentalFallbackLimit, type OperationFeeApproval } from './operation-fee';
import { clearUnstartedOperationLedger, isExecutingContract, isSupersededOperation, readCompletedOperation, readOperationLedger, renewPaidSwapApproval, setExecutingContract, writeOperationLedger } from './operation-ledger';
import { MAX_SWAP_BANDWIDTH, simulateSwapCall } from '../swap/universal-route';
import { bandwidthCost, readSimulatedEnergy, simulateContractEnergy } from './tron-fee';
import { ConfirmationPendingError, TransactionFailedError } from './confirmation-poll';

export class SwapEnergyRequoteError extends Error {
  constructor(readonly energyUsed: number) {
    super('Swap resources changed. Review the updated fee. No rental payment was sent.');
    this.name = 'SwapEnergyRequoteError';
  }
}

export async function executeContractOperation(input: {
  tronWeb: TronWeb; privateKey: string; wallet: string; walletId?: string;
  approval?: OperationFeeApproval; identity: string; stage?: string;
  contractAddress: string; functionSelector: string;
  parameters?: { type: string; value: unknown }[]; callValue?: number;
  refreshSwapParameters?: () => Promise<{ type: string; value: unknown }[]>;
  beforeBroadcast?: (txId: string, signedTransaction?: unknown) => Promise<void>;
  beforeRentalPayment?: () => void;
  beforeContractSign?: () => void;
  onRentalProgress?: Parameters<typeof rentEnergyForPurpose>[0]['onProgress'];
}) {
  const approval = input.approval;
  if (!approval || approval.wallet !== input.wallet) throw new Error('Confirm the transaction fee before sending.');
  if (isExecutingContract(input.wallet)) throw new Error('Another operation is still processing.');
  setExecutingContract(input.wallet, true);
  try {
    if (await isSupersededOperation(approval)) throw new Error('This quote was replaced. Reopen the operation.');
    let ledger = await readCompletedOperation(approval) ?? await readOperationLedger(input.wallet, approval.purpose);
    if (approval.reuseRentalFromOperationId && ledger?.approval.operationId !== approval.operationId) {
      if (!approval.quote) throw new Error('Previous rental requires reconciliation.');
      await verifyDeliveredRental(approval.quote);
      ledger = await renewPaidSwapApproval({ wallet: input.wallet, approval, identity: input.identity });
    }
    if (ledger && (ledger.identity !== input.identity ||
        (approval.purpose === 'swap' && ledger.approval.operationId !== approval.operationId))) {
      throw new Error('Previous operation requires reconciliation.');
    }
    if (!ledger) {
      remainingOperationFee(approval.maxFeeSun, [approval.feeSun]);
      ledger = { identity: input.identity, intentId: approval.operationId, approval, rentalReservedSun: 0, stages: {} };
      await writeOperationLedger(ledger);
    }
    const saved = ledger;
    const plan = saved.approval;
    const stage = input.stage || 'execute';
    const confirmed = saved.stages[stage];
    if (confirmed) {
      // Stage receipts outlive individual journals during interrupted cleanup.
      await waitForTransferConfirmation(confirmed.txId, undefined, {
        requireContractSuccess: true,
      });
      await input.beforeBroadcast?.(confirmed.txId);
      return confirmed.txId;
    }
    const key = `operation:${input.wallet}:${plan.purpose}:${stage}`;
    const stableIdentity = JSON.stringify([saved.intentId ?? input.identity, stage, input.contractAddress, input.functionSelector]);
    const legacyIdentity = JSON.stringify([input.identity, stage, input.contractAddress, input.functionSelector]);
    const recorded = await getRecordedTransfer(key);
    const result = await runRecordedTransfer({
      key, identity: recorded?.identity === legacyIdentity ? legacyIdentity : stableIdentity,
      context: plan,
      send: async beforeBroadcast => {
        const pricing = await getResourceUnitPricing(input.tronWeb);
        const refreshSwapParameters = plan.purpose === 'swap' && stage === 'swap' ? input.refreshSwapParameters : undefined;
        let parameters = refreshSwapParameters ? await refreshSwapParameters() : input.parameters || [];
        const maximum = remainingOperationFee(plan.maxFeeSun, Object.values(saved.stages).map(s => s.feeSun));
        const balance = Number(await input.tronWeb.trx.getBalance(input.wallet));
        // fee_limit also counts delegated Energy; its full TRX equivalent need not
        // be funded when we refuse to submit without the delivered resources.
        const required = (input.callValue || 0) + (plan.quote && !saved.rentalReservedSun
          ? Number(plan.quote.amountSun) + plan.paymentSun : 0);
        if (!Number.isSafeInteger(balance) || balance < required) throw new Error('Insufficient balance for the approved transaction budget.');
        const options = { callValue: input.callValue || 0, feeLimit: maximum };
        const simulateEnergy = async () => plan.purpose === 'swap'
          ? readSimulatedEnergy(await simulateSwapCall(input.tronWeb, input.wallet, {
            contractAddress: input.contractAddress, functionSelector: input.functionSelector,
            callValue: options.callValue, parameters,
          }))
          : simulateContractEnergy({ ...input, ownerAddress: input.wallet, parameters, callValue: options.callValue });
        let energy = await simulateEnergy();
        // Reserve a full byte budget even if the account currently has free Bandwidth.
        const bandwidthBudget = plan.purpose === 'swap' ? MAX_SWAP_BANDWIDTH : 2000;
        const bandwidthReserveSun = Math.ceil(bandwidthBudget * pricing.bandwidthSun);
        const executionCapacitySun = Math.ceil(energy * pricing.energySun) + bandwidthReserveSun;
        const pending = await getPendingEnergyRentalQuote(plan.purpose, input.wallet);
        if (pending && pending.orderId !== plan.quote?.orderId) throw new Error('Previous rental requires reconciliation.');
        if (!saved.rentalReservedSun && plan.quote && !Object.keys(saved.stages).length) {
          const rentalCost = Number(plan.quote.amountSun) + plan.paymentSun;
          if (plan.purpose === 'swap' && stage === 'swap') {
            const live = await input.tronWeb.trx.getAccountResources(input.wallet);
            const ownEnergy = Math.max(0, Number(live.EnergyLimit ?? 0) - Number(live.EnergyUsed ?? 0));
            const rentedEnergy = Number(plan.quote.energyQuantity);
            const maxFeeLimit = pricing.maxContractFeeSun ?? Infinity;
            if (![rentedEnergy, ownEnergy].every(units => Number.isSafeInteger(units) && units >= 0))
              throw new Error('Unable to verify available resources.');
            // Check the full, authorized call before committing to a lease.
            // The excess, if any, needs a new quote and a separate approval.
            if (energy > ownEnergy + rentedEnergy || rentalCost + executionCapacitySun > maximum ||
                energy * pricing.energySun > maxFeeLimit) throw new SwapEnergyRequoteError(energy);
          }
          if (rentalCost + executionCapacitySun > maximum) {
            throw new Error('Approved rental exceeds the transaction budget. Refresh before sending.');
          }
          (input.beforeRentalPayment ?? input.beforeContractSign)?.();
          remainingOperationFee(maximum, [rentalCost]);
          saved.rentalReservedSun = rentalCost;
          await writeOperationLedger(saved);
        }
        if (saved.rentalReservedSun && plan.quote && !Object.keys(saved.stages).length && !plan.reuseRentalFromOperationId) {
          // Unknown purchase/delivery outcomes stop here; never silently pay and burn.
          await rentEnergyForPurpose({ purpose: plan.purpose, wallet: input.wallet, walletId: input.walletId, quote: plan.quote,
            maxPaymentNetworkFeeSun: plan.paymentSun, onProgress: input.onRentalProgress });
          // A long delivery can change contract state, dynamic Energy or swap
          // output. Re-simulate the same calldata and approved minimum before signing.
          if (refreshSwapParameters) parameters = await refreshSwapParameters();
          energy = await simulateEnergy();
        }
        const resources = await input.tronWeb.trx.getAccountResources(input.wallet);
        const availableEnergy = Math.max(0, Number(resources.EnergyLimit || 0) - Number(resources.EnergyUsed || 0));
        const quotas = {
          bandwidthFreeAvailable: Math.max(0, Number(resources.freeNetLimit || 0) - Number(resources.freeNetUsed || 0)),
          bandwidthStakedAvailable: Math.max(0, Number(resources.NetLimit || 0) - Number(resources.NetUsed || 0)),
        };
        if (![availableEnergy, ...Object.values(quotas)].every(Number.isSafeInteger)) throw new Error('Unable to verify available resources.');
        const energyGap = Math.max(0, energy - availableEnergy);
        const priorExecutionBurn = Object.values(saved.stages).reduce((sum, s) => sum + s.feeSun, 0);
        const limitSwapFallback = plan.purpose === 'swap' && plan.quote && saved.rentalReservedSun;
        const fallback = limitSwapFallback && plan.quote &&
          Number.isSafeInteger(plan.rentalFallbackSun) && Number(plan.rentalFallbackSun) > 0
          ? Math.max(0, Math.min(Number(plan.rentalFallbackSun), rentalFallbackLimit(Number(plan.quote.amountSun))) - priorExecutionBurn)
          : 0;
        if (saved.rentalReservedSun && energyGap > 0 && (limitSwapFallback
          ? (energyGap > Math.floor(energy / 20) || energyGap * pricing.energySun > fallback)
          : energyGap * pricing.energySun > (plan.maxExecutionBurnSun ?? 0)))
          throw new Error('Rented Energy is not ready. The operation has not been sent.');
        const remaining = remainingOperationFee(maximum, [saved.rentalReservedSun]);
        const feeLimit = Math.min(remaining - bandwidthReserveSun,
          plan.purpose === 'swap' ? pricing.maxContractFeeSun ?? Infinity : Infinity);
        if (feeLimit < energy * pricing.energySun) {
          throw new Error('Remaining transaction budget is insufficient. Reconciliation required.');
        }
        const built = await input.tronWeb.transactionBuilder.triggerSmartContract(
          input.contractAddress, input.functionSelector,
          { callValue: input.callValue || 0, feeLimit }, parameters as never[], input.wallet,
        );
        if (!built.transaction || !built.result?.result) throw new Error('Unable to build transaction.');
        const expectedBandwidth = estimateSignedTransactionBandwidth(built.transaction);
        if (expectedBandwidth > bandwidthBudget) {
          throw new Error('Transaction bandwidth exceeds the approved budget.');
        }
        const bandwidth = bandwidthCost(expectedBandwidth, quotas, pricing.bandwidthSun);
        const bandwidthGap = Math.max(0, expectedBandwidth -
          Math.max(quotas.bandwidthFreeAvailable, quotas.bandwidthStakedAvailable));
        if (saved.rentalReservedSun && bandwidth.shortfall &&
            (!limitSwapFallback || bandwidthGap > Math.floor(expectedBandwidth / 20) ||
              bandwidth.burnSun + energyGap * pricing.energySun > fallback)) {
          throw new Error('Rented Bandwidth is not ready. The operation has not been sent.');
        }
        const expectedBurn = energyGap * pricing.energySun + bandwidth.burnSun;
        const approvedBurn = plan.maxExecutionBurnSun ?? (!plan.quote ? plan.feeSun : undefined);
        if (approvedBurn !== undefined && (plan.quote ? 0 : priorExecutionBurn) + expectedBurn > approvedBurn) {
          throw new Error('Transaction fee changed. Refresh and confirm the new amount.');
        }
        const cash = saved.rentalReservedSun ? Number(await input.tronWeb.trx.getBalance(input.wallet)) : balance;
        if (!Number.isSafeInteger(cash) || cash < (input.callValue || 0) + expectedBurn)
          throw new Error('Insufficient balance for the estimated network cost.');
        input.beforeContractSign?.();
        const signed = await input.tronWeb.trx.sign(built.transaction, input.privateKey);
        if (estimateSignedTransactionBandwidth(built.transaction, signed) !== expectedBandwidth)
          throw new Error('Signed transaction Bandwidth differs from the estimate.');
        if (Number(signed.raw_data.fee_limit) !== feeLimit) throw new Error('Transaction fee limit mismatch');
        await beforeBroadcast(String(signed.txID), signed);
        await input.beforeBroadcast?.(String(signed.txID), signed);
        const receipt = await input.tronWeb.trx.sendRawTransaction(signed);
        if (!receipt.result) throw new Error('Transaction broadcast requires reconciliation.');
        return { txId: signed.txID };
      },
      confirm: (txId, transaction) => waitForTransferConfirmation(txId, transaction, {
        maxWaitMs: plan.purpose === 'direct_buy' ? 5000 :
          plan.purpose === 'swap' && stage === 'approval' ? 65_000 : undefined,
        requireContractSuccess: true,
      }),
    }).catch(async error => {
      if (error instanceof TransactionFailedError || error instanceof ConfirmationPendingError) throw error;
      const savedTransfer = await getRecordedTransfer(key);
      if (savedTransfer?.identity === stableIdentity || savedTransfer?.identity === legacyIdentity) {
        throw new ConfirmationPendingError(savedTransfer.txId);
      }
      throw error;
    });
    const feeSun = Number((result.receipt as { fee?: number })?.fee || 0);
    saved.stages[stage] = { txId: result.txId, feeSun };
    remainingOperationFee(plan.maxFeeSun, [saved.rentalReservedSun, ...Object.values(saved.stages).map(s => s.feeSun)]);
    await writeOperationLedger(saved);
    // A resumed inner transaction may not have reached the outer journal callback.
    await input.beforeBroadcast?.(result.txId);
    return result.txId;
  } finally {
    setExecutingContract(input.wallet, false);
    try {
      const pending = await getPendingEnergyRentalQuote(approval.purpose, input.wallet);
      await clearUnstartedOperationLedger(input.wallet, approval.purpose, Boolean(pending));
    } catch {
      // If reconciliation state cannot be read, retain the journal and fail closed.
    }
  }
}
