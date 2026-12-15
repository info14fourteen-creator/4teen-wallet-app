import type { EnergyResalePurpose, EnergyResaleQuote } from '../energy-resale';
import type { ContractRelayPlan } from './contract-relay-planner';

export type OperationFeeApproval = {
  operationId?: string;
  wallet: string;
  purpose: EnergyResalePurpose;
  feeSun: number;
  maxFeeSun: number;
  burnEstimateSun?: number;
  paymentSun: number;
  paymentBandwidth?: number;
  quote: EnergyResaleQuote | null;
  reuseRentalFromOperationId?: string;
  reuseApprovalFromOperationId?: string;
  maxExecutionBurnSun?: number;
  rentalFallbackSun?: number;
  contractRelayPlan?: ContractRelayPlan;
};

export function rentalFallbackLimit(rentalSun: number, executionBandwidthSun = 0) {
  return Math.floor(money(rentalSun) / 20) + Math.min(2_000_000, money(executionBandwidthSun));
}

export function isValidRentalFallback(value: unknown, rentalSun: number, executionBandwidthSun: number,
  remainingSun: number): value is number | undefined {
  return value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 &&
    Number.isSafeInteger(rentalSun) && rentalSun > 0 && Number.isSafeInteger(executionBandwidthSun) &&
    executionBandwidthSun >= 0 && value <= rentalFallbackLimit(rentalSun, executionBandwidthSun) && value <= remainingSun);
}

function money(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Transaction fee is unavailable. Refresh before approval.');
  return value;
}

export function formatOperationSun(value: number) {
  money(value);
  return (value / 1_000_000).toFixed(6).replace(/\.?0+$/, '') || '0';
}

export function operationFeeBreakdown(plan: OperationFeeApproval) {
  const rentalSun = plan.quote ? money(Number(plan.quote.amountSun)) : 0;
  return {
    rentalSun,
    networkSun: remainingOperationFee(plan.feeSun, [rentalSun]),
    limitSun: money(plan.maxFeeSun),
  };
}

export function operationFeeReview(plan: OperationFeeApproval) {
  const burnEstimateSun = plan.burnEstimateSun ?? (plan.quote ? null : plan.feeSun);
  return {
    rentalTotalSun: plan.quote ? money(plan.feeSun) : null,
    burnEstimateSun: burnEstimateSun === null ? null : money(burnEstimateSun),
  };
}

export function operationFeeRows(plan?: OperationFeeApproval | null, nativeFeeSun?: number | null) {
  const { rentalTotalSun, burnEstimateSun } = plan ? operationFeeReview(plan) : {
    rentalTotalSun: null, burnEstimateSun: nativeFeeSun ?? null,
  };
  const rental = plan?.quote ? money(Number(plan.quote.amountSun)) : null;
  const rentalNetwork = rental === null || rentalTotalSun === null ? 0 : remainingOperationFee(rentalTotalSun, [rental]);
  const capRows = plan && rental !== null && plan.rentalFallbackSun ? [
    { title: 'Maximum extra network fee after rental', fee: money(plan.rentalFallbackSun) },
    { title: 'Maximum total fee', fee: money(plan.maxFeeSun) },
  ] : [];
  return [
    ...(rental === null ? [] : [{ title: 'Resource rental', fee: rental }]),
    ...(rentalNetwork ? [{ title: 'Estimated network fee', fee: rentalNetwork }] : []),
    ...capRows,
    ...(burnEstimateSun === null ? [] : [{ title: plan?.quote ? 'Without rental' : 'Estimated network fee', fee: burnEstimateSun }]),
  ];
}

export function calculateRentalExecutionFloor(input: {
  stages: { estimatedEnergy?: number; energyPriceSun?: number; bandwidthPriceSun?: number }[];
  rentedEnergy: number;
}) {
  let remainingRental = money(input.rentedEnergy);
  let total = 0;
  for (const stage of input.stages) {
    const energy = money(Number(stage.estimatedEnergy || 0));
    const covered = Math.min(energy, remainingRental);
    remainingRental -= covered;
    total += Math.ceil((energy - covered) * money(Number(stage.energyPriceSun || 0)) +
      2000 * money(Number(stage.bandwidthPriceSun || 0)));
  }
  return money(total);
}

export function calculateRentalMaximumSun(input: {
  rentalSun: number;
  paymentSun: number;
  stages: { estimatedEnergy?: number; energyPriceSun?: number; bandwidthPriceSun?: number }[];
}) {
  let maximum = money(input.rentalSun) + money(input.paymentSun);
  for (const stage of input.stages) {
    const energyFee = money(Number(stage.estimatedEnergy || 0)) * money(Number(stage.energyPriceSun || 0));
    maximum += Math.ceil(energyFee * 1.15) + 2000 * money(Number(stage.bandwidthPriceSun || 0));
  }
  return money(maximum);
}

export function calculateOperationFee(input: { burnSun: number; maxFeeSun?: number; rentalSun?: number; paymentSun?: number; residualSun?: number; executionFloorSun?: number }) {
  const burnSun = money(input.burnSun);
  const rental = input.rentalSun === undefined ? null : money(input.rentalSun) + money(input.paymentSun ?? 0);
  if (rental !== null) money(rental);
  const executionFloor = money(input.executionFloorSun ?? 0);
  const maxFeeSun = money(input.maxFeeSun ?? Math.max(burnSun, rental === null ? 0 : rental + executionFloor));
  const residual = money(input.residualSun ?? 0);
  const rent = rental !== null && rental > 0 && rental + residual < burnSun && rental + executionFloor <= maxFeeSun;
  if (!rent && burnSun > maxFeeSun) throw new Error('Transaction fee exceeds its maximum');
  return { feeSun: rent ? rental! : burnSun, maxFeeSun, rent };
}

export function remainingOperationFee(maximum: number, spent: number[]) {
  let remaining = money(maximum);
  for (const value of spent) remaining -= money(value);
  if (remaining < 0) throw new Error('Transaction fee limit exceeded. Reconciliation required.');
  return remaining;
}
