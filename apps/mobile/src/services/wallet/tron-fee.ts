import type { TronWeb } from 'tronweb';

type Simulation = {
  result?: { result?: boolean };
  energy_used?: number;
  transaction?: unknown;
};

export function simulationSucceeded(response: Simulation) {
  const ret = (response.transaction as { ret?: { ret?: string; contractRet?: string }[] } | undefined)?.ret;
  return response.result?.result === true && Array.isArray(ret) && ret.length > 0 &&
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

export async function simulateContractEnergy(input: {
  tronWeb: TronWeb; contractAddress: string; functionSelector: string;
  parameters: { type: string; value: unknown }[];
  ownerAddress: string; callValue: number;
}) {
  try {
    return readSimulatedEnergy(await input.tronWeb.transactionBuilder.triggerConstantContract(
      input.contractAddress, input.functionSelector, { callValue: input.callValue },
      input.parameters as never[], input.ownerAddress,
    ));
  } catch {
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
