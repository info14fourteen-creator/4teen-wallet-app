import { TronWeb, utils } from 'tronweb';
import { parseRouteAPIResponse, TradePlanner, type Permit2Signature } from '@sun-protocol/universal-router-sdk';
import { signedTransactionBandwidth, simulationSucceeded } from '../wallet/tron-fee.ts';
export { simulationSucceeded } from '../wallet/tron-fee.ts';

type RouteData = Parameters<typeof parseRouteAPIResponse>[0];
export const UNIVERSAL_SWAP_SELECTOR = 'execute(bytes,bytes[],uint256)';
export const MAX_SWAP_BANDWIDTH = 4096;
export const PERMIT2_ADDRESS = 'TTJxU3P8rHycAyFY4kVtGNfmnMH4ezcuM9';
export const TRX_ROUTE_ADDRESS = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';
const WTRX_ADDRESS = 'TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR';
const FOURTEEN_ADDRESS = 'TMLXiCW2ZAkvjmn79ZXa4vdHX5BE3n9x4A';
const SUN_CL_QUOTER = 'TSupQTJWWoVpUqA7KGVYb8dB97n3civwiJ';
const EXACT_INPUT_V4_TYPE = '((address,address,address,uint24,bytes32),bool,uint128,bytes)';
export const PERMIT2_TYPES = {
  PermitDetails: [
    { name: 'token', type: 'address' }, { name: 'amount', type: 'uint160' },
    { name: 'expiration', type: 'uint48' }, { name: 'nonce', type: 'uint48' },
  ],
  PermitSingle: [
    { name: 'details', type: 'PermitDetails' }, { name: 'spender', type: 'address' },
    { name: 'sigDeadline', type: 'uint256' },
  ],
};

export function preparePermit(token: string, amount: string, spender: string, nonce: bigint, deadline: number) {
  const hex = (address: string) => '0x' + TronWeb.address.toHex(address).slice(2);
  if (BigInt(amount) <= 0n || BigInt(amount) >= 2n ** 160n || nonce < 0n || nonce >= 2n ** 48n)
    throw new Error('Invalid Permit2 limits.');
  return {
    domain: { name: 'Permit2', chainId: 728126428, verifyingContract: hex(PERMIT2_ADDRESS) },
    message: {
      details: { token: hex(token), amount, expiration: String(deadline), nonce: String(nonce) },
      spender: hex(spender), sigDeadline: String(deadline),
    },
  };
}

export function buildUniversalCall(route: RouteData, slippage: bigint, deadline: number, permit?: Permit2Signature) {
  const trade = encodeUniversalTrade(route, slippage, permit);
  const callValue = route.tokens[0] === TRX_ROUTE_ADDRESS ? Number(route.amountInRaw) : 0;
  if (!Number.isSafeInteger(callValue)) throw new Error('Invalid swap amount.');
  return { functionSelector: UNIVERSAL_SWAP_SELECTOR, callValue, parameters: [
    { type: 'bytes', value: trade.commands }, { type: 'bytes[]', value: trade.inputs },
    { type: 'uint256', value: String(deadline) },
  ] };
}

type SwapCall = {
  contractAddress: string; functionSelector: string; callValue: number;
  parameters: NonNullable<Parameters<TronWeb['transactionBuilder']['triggerSmartContract']>[3]>;
};

export async function measureSwapBandwidth(tron: TronWeb, owner: string, call: SwapCall, feeLimit: number) {
  const unsigned = await tron.transactionBuilder.triggerSmartContract(call.contractAddress, call.functionSelector,
    { callValue: call.callValue, feeLimit }, call.parameters, owner);
  if (!unsigned.result?.result) throw new Error('Unable to verify transaction Bandwidth.');
  const bandwidth = signedTransactionBandwidth(unsigned.transaction?.raw_data_hex);
  if (bandwidth > MAX_SWAP_BANDWIDTH) throw new Error('Swap exceeds transaction Bandwidth limit.');
  return bandwidth;
}

