import type { TronWeb } from 'tronweb';

type Simulation = {
  result?: { result?: boolean; message?: string };
  energy_used?: number;
  constant_result?: string[];
  transaction?: unknown;
};

export class LiquidityAlreadyRunError extends Error {
  constructor() {
    super('Liquidity has already been triggered today (UTC).');
    this.name = 'LiquidityAlreadyRunError';
  }
}

const revertAlreadyRun = '08c379a0' + '20'.padStart(64, '0') + 'b'.padStart(64, '0') +
  '414c52454144595f52554e'.padEnd(64, '0');

export function simulationSucceeded(response: Simulation) {
  const ret = (response.transaction as { ret?: { ret?: string; contractRet?: string }[] } | undefined)?.ret;
  return response.result?.result === true && !response.result.message && Array.isArray(ret) && ret.length > 0 &&
    ret.every(r => r && (!r.ret || r.ret === 'SUCCESS') && (!r.contractRet || r.contractRet === 'SUCCESS'));
}

export function readSimulatedEnergy(response: Simulation) {
  const total = Number(response.energy_used);
  // TRON includes energy_penalty in energy_used; it is a breakdown, not an extra charge.
  if (!simulationSucceeded(response) || !Number.isSafeInteger(total) || total <= 0) {
    throw new Error('Unable to verify transaction Energy: TRON simulation failed.');
  }
  return total;
}

type EnergySponsor = { callerPercent: number; originLimit: number; originAvailable: number };

export async function readContractEnergySponsor(tron: TronWeb, owner: string, address: string): Promise<EnergySponsor | null> {
  try {
    const contract = await tron.trx.getContract(address);
    if (!contract || tron.address.fromHex(contract.contract_address) !== address) return null;
    const origin = tron.address.fromHex(contract.origin_address);
    const percent = contract.consume_user_resource_percent ?? 0; // TRON omits protobuf zero values.
    const limit = contract.origin_energy_limit;
    if (!origin || origin === owner || !Number.isSafeInteger(percent) || percent < 0 || percent >= 100 ||
        !Number.isSafeInteger(limit) || limit <= 0) return null;
    const quota = await tron.trx.getAccountResources(origin);
    const capacity = quota.EnergyLimit ?? 0, used = quota.EnergyUsed ?? 0;
    if (![capacity, used].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
    return { callerPercent: percent, originLimit: limit, originAvailable: Math.max(0, capacity - used) };
  } catch {
    return null; // No live proof: never assume that somebody else will cover Energy.
  }
}

export function callerEnergyForContract(total: number, sponsor: EnergySponsor | null) {
  if (!sponsor) return total;
  const theoretical = Number(BigInt(total) * BigInt(100 - sponsor.callerPercent) / 100n);
  // Keep a positive fee_limit for the call even if the theoretical user share is zero.
  return Math.max(1, total - Math.min(theoretical, sponsor.originLimit, sponsor.originAvailable));
}

export async function simulateContractEnergy(input: {
  tronWeb: TronWeb; contractAddress: string; functionSelector: string;
  parameters: { type: string; value: unknown }[];
  ownerAddress: string; callValue: number;
}) {
  try {
    const simulated: Simulation = await input.tronWeb.transactionBuilder.triggerConstantContract(
      input.contractAddress, input.functionSelector, { callValue: input.callValue },
      input.parameters as never[], input.ownerAddress,
    );
    if (input.functionSelector === 'bootstrapAndExecute()' &&
        Array.isArray(simulated.constant_result) &&
        simulated.constant_result.some(result => typeof result === 'string' && result.toLowerCase().replace(/^0x/, '') === revertAlreadyRun)) {
      throw new LiquidityAlreadyRunError();
    }
    return readSimulatedEnergy(simulated);
  } catch (error) {
    if (error instanceof LiquidityAlreadyRunError) throw error;
    throw new Error('Unable to verify transaction Energy: TRON simulation failed.');
  }
}

function varintSize(value: number) {
  let size = 1;
  while (value >= 128) { value = Math.floor(value / 128); size++; }
  return size;
}

export function signedTransactionBandwidth(rawDataHex: unknown, signatures?: string[]) {
  if (typeof rawDataHex !== 'string' || !/^(?:[a-f\d]{2})+$/i.test(rawDataHex)) {
    throw new Error('Unable to verify transaction Bandwidth.');
  }
  const rawBytes = rawDataHex.length / 2;
  const signatureBytes = signatures?.length ? signatures.map(hex => hex.length / 2) : [65];
  return 1 + varintSize(rawBytes) + rawBytes + 64 +
    signatureBytes.reduce((total, bytes) => total + 1 + varintSize(bytes) + bytes, 0);
}

export function bandwidthCost(bytes: number, quota: {
  bandwidthFreeAvailable?: number; bandwidthStakedAvailable?: number;
}, unitPrice: number, activation?: { bandwidthRate: number; creationSun: number; bandwidthSun: number }) {
  const staked = quota.bandwidthStakedAvailable ?? 0;
  const free = activation ? 0 : quota.bandwidthFreeAvailable ?? 0;
  const demand = bytes * (activation?.bandwidthRate ?? 1);
  const shortfall = Math.max(staked, free) >= demand ? 0 : demand - staked;
  return { shortfall, burnSun: (activation?.creationSun ?? 0) +
    (shortfall ? (activation?.bandwidthSun ?? bytes * unitPrice) : 0) };
}
