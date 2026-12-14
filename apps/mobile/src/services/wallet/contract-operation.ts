import type { TronWeb } from 'tronweb';
import { rentEnergyForPurpose, getPendingEnergyRentalQuote, verifyDeliveredRental } from '../energy-resale';
import { getRecordedTransfer, runRecordedTransfer } from './recorded-transfer';
import { waitForTransferConfirmation } from './send';
import { getResourceUnitPricing, estimateSignedTransactionBandwidth } from './resources';
import { remainingOperationFee, rentalFallbackLimit, type OperationFeeApproval } from './operation-fee';
import { beginContractRelayExecution, clearUnstartedOperationLedger, isExecutingContract, isSupersededOperation,
  readCompletedOperation, readOperationLedger, renewPaidSwapApproval, renewSwapAfterApproval, setExecutingContract,
  writeOperationLedger } from './operation-ledger';
import { MAX_SWAP_BANDWIDTH, resourceDeficits, simulateSwapCall } from '../swap/universal-route';
import { bandwidthCost, callerEnergyForContract, readContractEnergySponsor, readSimulatedEnergy, simulateContractEnergy } from './tron-fee';
import { ConfirmationPendingError, TransactionFailedError } from './confirmation-poll';
import { withApprovedSigning } from './approved-operation';
import { notifyReceiptBroadcastAcknowledged, recordPaidOperationStoppedBeforeBroadcast } from '../../notice/receipt-monitor-events';

async function readExecutionResources(tronWeb: TronWeb, wallet: string) {
  const resources = await tronWeb.trx.getAccountResources(wallet);
  const available = {
    energyAvailable: Math.max(0, Number(resources.EnergyLimit ?? 0) - Number(resources.EnergyUsed ?? 0)),
    bandwidthFreeAvailable: Math.max(0, Number(resources.freeNetLimit ?? 0) - Number(resources.freeNetUsed ?? 0)),
    bandwidthStakedAvailable: Math.max(0, Number(resources.NetLimit ?? 0) - Number(resources.NetUsed ?? 0)),
  };
  if (!Object.values(available).every(Number.isSafeInteger)) throw new Error('Unable to verify available resources.');
  return available;
}

const RESOURCE_VISIBILITY_RECHECKS = 5;
const RESOURCE_VISIBILITY_DELAY_MS = 1200;

export type PaidSendResume = { operationId: string; orderId: string; paymentTxId: string };

export class SwapEnergyRequoteError extends Error {
  constructor(readonly energyUsed: number, readonly keepPaidRental = false) {
    super(keepPaidRental ? 'The previous swap has a paid rental. Resume it without paying again, or close it if it was not sent.'
      : 'Swap resources changed. Review the updated fee. No rental payment was sent.');
    this.name = 'SwapEnergyRequoteError';
  }
}