export async function simulateSwapCall(tron: TronWeb, owner: string, call: {
  contractAddress: string; functionSelector: string; callValue: number;
  parameters: { type: string; value: unknown }[];
}, confirmed = false) {
  const parameter = utils.abi.encodeParams(call.parameters.map(p => p.type),
    call.parameters.map(p => p.type === 'address'
      ? '0x' + TronWeb.address.toHex(String(p.value)).slice(2) : p.value)).replace(/^0x/, '');
  const node = confirmed ? tron.solidityNode : tron.fullNode;
  const path = confirmed ? 'walletsolidity/triggerconstantcontract' : 'wallet/triggerconstantcontract';
  return node.request<{ result?: { result?: boolean; message?: string }; energy_used?: number;
    transaction?: { raw_data_hex?: string; ret?: { ret?: string; contractRet?: string }[] };
    constant_result?: string[] }>(path, {
    owner_address: owner, contract_address: call.contractAddress, function_selector: call.functionSelector,
    parameter, call_value: call.callValue, visible: true,
  }, 'post');
}

export function missingPermitAllowance(response: Awaited<ReturnType<typeof simulateSwapCall>>) {
  const selector = response.constant_result?.[0]?.replace(/^0x/i, '').slice(0, 8).toLowerCase();
  return !simulationSucceeded(response) && (selector === 'd81b2f2e' || selector === 'f96fb071');
}

export function isFourteenTrxPair(from: string, to: string) {
  return (from === FOURTEEN_ADDRESS && to === TRX_ROUTE_ADDRESS) ||
    (from === TRX_ROUTE_ADDRESS && to === FOURTEEN_ADDRESS);
}

// A router API quote can show output for the filled portion of the input.
// The verified CL quoter reverts if the pool cannot consume the exact amount.
export async function verifyFourteenRouteLiquidity(
  tron: TronWeb, owner: string, route: RouteData, slippageBips = 0n,
) {
  const from = route.tokens[0], to = route.tokens.at(-1);
  if (!to || !isFourteenTrxPair(from, to) || route.poolVersions.length !== 1 ||
      route.poolVersions[0] !== 'v4') return false;
  const pool = route.poolKeys[0];
  if (!pool || pool.hooks !== TRX_ROUTE_ADDRESS) return false;
  const input = BigInt(route.amountInRaw);
  if (input <= 0n || input >= 2n ** 127n || slippageBips < 0n || slippageBips >= 10_000n) return false;
  const evm = (address: string) => address === TRX_ROUTE_ADDRESS ? '0x' + '0'.repeat(40)
    : '0x' + TronWeb.address.toHex(address).slice(2);
  const parameter = utils.abi.encodeParams([EXACT_INPUT_V4_TYPE], [[
    [evm(pool.token0), evm(pool.token1), evm(pool.hooks), pool.fee, pool.parameters],
    from === pool.token0, route.amountInRaw, '0x',
  ]]).slice(2);
  const result = await tron.fullNode.request<{
    result?: { result?: boolean }; transaction?: { ret?: { ret?: string; contractRet?: string }[] }; constant_result?: string[];
  }>('wallet/triggerconstantcontract', {
    owner_address: owner, contract_address: SUN_CL_QUOTER,
    function_selector: `quoteExactInputSingle(${EXACT_INPUT_V4_TYPE})`,
    parameter, visible: true,
  }, 'post');
  const encoded = result.constant_result?.[0]?.replace(/^0x/i, '');
  // Constant quoter results omit ret on some TRON nodes. The exact two ABI
  // words distinguish a successful return from a selector-bearing revert.
  if (result.result?.result !== true || (result.transaction?.ret?.length && !simulationSucceeded(result)) ||
      !encoded || !/^[a-f\d]{128}$/i.test(encoded)) return false;
  const output = BigInt('0x' + encoded.slice(0, 64));
  const minimum = BigInt(route.amountOutRaw) * (10_000n - slippageBips) / 10_000n;
  return minimum > 0n && output >= minimum;
}
const validAddress = (value: unknown): value is string => typeof value === 'string' &&
  /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value) && TronWeb.isAddress(value);
const positiveRaw = (value: unknown) => typeof value === 'string' && /^[1-9]\d{0,77}$/.test(value);