export async function executeContractOperation(input: {
  tronWeb: TronWeb; privateKey: string; wallet: string; walletId?: string;
  approval?: OperationFeeApproval; identity: string; stage?: string;
  contractAddress: string; functionSelector: string;
  parameters?: { type: string; value: unknown }[]; callValue?: number;
  swapAfterApproval?: { estimatedEnergy: number; estimatedBandwidth: number };
  refreshSwapParameters?: () => Promise<{ type: string; value: unknown }[]>;
  beforeBroadcast?: (txId: string, signedTransaction?: unknown) => Promise<void>;
  beforeRentalPayment?: () => void;
  beforeContractSign?: () => void;
  rentalMetadata?: { slug: string };
  resumePaidRental?: PaidSendResume;
  onRentalProgress?: Parameters<typeof rentEnergyForPurpose>[0]['onProgress'];
}) {
  const approval = input.approval;
  if (!approval || approval.wallet !== input.wallet) throw new Error('Confirm the transaction fee before sending.');
  const relayPlan = approval.contractRelayPlan;
  let releaseRelay: (() => void) | null = null;
  if (relayPlan) {
    releaseRelay = beginContractRelayExecution(input.wallet, approval.purpose);
    if (!releaseRelay) throw new Error('Another operation is still processing.');
  } else {
    if (isExecutingContract(input.wallet)) throw new Error('Another operation is still processing.');
    setExecutingContract(input.wallet, true, approval.purpose);
  }
  try {
    if (await isSupersededOperation(approval)) throw new Error('This quote was replaced. Reopen the operation.');
    let ledger = await readCompletedOperation(approval) ?? await readOperationLedger(input.wallet, approval.purpose);
    if (approval.reuseRentalFromOperationId && ledger?.approval.operationId !== approval.operationId) {
      if (!approval.quote) throw new Error('Previous rental requires reconciliation.');
      await verifyDeliveredRental(approval.quote);
      ledger = await renewPaidSwapApproval({ wallet: input.wallet, approval, identity: input.identity });
    }
    if (approval.reuseApprovalFromOperationId && ledger?.approval.operationId !== approval.operationId) {
      if (input.stage !== 'swap' || await getPendingEnergyRentalQuote('swap', input.wallet)) {
        throw new Error('Previous operation requires reconciliation.');
      }
      ledger = await renewSwapAfterApproval({ wallet: input.wallet, approval, identity: input.identity });
    }
    if (ledger && (ledger.identity !== input.identity ||
        (approval.purpose === 'swap' && ledger.approval.operationId !== approval.operationId))) {
      throw new Error('Previous operation requires reconciliation.');
    }
    const resume = input.resumePaidRental;
    if (resume && (approval.purpose !== 'send_transfer' || approval.operationId !== resume.operationId ||
        !ledger?.rentalReservedSun || ledger.approval.operationId !== resume.operationId ||
        ledger.approval.quote?.orderId !== resume.orderId || !/^[a-f0-9]{64}$/i.test(resume.paymentTxId))) {
      throw new Error('Previous rental requires reconciliation.');
    }
    if (relayPlan) {
      const plan = relayPlan;
      if (plan.wallet !== input.wallet || plan.kind !== approval.purpose || plan.id !== approval.operationId ||
          input.stage || resume || ledger || await getPendingEnergyRentalQuote(approval.purpose, input.wallet) ||
          await getRecordedTransfer(`operation:${input.wallet}:${approval.purpose}:execute`)) {
        throw new Error('Previous operation requires reconciliation.');
      }
      const exactIntent = plan.kind === 'direct_buy'
        ? JSON.stringify(['buy', input.contractAddress, plan.intent.callValueSun])
        : plan.kind === 'ambassador_registration'
          ? JSON.stringify(['register', '0x' + plan.intent.slugHash])
          : JSON.stringify([plan.kind === 'liquidity_execute' ? 'liquidity' : 'withdraw', input.contractAddress]);
      if (input.identity !== exactIntent || (input.callValue ?? 0) !==
          (plan.kind === 'direct_buy' ? plan.intent.callValueSun : 0)) throw new Error('Transaction changed. Review it again.');
      const { handoffContractOperation } = await import('../swap/relay-client');
      const accepted = await handoffContractOperation({ tron: input.tronWeb, owner: input.wallet, privateKey: input.privateKey, plan });
      throw new ConfirmationPendingError(accepted.txId);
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
        allowIncludedSuccess: approval.purpose === 'swap' && stage === 'approval',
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
        const preparationRevision = await withApprovedSigning(revision => revision);
        let pricing = await getResourceUnitPricing(input.tronWeb);
        const refreshSwapParameters = plan.purpose === 'swap' && stage === 'swap' ? input.refreshSwapParameters : undefined;
        let parameters = refreshSwapParameters ? await refreshSwapParameters() : input.parameters || [];
        const maximum = remainingOperationFee(plan.maxFeeSun, Object.values(saved.stages).map(s => s.feeSun));
        let balance = Number(await input.tronWeb.trx.getBalance(input.wallet));
        // fee_limit also counts delegated Energy; its full TRX equivalent need not
        // be funded when we refuse to submit without the delivered resources.
        const required = (input.callValue || 0) + (plan.quote && !saved.rentalReservedSun
          ? Number(plan.quote.amountSun) + plan.paymentSun : 0);
        if (!Number.isSafeInteger(balance) || balance < required) throw new Error('Insufficient balance for the approved transaction budget.');
        const options = { callValue: input.callValue || 0, feeLimit: maximum };
        const swapExecution = plan.purpose === 'swap' && stage === 'swap';
        let totalEnergy = 0;
        const simulateEnergy = async () => {
          if (plan.purpose !== 'swap') return simulateContractEnergy({ ...input, ownerAddress: input.wallet, parameters, callValue: options.callValue });
          const [simulated, sponsor] = await Promise.all([
            simulateSwapCall(input.tronWeb, input.wallet, {
              contractAddress: input.contractAddress, functionSelector: input.functionSelector,
              callValue: options.callValue, parameters,
            }),
            swapExecution ? readContractEnergySponsor(input.tronWeb, input.wallet, input.contractAddress) : null,
          ]);
          totalEnergy = readSimulatedEnergy(simulated);
          return callerEnergyForContract(totalEnergy, sponsor);
        };
        let energy = await simulateEnergy();
        // Reserve a full byte budget even if the account currently has free Bandwidth.
        const bandwidthBudget = plan.purpose === 'swap' ? MAX_SWAP_BANDWIDTH : 2000;
        const bandwidthReserveSun = Math.ceil(bandwidthBudget * pricing.bandwidthSun);
        const executionCapacitySun = Math.ceil(energy * pricing.energySun) + bandwidthReserveSun;
        const contractFeeLimit = (reservedSun: number) => Math.min(
          remainingOperationFee(maximum, [reservedSun]) - bandwidthReserveSun,
          plan.purpose === 'swap' ? pricing.maxContractFeeSun ?? Infinity : Infinity,
        );
        const buildExecution = async (feeLimit: number) => {
          const built = await input.tronWeb.transactionBuilder.triggerSmartContract(
            input.contractAddress, input.functionSelector,
            { callValue: options.callValue, feeLimit }, parameters as never[], input.wallet,
          );
          if (!built.transaction || !built.result?.result) throw new Error('Unable to build transaction.');
          const bytes = estimateSignedTransactionBandwidth(built.transaction);
          if (bytes > bandwidthBudget) throw new Error('Transaction bandwidth exceeds the approved budget.');
          return { transaction: built.transaction, bytes };
        };
        const pending = await getPendingEnergyRentalQuote(plan.purpose, input.wallet);
        if (pending && pending.orderId !== plan.quote?.orderId) throw new Error('Previous rental requires reconciliation.');
        let verifiedPaymentTxId: string | undefined;
        const firstApproval = plan.purpose === 'swap' && stage === 'approval';
        const canStartRental = Object.keys(saved.stages).length === 0 ||
          (stage === 'swap' && !!plan.reuseApprovalFromOperationId && !!saved.stages.approval);
        const toAvailable = (live: Awaited<ReturnType<typeof readExecutionResources>>) => ({
          energy: live.energyAvailable, free: live.bandwidthFreeAvailable, staked: live.bandwidthStakedAvailable,
        });
        const approvalStages = (bytes: number) => {
          const next = input.swapAfterApproval;
          if (!next || !Number.isSafeInteger(next.estimatedEnergy) || next.estimatedEnergy <= 0 ||
              !Number.isSafeInteger(next.estimatedBandwidth) || next.estimatedBandwidth <= 0 ||
              next.estimatedBandwidth > MAX_SWAP_BANDWIDTH) {
            throw new Error('Unable to verify resource coverage for both swap steps.');
          }
          return [{ estimatedEnergy: energy, estimatedBandwidth: bytes }, next];
        };
        if (!saved.rentalReservedSun && plan.quote && canStartRental) {
          const rentalCost = Number(plan.quote.amountSun) + plan.paymentSun;
          if (rentalCost + executionCapacitySun > maximum ||
              (plan.purpose === 'swap' && energy * pricing.energySun > (pricing.maxContractFeeSun ?? Infinity))) {
            if (swapExecution) throw new SwapEnergyRequoteError(totalEnergy);
            throw new Error('Approved rental exceeds the transaction budget. Refresh before sending.');
          }
          const [live, { bytes }, payment] = await Promise.all([
            readExecutionResources(input.tronWeb, input.wallet),
            buildExecution(contractFeeLimit(rentalCost)),
            input.tronWeb.transactionBuilder.sendTrx(plan.quote.paymentAddress, Number(plan.quote.amountSun), input.wallet),
          ]);
          const rentedEnergy = Number(plan.quote.energyQuantity);
          const rentedBandwidth = Number(plan.quote.bandwidthQuantity ?? 0);
          if (![rentedEnergy, rentedBandwidth].every(units => Number.isSafeInteger(units) && units >= 0))
            throw new Error('Unable to verify quoted resources.');
          const uncoveredEnergySun = Math.max(0, energy - live.energyAvailable - rentedEnergy) * pricing.energySun;
          if (uncoveredEnergySun > (plan.purpose === 'swap' ? 0 : plan.maxExecutionBurnSun ?? 0)) {
            if (swapExecution) throw new SwapEnergyRequoteError(totalEnergy);
            throw new Error('Energy quote no longer covers the transaction. No rental payment was sent.');
          }
          // Measure both unsigned drafts. The TRX payment can consume the
          // whole quota used to calculate the purchase, before delivery.
          const paymentBytes = estimateSignedTransactionBandwidth(payment);
          if (firstApproval) {
            const available = toAvailable(live);
            // Apply the actual payment debit before adding the delegated resources.
            if (available.staked >= paymentBytes) available.staked -= paymentBytes;
            else if (available.free >= paymentBytes) available.free -= paymentBytes;
            else if (paymentBytes * pricing.bandwidthSun > plan.paymentSun) {
              throw new Error('Bandwidth fee for the rental payment changed. No payment was sent.');
            }
            const needs = resourceDeficits(approvalStages(bytes), {
              ...available, energy: available.energy + rentedEnergy, staked: available.staked + rentedBandwidth,
            });
            if (needs.energy || needs.burnBandwidth) throw new Error('Rental quote no longer covers both swap steps. No payment was sent.');
          }
          let { bandwidthFreeAvailable, bandwidthStakedAvailable } = live;
          if (bandwidthStakedAvailable >= paymentBytes) bandwidthStakedAvailable -= paymentBytes;
          else if (bandwidthFreeAvailable >= paymentBytes) bandwidthFreeAvailable -= paymentBytes;
          if (bandwidthCost(bytes, { bandwidthFreeAvailable, bandwidthStakedAvailable: bandwidthStakedAvailable + rentedBandwidth },
            pricing.bandwidthSun).shortfall) {
            throw new Error('Bandwidth quote no longer covers the transaction. No rental payment was sent.');
          }
          const checkRentalDeadline = input.beforeRentalPayment ?? input.beforeContractSign;
          await withApprovedSigning(() => checkRentalDeadline?.());
          saved.rentalReservedSun = rentalCost;
          await writeOperationLedger(saved);
        }
        if (resume && plan.quote) {
          // This branch is incapable of paying for a lease. Match the broker's
          // delivery against the payment hash the user is resuming, not just the order.
          if (!pending || await verifyDeliveredRental(plan.quote) !== resume.paymentTxId) {
            throw new Error('Previous rental requires reconciliation.');
          }
          verifiedPaymentTxId = resume.paymentTxId;
          energy = await simulateEnergy();
        } else if (saved.rentalReservedSun && plan.quote && canStartRental && !plan.reuseRentalFromOperationId) {
          // Unknown purchase/delivery outcomes stop here; never silently pay and burn.
          const { payment } = await rentEnergyForPurpose({ purpose: plan.purpose, wallet: input.wallet, walletId: input.walletId, quote: plan.quote,
            maxPaymentNetworkFeeSun: plan.paymentSun, metadata: input.rentalMetadata, onProgress: input.onRentalProgress,
            beforePaymentSign: input.beforeRentalPayment });
          verifiedPaymentTxId = payment.txId;
          // A long delivery can change contract state, dynamic Energy or swap
          // output. Re-simulate the same calldata and approved minimum before signing.
          if (refreshSwapParameters) parameters = await refreshSwapParameters();
          energy = await simulateEnergy();
        }
        const priorExecutionBurn = Object.values(saved.stages).reduce((sum, s) => sum + s.feeSun, 0);
        const limitSwapFallback = plan.purpose === 'swap' && plan.quote && saved.rentalReservedSun;
        const fallback = limitSwapFallback && plan.quote &&
          Number.isSafeInteger(plan.rentalFallbackSun) && Number(plan.rentalFallbackSun) > 0
          ? Math.max(0, Math.min(Number(plan.rentalFallbackSun), rentalFallbackLimit(Number(plan.quote.amountSun))) - priorExecutionBurn)
          : 0;
        const prepareExecution = async (revision: number) => {
          const feeLimit = contractFeeLimit(saved.rentalReservedSun);
          if (feeLimit < energy * pricing.energySun) {
            if (plan.purpose === 'swap' && stage === 'swap') {
              throw new SwapEnergyRequoteError(totalEnergy, Boolean(saved.rentalReservedSun));
            }
            throw new Error('Remaining transaction budget is insufficient. Reconciliation required.');
          }
          // Don't let a disappearing sponsor turn the full VM execution into an
          // unexpected caller burn. The sponsor is live evidence, not a guarantee.
          const executionFeeLimit = swapExecution && totalEnergy > energy ? energy * pricing.energySun : feeLimit;
          const { transaction, bytes: expectedBandwidth } = await buildExecution(executionFeeLimit);
          let expectedBurn = 0;
          for (let attempt = 0; ; attempt++) {
            let quotas: Awaited<ReturnType<typeof readExecutionResources>>;
            try {
              quotas = await readExecutionResources(input.tronWeb, input.wallet);
            } catch (error) {
              if (!saved.rentalReservedSun || attempt === RESOURCE_VISIBILITY_RECHECKS) throw error;
              await new Promise<void>(resolve => setTimeout(resolve, RESOURCE_VISIBILITY_DELAY_MS));
              continue;
            }
            const energyGap = Math.max(0, energy - quotas.energyAvailable);
            const energyBurn = energyGap * pricing.energySun;
            const bandwidth = bandwidthCost(expectedBandwidth, quotas, pricing.bandwidthSun);
            const bandwidthGap = Math.max(0, expectedBandwidth -
              Math.max(quotas.bandwidthFreeAvailable, quotas.bandwidthStakedAvailable));
            expectedBurn = energyBurn + bandwidth.burnSun;
            const both = firstApproval ? resourceDeficits(approvalStages(expectedBandwidth), toAvailable(quotas)) : null;
            const blockedEnergy = both ? both.energy > 0 : saved.rentalReservedSun && (limitSwapFallback
              ? (energyGap > Math.floor(energy / 20) || energyBurn > fallback)
              : energyBurn > (plan.maxExecutionBurnSun ?? 0));
            const blockedBandwidth = both ? both.burnBandwidth > 0 : saved.rentalReservedSun && bandwidth.shortfall &&
              (!limitSwapFallback || bandwidthGap > Math.floor(expectedBandwidth / 20) || expectedBurn > fallback);
            if (!blockedEnergy && !blockedBandwidth) break;
            // A broker receipt can precede a full-node resource snapshot. Keep
            // the exact paid order; never buy a second lease during this wait.
            if (!saved.rentalReservedSun || attempt === RESOURCE_VISIBILITY_RECHECKS) {
              if (await withApprovedSigning(current => current !== revision)) return null;
              if (plan.quote?.orderId && plan.operationId && verifiedPaymentTxId) {
                await recordPaidOperationStoppedBeforeBroadcast({
                  wallet: input.wallet, purpose: plan.purpose, orderId: plan.quote.orderId,
                  operationId: plan.operationId, paymentTxId: verifiedPaymentTxId,
                }).catch(() => { /* Preserve the original failure if local storage is unavailable. */ });
              }
              if (firstApproval) throw new Error('Resources do not cover both swap steps. Approval was not sent.');
              throw new Error(`Rented ${blockedEnergy ? 'Energy' : 'Bandwidth'} is not ready. The operation has not been sent.`);
            }
            await new Promise<void>(resolve => setTimeout(resolve, RESOURCE_VISIBILITY_DELAY_MS));
          }
          const approvedBurn = plan.maxExecutionBurnSun ?? (!plan.quote ? plan.feeSun : undefined);
          if (approvedBurn !== undefined && (plan.quote || plan.reuseApprovalFromOperationId ? 0 : priorExecutionBurn) + expectedBurn > approvedBurn) {
            throw new Error('Transaction fee changed. Refresh and confirm the new amount.');
          }
          const cash = saved.rentalReservedSun ? Number(await input.tronWeb.trx.getBalance(input.wallet)) : balance;
          if (!Number.isSafeInteger(cash) || cash < (input.callValue || 0) + expectedBurn)
            throw new Error('Insufficient balance for the estimated network cost.');
          return { transaction, expectedBandwidth, feeLimit: executionFeeLimit };
        };
        const signExecution = async () => {
          for (let previousRevision = preparationRevision; ;) {
            const revision = await withApprovedSigning(current => current);
            if (revision !== previousRevision) {
              pricing = await getResourceUnitPricing(input.tronWeb);
              balance = Number(await input.tronWeb.trx.getBalance(input.wallet));
              if (refreshSwapParameters) parameters = await refreshSwapParameters();
              energy = await simulateEnergy();
              previousRevision = revision;
            }
            const prepared = await prepareExecution(revision);
            if (!prepared) continue;
            const { transaction, expectedBandwidth, feeLimit } = prepared;
            const signed = await withApprovedSigning(current => {
              if (revision !== current) return null;
              input.beforeContractSign?.();
              return input.tronWeb.trx.sign(transaction, input.privateKey);
            });
            if (!signed) continue;
            if (estimateSignedTransactionBandwidth(transaction, signed) !== expectedBandwidth)
              throw new Error('Signed transaction Bandwidth differs from the estimate.');
            if (Number(signed.raw_data.fee_limit) !== feeLimit) throw new Error('Transaction fee limit mismatch');
            return signed;
          }
        };
        const signed = await signExecution();
        await beforeBroadcast(String(signed.txID), signed);
        await input.beforeBroadcast?.(String(signed.txID), signed);
        const receipt = await input.tronWeb.trx.sendRawTransaction(signed);
        if (!receipt.result) throw new Error('Transaction broadcast requires reconciliation.');
        notifyReceiptBroadcastAcknowledged(signed.txID);
        return { txId: signed.txID };
      },
      confirm: (txId, transaction) => waitForTransferConfirmation(txId, transaction, {
        maxWaitMs: plan.purpose === 'direct_buy' ? 5000 :
          plan.purpose === 'swap' && stage === 'approval' ? 65_000 : undefined,
        requireContractSuccess: true,
        allowIncludedSuccess: plan.purpose === 'swap' && stage === 'approval',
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
    if (releaseRelay) releaseRelay();
    else {
      setExecutingContract(input.wallet, false);
      try {
        const pending = await getPendingEnergyRentalQuote(approval.purpose, input.wallet);
        await clearUnstartedOperationLedger(input.wallet, approval.purpose, Boolean(pending));
      } catch {
        // If reconciliation state cannot be read, retain the journal and fail closed.
      }
    }
  }
}