export function validateRoute(data: Record<string, unknown>, from: string, to: string, amountRaw: string) {
  const { tokens, symbols, poolVersions, poolFees, poolKeys } = data;
  if (!Array.isArray(tokens) || tokens.length < 2 || tokens.length > 6 ||
      !tokens.every(validAddress) || new Set(tokens).size !== tokens.length ||
      tokens[0] !== from || tokens.at(-1) !== to || data.amountInRaw !== amountRaw ||
      !positiveRaw(data.amountInRaw) || !positiveRaw(data.amountOutRaw) ||
      !Array.isArray(symbols) || symbols.length !== tokens.length ||
      !symbols.every(s => typeof s === 'string' && s.length > 0 && s.length <= 48) ||
      !Array.isArray(poolVersions) || poolVersions.length !== tokens.length - 1 ||
      !poolVersions.every(v => typeof v === 'string') ||
      !Array.isArray(poolFees) || poolFees.length !== tokens.length ||
      !poolFees.every(fee => /^\d{1,8}$/.test(String(fee)) && Number(fee) <= 0xffffff) ||
      !Array.isArray(poolKeys) || poolKeys.length !== poolVersions.length ||
      data.containsUnverifiedHook === true) {
    throw new Error('Invalid SUN.io route.');
  }
  poolVersions.forEach((version, i) => {
    if (version.toLowerCase() === 'wtrx') {
      const pair = [tokens[i], tokens[i + 1]];
      if (!pair.includes(TRX_ROUTE_ADDRESS) || !pair.includes(WTRX_ADDRESS))
        throw new Error('Invalid SUN.io wrap pair.');
    }
    if (version !== 'v4') return;
    const key = poolKeys[i];
    if (!key || !validAddress(key.hooks) || !/^0x[a-f\d]{64}$/i.test(key.parameters) ||
        !Number.isInteger(key.fee) || key.fee < 0 || key.fee > 0xffffff ||
        !([key.token0, key.token1].includes(tokens[i]) && [key.token0, key.token1].includes(tokens[i + 1])) ||
        data.containsUnverifiedHook !== false) throw new Error('Invalid SUN.io V4 pool.');
  });
  return { tokens, symbols, poolVersions, poolFees: poolFees.map(String), poolKeys,
    amountInRaw: data.amountInRaw, amountOutRaw: data.amountOutRaw,
    amountOutMinimumRaw: data.amountOutRaw, containsUnverifiedHook: data.containsUnverifiedHook } as RouteData;
}

export function encodeUniversalTrade(route: RouteData, slippageBips: bigint, permit?: Permit2Signature) {
  if (slippageBips < 0n || slippageBips >= 10000n) throw new Error('Invalid slippage.');
  const trade = parseRouteAPIResponse(route, false, { slippageBips });
  if (trade.minimumAmountOut <= 0n || trade.pools.some(pool => !pool)) throw new Error('Unsupported SUN.io route.');
  const planner = new TradePlanner([trade], false, { permitOptions: { permitEnabled: true, permit } });
  planner.encode();
  if (!planner.inputs.length) throw new Error('Empty SUN.io trade.');
  const from = route.tokens[0], to = route.tokens.at(-1);
  if (to && isFourteenTrxPair(from, to) && route.poolVersions.length === 1 && route.poolVersions[0] === 'v4') {
    const prefix = permit ? '0x0a' : '0x';
    const index = permit ? 1 : 0;
    if (planner.commands.toLowerCase() !== prefix + '1204' || planner.inputs.length !== index + 2)
      throw new Error('Unable to verify exact-fill SUN.io commands.');
    const [actions, inputs] = utils.abi.decodeParams([], ['bytes', 'bytes[]'], planner.inputs[index]);
    if (actions !== '0x0b060e0e' || !Array.isArray(inputs) || inputs.length !== 4)
      throw new Error('Unable to verify exact-fill SUN.io actions.');
    const output = to === TRX_ROUTE_ADDRESS ? '0x' + '0'.repeat(40) : '0x' + TronWeb.address.toHex(to).slice(2);
    const recipient = '0x' + '0'.repeat(39) + '1';
    // Leave no action that can clear input credit: if less than the funded
    // exact input is used, the Vault cannot close with a non-zero delta.
    // Settle the output minimum inside the Vault and deliver to the wallet;
    // do not use a broad router sweep (which can mix residual balances).
    const outputTake = utils.abi.encodeParams(['address', 'address', 'uint256'], [output, recipient, trade.minimumAmountOut]);
    const exactInputPlan = utils.abi.encodeParams(['bytes', 'bytes[]'], ['0x0b060f', [inputs[0], inputs[1], outputTake]]);
    return {
      commands: (prefix + '12') as typeof planner.commands,
      inputs: [...planner.inputs.slice(0, index), exactInputPlan as (typeof planner.inputs)[number]],
      minimumOut: trade.minimumAmountOut,
    };
  }
  return { commands: planner.commands, inputs: planner.inputs, minimumOut: trade.minimumAmountOut };
}

type ResourceStage = { estimatedEnergy: number; estimatedBandwidth: number };
type AvailableResources = {
  energy: number; staked: number; free: number;
};
export function resourceDeficits(stages: ResourceStage[], available: AvailableResources, paymentBandwidth = 0) {
  const needs = stages.map(s => s.estimatedBandwidth);
  function burnBytes(staked: number, free: number) {
    let burned = 0;
    for (const bytes of needs) {
      if (staked >= bytes) staked -= bytes;
      else if (free >= bytes) free -= bytes;
      else burned += bytes;
    }
    return burned;
  }
  const burnBandwidth = burnBytes(available.staked, available.free);
  let { staked, free } = available;
  let paymentBurnBytes = 0;
  if (staked >= paymentBandwidth) staked -= paymentBandwidth;
  else if (free >= paymentBandwidth) free -= paymentBandwidth;
  else paymentBurnBytes = paymentBandwidth;
  let bandwidth = 0;
  // On TRON a transaction uses a single bucket; delegation affects which bucket
  // earlier transactions use. Find the smallest delegation for the full sequence.
  while (burnBytes(staked + bandwidth, free) > 0) bandwidth++;
  const energy = Math.max(0, stages.reduce((sum, s) => sum + s.estimatedEnergy, 0) - available.energy);
  return { energy, bandwidth, burnBandwidth, paymentBurnBytes };
}

export function swapRentalDeficits(stages: ResourceStage[], available: AvailableResources, paymentBandwidth: number) {
  const bare = resourceDeficits(stages, available);
  if (!bare.energy && !bare.bandwidth) return bare;
  const rental = resourceDeficits(stages, available, paymentBandwidth);
  return { ...rental, burnBandwidth: bare.burnBandwidth };
}

const validPricedRoute = (route: { minOutUsd: number; feeSun: number }) =>
  Number.isFinite(route.minOutUsd) && route.minOutUsd > 0 &&
  Number.isSafeInteger(route.feeSun) && route.feeSun >= 0;

export function selectFundedSwapRoute<T extends { minOutUsd: number; feeSun: number }>(
  routes: (T & { minOutRaw?: bigint })[], trxUsd: number, balanceSun: number, callValueSun: number,
  ranking: 'net-usd' | 'token-output' = 'net-usd',
) {
  if (![balanceSun, callValueSun].every(value => Number.isSafeInteger(value) && value >= 0))
    throw new Error('Unable to verify TRX balance.');
  const valid = ranking === 'token-output' ? routes.filter(route =>
    typeof route.minOutRaw === 'bigint' && route.minOutRaw > 0n &&
    Number.isSafeInteger(route.feeSun) && route.feeSun >= 0) : routes.filter(validPricedRoute);
  const totals = valid.map(route => route.feeSun + callValueSun);
  const funded = valid.filter((_, index) => totals[index] <= balanceSun);
  const best = ranking === 'token-output' ? funded.reduce<(typeof funded)[number] | null>((best, route) =>
    !best || route.minOutRaw! > best.minOutRaw! ||
    (route.minOutRaw === best.minOutRaw && route.feeSun < best.feeSun) ? route : best, null)
    : chooseNetRoute(funded, trxUsd);
  return { best, requiredSun: totals.length ? Math.min(...totals) : null };
}

export function chooseNetRoute<T extends { minOutUsd: number; feeSun: number }>(routes: T[], trxUsd: number) {
  if (!Number.isFinite(trxUsd) || trxUsd <= 0) throw new Error('TRX price is unavailable.');
  let best: T | null = null;
  let bestNet = -Infinity;
  for (const route of routes) {
    if (!validPricedRoute(route)) continue;
    const net = route.minOutUsd - route.feeSun / 1e6 * trxUsd;
    if (net > bestNet || (net === bestNet && route.feeSun < best!.feeSun)) {
      best = route;
      bestNet = net;
    }
  }
  return best;
}
