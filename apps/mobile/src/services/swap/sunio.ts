import { TronWeb, utils } from 'tronweb';
import { randomUUID } from 'expo-crypto';

import {
  buildTrongridHeaders,
  FOURTEEN_API_BASE_URL,
  TRONGRID_BASE_URL,
} from '../../config/tron';
import {
  FOURTEEN_CONTRACT,
  FOURTEEN_LOGO,
  getTrxUsdPrice,
  getTokenDetails,
  TRX_LOGO,
  TRX_TOKEN_ID,
  USDT_CONTRACT,
} from '../tron/api';
import {
  getActiveWallet,
  getWalletById,
  getWalletSecret,
  type WalletMeta,
} from '../wallet/storage';
import {
  estimateSignedTransactionBandwidth,
  getResourceUnitPricing,
  type ContractCallResourceEstimate,
} from '../wallet/resources';
import { translateNow } from '../../i18n';
import { SUNIO_UNIVERSAL_ROUTER_ADDRESS as ROUTER } from './disclosure';
import { buildUniversalCall, isFourteenTrxPair, MAX_SWAP_BANDWIDTH, measureSwapBandwidth, missingPermitAllowance, PERMIT2_ADDRESS, PERMIT2_TYPES, preparePermit, resourceDeficits, selectFundedSwapRoute, simulateSwapCall, simulationSucceeded, swapRentalDeficits, validateRoute, verifyFourteenRouteLiquidity } from './universal-route';
import { lockSwapRental, priceSwapRental } from './swap-rental-pricing';
import { detachDeliveredSwapRental, getPendingEnergyRentalQuote, readRecordedRental, releaseAbsentRentalIntent, RentalDeliveryFailedError, RentalDeliveryPendingError, reconcilePaidRental, verifyDeliveredRental, verifySwapRentalCanBeClosed } from '../energy-resale';
import { archiveApprovalOnlySwap, archiveUnsentSwap, clearUnstartedOperationLedger, matchesPaidSwapIntent, readOperationLedger, readRenewablePaidSwap, readSavedSwapIntent, readSwapAfterApproval, reconcileRecordedContract, isExecutingContract } from '../wallet/operation-ledger';
import type { FourteenSwapDraft } from './draft';
import { executeContractOperation, SwapEnergyRequoteError } from '../wallet/contract-operation';
import { getRecordedTransfer } from '../wallet/recorded-transfer';
import { withApprovedSigning, isApprovedOperationActive } from '../wallet/approved-operation';
import { isValidRentalFallback, rentalFallbackLimit, type OperationFeeApproval } from '../wallet/operation-fee';
import { callerEnergyForContract, readContractEnergySponsor, readSimulatedEnergy } from '../wallet/tron-fee';
import { firstUsableRoutes, highestIndicativeOutput } from './indicative-quote';
import { ConfirmationPendingError, pollTransactionReceipt, TransactionFailedError } from '../wallet/confirmation-poll';
import { getSwapSubmissionErrorKey, isSwapSubmissionActive, SwapSubmissionPendingError } from './submission';

const TRX_CONTRACT = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';
const USDT_LOGO = 'https://s2.coinmarketcap.com/static/img/coins/64x64/825.png';
const ROUTER_URL = 'https://open.sun.io/apiv2/quote/swap/routerUniversal';
// SUN's own SDK uses this mirror when the documented host is unavailable.
const ROUTER_MIRROR = 'https://rot.endjgfsv.link/swap/routerUniversal';

const DEFAULT_SLIPPAGE_BPS = 300;
const DEFAULT_DEADLINE_SECONDS = 60 * 5;
const TRON_DERIVATION_PATH = "m/44'/195'/0'/0/0";
const REVIEW_TTL_MS = 60_000;
const MIN_FOURTEEN_SWAP_REMAINDER_RAW = 1n;

const TRC20_ABI = [
  {
    constant: true,
    inputs: [
      { name: '_owner', type: 'address' },
      { name: '_spender', type: 'address' },
    ],
    name: 'allowance',
    outputs: [{ name: 'remaining', type: 'uint256' }],
    payable: false,
    stateMutability: 'view',
    type: 'function',
  },
  {
    constant: false,
    inputs: [
      { name: '_spender', type: 'address' },
      { name: '_value', type: 'uint256' },
    ],
    name: 'approve',
    outputs: [{ name: 'success', type: 'bool' }],
    payable: false,
    stateMutability: 'nonpayable',
    type: 'function',
  },
];


export type SwapTargetToken = 'TRX' | 'USDT';

export type SwapTokenMeta = {
  amountRaw?: string;
  tokenId: string;
  name?: string;
  symbol: string;
  logo?: string;
  address: string;
  decimals: number;
  isNative?: boolean;
  balanceFormatted?: string;
  balance?: number;
  valueDisplay?: string;
  valueInUsd?: number;
};

export type SunioRoute = {
  id: string;
  provider: 'sunio';
  providerName: string;
  providerLogo: string;
  fromTokenId: string;
  fromTokenSymbol: string;
  toTokenId: string;
  toTokenSymbol: string;
  toTokenDecimals: number;
  path: string[];
  symbols: string[];
  via: string[];
  poolVersion: string[];
  apiRoute: ReturnType<typeof validateRoute>;
  outUsd: number;
  expectedOut: number;
  expectedOutRaw: string;
  routeLabel: string;
  executionLabel: string;
  impactLabel: string;
  isExecutable: boolean;
};

export type FourteenSwapTokenMeta = {
  symbol: string;
  logo: string;
  address: string;
};

export type FourteenSwapReview = {
  wallet: WalletMeta;
  inputToken: SwapTokenMeta & {
    balanceFormatted: string;
    balance: number;
  };
  outputToken: SwapTokenMeta;
  route: SunioRoute;
  amountIn: string;
  expectedOut: string;
  minReceived: string;
  slippage: string;
  approvalRequired: boolean;
  feeApproval: OperationFeeApproval;
  expiresAt: number;
  provisional: boolean;
  usesPermit: boolean;
  resources: {
    approval: ContractCallResourceEstimate | null;
    swap: ContractCallResourceEstimate | null;
    estimatedBurnSun: number;
  };
};

export type SwapExecutionProgress = {
  step:
    | 'validating'
    | 'checking-allowance'
    | 'approval-required'
    | 'approval-submitted'
    | 'approval-confirmed'
    | 'rental-waiting'
    | 'rental-ready'
    | 'swap-submitting'
    | 'swap-submitted'
    | 'swap-confirmed'
    | 'success';
  message: string;
  txid?: string;
};

export type ExecuteSwapResult = {
  txid: string;
  approvalTxid?: string | null;
};

export const FOURTEEN_SWAP_INPUT = {
  symbol: '4TEEN',
  logo: FOURTEEN_LOGO,
  address: FOURTEEN_CONTRACT,
} satisfies FourteenSwapTokenMeta;

export const FOURTEEN_SWAP_TARGETS: Record<SwapTargetToken, FourteenSwapTokenMeta> = {
  TRX: {
    symbol: 'TRX',
    logo: TRX_LOGO,
    address: TRX_CONTRACT,
  },
  USDT: {
    symbol: 'USDT',
    logo: USDT_LOGO,
    address: USDT_CONTRACT,
  },
};

function isNativeSwapToken(token: Pick<SwapTokenMeta, 'tokenId' | 'address' | 'isNative'>) {
  if (token.isNative) return true;
  const tokenId = String(token.tokenId || '').trim().toLowerCase();
  const address = String(token.address || '').trim();
  return tokenId === TRX_TOKEN_ID || address === TRX_CONTRACT;
}

function normalizeSwapTokenMeta(token: SwapTokenMeta): SwapTokenMeta {
  return {
    ...token,
    tokenId: String(token.tokenId || '').trim(),
    symbol: String(token.symbol || '').trim() || 'TOKEN',
    name: String(token.name || '').trim() || String(token.symbol || '').trim() || 'Token',
    address: isNativeSwapToken(token) ? TRX_CONTRACT : String(token.address || '').trim(),
    decimals: Number.isFinite(token.decimals) ? Number(token.decimals) : 6,
    isNative: isNativeSwapToken(token),
    balanceFormatted: token.balanceFormatted ?? '',
    balance: Number.isFinite(token.balance) ? Number(token.balance) : 0,
    valueDisplay: token.valueDisplay ?? '',
    valueInUsd: Number.isFinite(token.valueInUsd) ? Number(token.valueInUsd) : 0,
  };
}

function getProtectedSwapReserveRaw(token: Pick<SwapTokenMeta, 'tokenId'>) {
  return String(token.tokenId || '').trim() === FOURTEEN_CONTRACT
    ? MIN_FOURTEEN_SWAP_REMAINDER_RAW
    : 0n;
}

function getSwapTokenBalanceRaw(
  token: Pick<SwapTokenMeta, 'amountRaw' | 'balanceFormatted' | 'balance' | 'decimals'>
) {
  if (token.amountRaw && /^\d+$/.test(token.amountRaw)) return BigInt(token.amountRaw);
  const formattedBalance = String(token.balanceFormatted || '').replace(/,/g, '').trim();

  if (formattedBalance) {
    try {
      return normalizeBigIntLike(decimalToRaw(formattedBalance, token.decimals));
    } catch {}
  }

  const numericBalance = Number.isFinite(token.balance) ? Number(token.balance) : 0;
  if (numericBalance <= 0) {
    return 0n;
  }

  return normalizeBigIntLike(decimalToRaw(numericBalance.toFixed(token.decimals), token.decimals));
}

function assertSwapAmountWithinSpendableBalance(
  token: Pick<SwapTokenMeta, 'tokenId' | 'symbol' | 'amountRaw' | 'balanceFormatted' | 'balance' | 'decimals'>,
  amountIn: string
) {
  const balanceRaw = getSwapTokenBalanceRaw(token);
  const reserveRaw = getProtectedSwapReserveRaw(token);
  const spendableRaw = balanceRaw > reserveRaw ? balanceRaw - reserveRaw : 0n;
  const amountInRaw = normalizeBigIntLike(decimalToRaw(amountIn, token.decimals));

  if (amountInRaw <= spendableRaw) {
    return;
  }

  if (String(token.tokenId || '').trim() === FOURTEEN_CONTRACT) {
    throw new Error(translateNow('You must keep at least 0.000001 4TEEN in the wallet.'));
  }

  throw new Error(
    translateNow('Not enough {{token}} balance for this swap.', {
      token: token.symbol || translateNow('token'),
    })
  );
}


function createTronWeb(privateKey?: string) {
  return new TronWeb({
    fullHost: TRONGRID_BASE_URL,
    headers: buildTrongridHeaders(),
    privateKey,
  });
}

function createReadOnlyTronWeb() {
  return new TronWeb({
    fullHost: TRONGRID_BASE_URL,
    headers: buildTrongridHeaders(),
  });
}

function normalizeAddress(value: string) {
  return String(value || '').trim();
}

function isUsableAddress(value: string) {
  return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(normalizeAddress(value));
}

function normalizePrivateKey(value: string) {
  return String(value || '').trim().replace(/^0x/i, '');
}

function isValidPrivateKey(value: string) {
  return /^[0-9a-fA-F]{64}$/.test(normalizePrivateKey(value));
}

function normalizeAmountInput(value: string) {
  return String(value || '')
    .replace(',', '.')
    .trim();
}

function decimalToRaw(amount: string | number, decimals: number) {
  const safe = normalizeAmountInput(String(amount));

  if (!/^\d+(\.\d*)?$/.test(safe)) {
    throw new Error(translateNow('Enter a valid amount.'));
  }

  const [wholePart, fractionPart = ''] = safe.split('.');

  if (fractionPart.length > decimals) {
    throw new Error(
      translateNow('Too many decimal places. Max allowed: {{count}}.', {
        count: String(decimals),
      })
    );
  }

  const paddedFraction = fractionPart.padEnd(decimals, '0');
  const normalized = `${wholePart}${paddedFraction}`.replace(/^0+(?=\d)/, '');

  return normalized || '0';
}

function parseSlippageBps(value: string) {
  const parsed = Number.parseFloat(String(value || ''));

  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_SLIPPAGE_BPS;
  }

  return Math.round(parsed * 100);
}

function rawToDecimalString(raw: string, decimals: number) {
  const safeRaw = String(raw || '0').replace(/\D/g, '') || '0';

  if (decimals <= 0) {
    return safeRaw;
  }

  const padded = safeRaw.padStart(decimals + 1, '0');
  const whole = padded.slice(0, -decimals);
  const fraction = padded.slice(-decimals).replace(/0+$/, '');

  return fraction ? `${whole}.${fraction}` : whole;
}

function normalizeBigIntLike(value: unknown) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return BigInt(Math.trunc(value));

  if (typeof value === 'string') {
    const safe = value.trim();
    return safe ? BigInt(safe) : 0n;
  }

  if (value && typeof (value as { toString: () => string }).toString === 'function') {
    return BigInt((value as { toString: () => string }).toString());
  }

  return 0n;
}


function formatExecutionLabel(value: unknown) {
  const safe = String(value ?? '').trim();
  return safe || 'Live route';
}

function formatImpactLabel(value: unknown) {
  const safe = String(value ?? '').trim();
  return safe ? `${safe}%` : '—';
}

async function getSigningContext(walletId?: string) {
  const wallet = walletId ? await getWalletById(walletId) : await getActiveWallet();

  if (!wallet) {
    throw new Error(translateNow('No active wallet selected.'));
  }

  if (wallet.kind === 'watch-only') {
    throw new Error(
      translateNow('Watch-only wallet cannot sign swap. Switch to a full-access wallet first.')
    );
  }

  const secret = await getWalletSecret(wallet.id);
  let privateKey = normalizePrivateKey(secret?.privateKey || '');

  if (!isValidPrivateKey(privateKey) && secret?.mnemonic) {
    try {
      const derived = TronWeb.fromMnemonic(String(secret.mnemonic).trim(), TRON_DERIVATION_PATH);
      privateKey = normalizePrivateKey(derived?.privateKey || '');
    } catch {}
  }

  if (!isValidPrivateKey(privateKey)) {
    throw new Error(translateNow('Invalid private key provided'));
  }

  return {
    wallet,
    privateKey,
  };
}

function ensureTronWebAddress(tronWeb: TronWeb, address: string) {
  if (!isUsableAddress(address)) return;

  let hex = '';

  try {
    if (typeof tronWeb.address.toHex === 'function') {
      hex = tronWeb.address.toHex(address) || '';
    }
  } catch {}

  try {
    if (typeof tronWeb.setAddress === 'function') {
      tronWeb.setAddress(address);
    }
  } catch {}

  try {
    tronWeb.defaultAddress = {
      ...(tronWeb.defaultAddress || {}),
      base58: address,
      ...(hex ? { hex } : {}),
    };
  } catch {}
}

function prepareTronWebForSigning(tronWeb: TronWeb, owner: string) {
  if (!tronWeb) {
    throw new Error(translateNow('tronWeb is not available'));
  }

  if (!isUsableAddress(owner)) {
    throw new Error(translateNow('Owner address is invalid.'));
  }

  ensureTronWebAddress(tronWeb, owner);

  if (tronWeb?.defaultAddress?.base58 !== owner) {
    throw new Error(translateNow('Wallet connection is not ready. Please try again.'));
  }
}

function extractErrorMessage(error: unknown, fallback = translateNow('Swap failed. Please try again.')) {
  const candidates = [
    error instanceof Error ? error.message : '',
    typeof error === 'string' ? error : '',
    typeof (error as { error?: unknown })?.error === 'string'
      ? String((error as { error?: string }).error)
      : '',
    typeof (error as { data?: unknown })?.data === 'string'
      ? String((error as { data?: string }).data)
      : '',
    typeof (error as { response?: { data?: { message?: unknown } } })?.response?.data?.message ===
    'string'
      ? String((error as { response?: { data?: { message?: string } } }).response?.data?.message)
      : '',
  ]
    .map((item) => String(item || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const text = candidates[0] || fallback;
  const key = getSwapSubmissionErrorKey(text);
  return key ? translateNow(key) : text;
}

function mapApiRouteToRoute(data: Record<string, unknown>, source: SwapTokenMeta, target: SwapTokenMeta, amountRaw: string): SunioRoute {
  const apiRoute = validateRoute(data, source.address, target.address, amountRaw);
  // Encode locally before treating any endpoint-supplied path as executable.
  buildUniversalCall(apiRoute, 0n, 0);
  const path = apiRoute.tokens;
  const poolVersion = apiRoute.poolVersions;
  return {
    id: JSON.stringify([path, poolVersion, apiRoute.poolFees, apiRoute.poolKeys]),
    provider: 'sunio', providerName: 'SUN.io',
    providerLogo: 'https://s2.coinmarketcap.com/static/img/exchanges/64x64/805.png',
    fromTokenId: source.tokenId, fromTokenSymbol: source.symbol,
    toTokenId: target.tokenId, toTokenSymbol: target.symbol, toTokenDecimals: target.decimals,
    path, symbols: apiRoute.symbols, via: apiRoute.symbols.slice(1, -1),
    poolVersion, apiRoute, outUsd: Number(data.outUsd),
    expectedOut: Number(rawToDecimalString(apiRoute.amountOutRaw, target.decimals)),
    expectedOutRaw: apiRoute.amountOutRaw,
    routeLabel: Array.from(new Set(poolVersion.map(v => v.toUpperCase()))).join(' → '),
    executionLabel: formatExecutionLabel(data.fee),
    impactLabel: formatImpactLabel(data.impact), isExecutable: true,
  };
}

async function fetchRouteEndpoint(endpoint: string, params: URLSearchParams, signal?: AbortSignal) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel);
  const timeout = setTimeout(cancel, 3600);
  try {
    const response = await fetch(`${endpoint}?${params}`, { signal: controller.signal });
    if (!response.ok) throw new Error(translateNow('Failed to load swap routes.'));
    const payload = await response.json();
    if (payload?.code === 0 && Array.isArray(payload.data)) return payload.data as Record<string, unknown>[];
    throw new Error(translateNow('Failed to load swap routes.'));
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
  }
}

async function fetchRouteFamily(params: URLSearchParams, source: SwapTokenMeta, target: SwapTokenMeta,
  amountRaw: string, limit: number, signal?: AbortSignal) {
  const remaining = new AbortController();
  const cancel = () => remaining.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel);
  try {
    return await firstUsableRoutes([ROUTER_URL, ROUTER_MIRROR].map(endpoint =>
      () => fetchRouteEndpoint(endpoint, params, remaining.signal)),
      data => collectSwapRoutes(data, source, target, amountRaw, limit));
  } finally {
    remaining.abort();
    signal?.removeEventListener('abort', cancel);
  }
}

function collectSwapRoutes(data: Record<string, unknown>[], source: SwapTokenMeta, target: SwapTokenMeta,
  amountRaw: string, limit: number) {
  return data.slice(0, limit).flatMap(candidate => {
    try {
      return [mapApiRouteToRoute(candidate, source, target, amountRaw)];
    } catch {
      return [];
    }
  });
}

export async function getIndicativeSwapQuote(input: {
  amountIn: string; sourceToken: SwapTokenMeta; targetToken: SwapTokenMeta; signal?: AbortSignal;
}) {
  const source = normalizeSwapTokenMeta(input.sourceToken);
  const target = normalizeSwapTokenMeta(input.targetToken);
  const amountRaw = decimalToRaw(normalizeAmountInput(input.amountIn), source.decimals);
  if (amountRaw === '0' || source.address === target.address ||
      !TronWeb.isAddress(source.address) || !TronWeb.isAddress(target.address)) return null;
  const routes = await fetchRouteFamily(new URLSearchParams({
    fromToken: source.address, toToken: target.address, amountIn: amountRaw,
    typeList: '', maxCost: '3', includeUnverifiedV4Hook: 'false',
  }), source, target, amountRaw, 8, input.signal);
  const eligible = isFourteenTrxPair(source.address, target.address)
    ? await verifyFourteenTrxRoutes(routes, createReadOnlyTronWeb(), TRX_CONTRACT, 50n)
    : routes;
  if (input.signal?.aborted) return null;
  const best = highestIndicativeOutput(eligible);
  return best ? rawToDecimalString(best.expectedOutRaw, target.decimals) : null;
}

async function verifyFourteenTrxRoutes(routes: SunioRoute[], tron: TronWeb, owner: string, slippage: bigint) {
  const direct = routes.filter(route => route.poolVersion.length === 1 && route.poolVersion[0] === 'v4').slice(0, 3);
  const accepted = await Promise.all(direct.map(async route =>
    await verifyFourteenRouteLiquidity(tron, owner, route.apiRoute, slippage).catch(() => false) ? route : null));
  return accepted.filter((route): route is SunioRoute => route !== null);
}

export async function getSwapQuotes(input: {
  amountIn: string; sourceToken: SwapTokenMeta; targetToken: SwapTokenMeta; routeCount?: number;
}) {
  const source = normalizeSwapTokenMeta(input.sourceToken);
  const target = normalizeSwapTokenMeta(input.targetToken);
  const amountRaw = decimalToRaw(normalizeAmountInput(input.amountIn), source.decimals);
  if (amountRaw === '0' || source.address === target.address) return [];
  if (!TronWeb.isAddress(source.address) || !TronWeb.isAddress(target.address)) {
    throw new Error(translateNow('Swap token addresses are missing.'));
  }
  const candidates = await Promise.allSettled([
    { types: '', cost: '3' },
    { types: 'SUNSWAP_V4', cost: '2' },
    { types: 'SUNSWAP_V1,SUNSWAP_V2,SUNSWAP_V3,WTRX', cost: '2' },
    { types: 'SUNSWAP_V1', cost: '1' },
  ].map(({ types, cost }) => fetchRouteFamily(new URLSearchParams({
    fromToken: source.address, toToken: target.address, amountIn: amountRaw,
    typeList: types, maxCost: cost, includeUnverifiedV4Hook: 'false',
  }), source, target, amountRaw, 3)));
  if (candidates.every(result => result.status === 'rejected')) throw new Error(translateNow('Failed to load swap routes.'));
  const routes = new Map<string, SunioRoute>();
  for (const result of candidates) {
    if (result.status !== 'fulfilled') continue;
    for (const route of result.value) {
      if (!routes.has(route.id)) routes.set(route.id, route);
    }
  }
  return [...routes.values()].slice(0, input.routeCount ?? 12);
}

export async function getFourteenSwapQuotes(input: {
  amountIn: string;
  targetToken: SwapTargetToken;
  routeCount?: number;
}) {
  return getSwapQuotes({
    amountIn: input.amountIn,
    sourceToken: {
      tokenId: FOURTEEN_CONTRACT,
      symbol: FOURTEEN_SWAP_INPUT.symbol,
      name: FOURTEEN_SWAP_INPUT.symbol,
      logo: FOURTEEN_SWAP_INPUT.logo,
      address: FOURTEEN_SWAP_INPUT.address,
      decimals: 6,
    },
    targetToken: {
      tokenId: input.targetToken === 'TRX' ? TRX_TOKEN_ID : USDT_CONTRACT,
      symbol: FOURTEEN_SWAP_TARGETS[input.targetToken].symbol,
      name: FOURTEEN_SWAP_TARGETS[input.targetToken].symbol,
      logo: FOURTEEN_SWAP_TARGETS[input.targetToken].logo,
      address: FOURTEEN_SWAP_TARGETS[input.targetToken].address,
      decimals: 6,
      isNative: input.targetToken === 'TRX',
    },
    routeCount: input.routeCount,
  });
}

async function checkAllowance(tronWeb: TronWeb, owner: string, token: SwapTokenMeta, amountIn: string) {
  if (isNativeSwapToken(token)) return { hasEnoughAllowance: true };
  prepareTronWebForSigning(tronWeb, owner);
  const contract = await tronWeb.contract(TRC20_ABI, token.address);
  const allowance = await contract.allowance(owner, PERMIT2_ADDRESS).call({ from: owner });
  return { hasEnoughAllowance: normalizeBigIntLike(allowance) >= BigInt(decimalToRaw(amountIn, token.decimals)) };
}

const approvalCall = (token: SwapTokenMeta, amountRaw: string) => ({
  contractAddress: token.address, functionSelector: 'approve(address,uint256)', callValue: 0,
  parameters: [{ type: 'address', value: PERMIT2_ADDRESS }, { type: 'uint256', value: amountRaw }],
});

async function permitMessage(tronWeb: TronWeb, owner: string, source: string, amountRaw: string, deadline: number, useExisting: boolean) {
  const result = await tronWeb.transactionBuilder.triggerConstantContract(
    PERMIT2_ADDRESS, 'allowance(address,address,address)', {},
    [owner, source, ROUTER].map(value => ({ type: 'address', value })), owner);
  const hex = result.constant_result?.[0];
  if (!simulationSucceeded(result) || !hex || !/^[a-f0-9]{192}$/i.test(hex)) {
    throw new Error('Unable to read Permit2 authorization.');
  }
  const allowance = BigInt('0x' + hex.slice(0, 64));
  const expiration = BigInt('0x' + hex.slice(64, 128));
  if (useExisting && allowance >= BigInt(amountRaw) && expiration >= BigInt(deadline)) return null;
  return preparePermit(source, amountRaw, ROUTER, BigInt('0x' + hex.slice(128)), deadline);
}

function estimateStage(estimatedEnergy: number, estimatedBandwidth: number, options: {
  owner: string; energy: number; bandwidth: number;
  pricing: { energySun: number; bandwidthSun: number };
}): ContractCallResourceEstimate {
  if (!Number.isSafeInteger(estimatedEnergy) || estimatedEnergy <= 0) throw new Error('Unable to simulate swap.');
  return {
    available: { address: options.owner, energyLimit: options.energy, energyUsed: 0,
      bandwidthLimit: options.bandwidth, bandwidthUsed: 0 },
    estimatedEnergy, estimatedBandwidth, energyShortfall: 0, bandwidthShortfall: 0,
    estimatedBurnSun: 0, energyPriceSun: options.pricing.energySun,
    bandwidthPriceSun: options.pricing.bandwidthSun,
    recommendedFeeLimitSun: Math.ceil(estimatedEnergy * options.pricing.energySun),
  };
}

type SwapBudgetRequest = {
  wallet: string;
  calldata: string;
  sizedCalldata: string;
  callValue: number;
  usesPermit: boolean;
  approval: { token: string; amountRaw: string } | null;
  route: { hops: number; includesV4: boolean };
  rental: { energyQuantity: number; amountSun: number } | null;
  packageBudgetSun?: number;
  exactPaymentBandwidth?: boolean;
};

const swapReviewUnavailable = () => new Error(translateNow('Unable to build swap review.'));
const operationRelayEnabled = () => typeof process !== 'undefined' &&
  process.env.EXPO_PUBLIC_WALLET_OPERATION_RELAY === 'true';

function swapCalldata(call: ReturnType<typeof buildUniversalCall>) {
  const selector = TronWeb.sha3(call.functionSelector).slice(2, 10);
  const parameters = utils.abi.encodeParams(call.parameters.map(p => p.type), call.parameters.map(p => p.value));
  return (selector + parameters.slice(2)).toLowerCase();
}

async function requestSwapBudget(request: SwapBudgetRequest, maxFeeLimitSun: number) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`${FOURTEEN_API_BASE_URL}/operation-relay/swap-budget`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(request), signal: controller.signal,
    });
    if (!response.ok) throw swapReviewUnavailable();
    const body: unknown = await response.json();
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw swapReviewUnavailable();
    const data = body as Record<string, unknown>;
    const positive = (value: unknown, upperBound: number): value is number =>
      typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= upperBound;
    const readStage = (energy: unknown, bandwidth: unknown, feeLimitSun: unknown) => {
      if (!positive(energy, Number.MAX_SAFE_INTEGER) || !positive(bandwidth, MAX_SWAP_BANDWIDTH) ||
          !positive(feeLimitSun, maxFeeLimitSun)) throw swapReviewUnavailable();
      return { energy, bandwidth, feeLimitSun };
    };
    const swap = readStage(data.energy, data.bandwidth, data.feeLimitSun);
    const approval = request.approval ? readStage(data.approvalEnergy, data.approvalBandwidth, data.approvalFeeLimitSun) : null;
    if (!approval && (data.approvalEnergy !== null || data.approvalBandwidth !== null || data.approvalFeeLimitSun !== null))
      throw swapReviewUnavailable();
    const paymentBandwidth = positive(data.paymentBandwidth, MAX_SWAP_BANDWIDTH) ? data.paymentBandwidth : null;
    if (request.rental && request.exactPaymentBandwidth && paymentBandwidth === null) throw swapReviewUnavailable();
    return { swap, approval, paymentBandwidth };
  } catch {
    throw swapReviewUnavailable();
  } finally {
    clearTimeout(timeout);
  }
}

export class SavedSwapRentalError extends Error {
  constructor(readonly walletId: string, readonly orderId: string, readonly operationId: string,
      readonly canResume: boolean, readonly rentalExpired = false, readonly signed = false) {
    super('Previous swap has a paid rental.');
  }
}

export class SwapFundingError extends Error {
  constructor(readonly requiredSun: number, readonly balanceSun: number) {
    super(translateNow('Insufficient TRX balance.'));
  }
}

export function usesDurableSwapRelay(plan: OperationFeeApproval) {
  return (operationRelayEnabled() || process.env.EXPO_PUBLIC_WALLET_SWAP_RELAY === 'true') &&
    !plan.reuseRentalFromOperationId && !plan.reuseApprovalFromOperationId;
}

// Only a permit-bearing call needs a previous authorized simulation to fill
// the gap in review. Keep just its Energy for one review window, not the permit.
const permitEnergyMeasurements = new Map<string, { units: number; expiresAt: number }>();
const swapMeasureKey = (wallet: string, amount: string, slippage: bigint, route: SunioRoute) =>
  JSON.stringify([wallet, amount, String(slippage), route.id]);

export async function buildSwapReview(input: {
  amountIn: string; slippage: string; sourceToken: SwapTokenMeta; targetToken: SwapTokenMeta;
  preferredRouteId?: string; walletId?: string;
  paidOrderId?: string;
}): Promise<FourteenSwapReview> {
  const wallet = input.walletId ? await getWalletById(input.walletId) : await getActiveWallet();
  if (!wallet || wallet.kind === 'watch-only') throw new Error(translateNow('No active wallet selected.'));
  const owner = wallet.address;
  if (isSwapSubmissionActive(owner)) throw new SwapSubmissionPendingError();
  if (typeof process !== 'undefined' && await (await import('./relay-client')).getActiveRelaySwap(owner))
    throw new SwapSubmissionPendingError();
  const amountIn = normalizeAmountInput(input.amountIn);
  const source = normalizeSwapTokenMeta(input.sourceToken);
  const target = normalizeSwapTokenMeta(input.targetToken);
  assertSwapAmountWithinSpendableBalance(source, amountIn);
  const amountRaw = decimalToRaw(amountIn, source.decimals);
  const slippage = BigInt(parseSlippageBps(input.slippage));
  if (BigInt(amountRaw) <= 0n || slippage < 0n || slippage > 5000n) throw new Error('Invalid swap amount or slippage.');
  let pending = await getPendingEnergyRentalQuote('swap', owner);
  if (pending && await releaseAbsentRentalIntent('swap', owner, pending)) pending = null;
  if (input.paidOrderId && pending?.orderId !== input.paidOrderId)
    throw new Error(translateNow('Previous operation requires reconciliation.'));
  await clearUnstartedOperationLedger(owner, 'swap', Boolean(pending));
  let paidRental: Awaited<ReturnType<typeof readRenewablePaidSwap>> = null;
  let confirmedApproval: Awaited<ReturnType<typeof readSwapAfterApproval>> = null;
  const existing = await readOperationLedger(owner, 'swap');
  const matchesIntent = (identity: string) => matchesPaidSwapIntent(identity, {
    wallet: owner, source: source.address, targetTokenId: target.tokenId, amount: amountIn, slippage: input.slippage,
  });
  if (existing && (!existing.approval.quote || existing.approval.reuseApprovalFromOperationId) &&
      !existing.rentalReservedSun && !pending) {
    const finalTxId = existing.stages.swap?.txId ?? (await getRecordedTransfer(`operation:${owner}:swap:swap`))?.txId;
    if (finalTxId && matchesIntent(existing.identity)) throw new ConfirmationPendingError(finalTxId);
    if (!matchesIntent(existing.identity) || finalTxId) throw new Error(translateNow('Previous operation requires reconciliation.'));
    if (!existing.stages.approval) {
      await reconcileRecordedContract(owner, 'swap', readSwapReceipt, { stage: 'approval', matchesIntent });
    }
    confirmedApproval = await readSwapAfterApproval(owner);
    if (!confirmedApproval) throw new Error(translateNow('Previous operation requires reconciliation.'));
  } else if (pending || existing) {
    if (!existing?.approval.quote || existing.approval.quote.orderId !== pending?.orderId ||
        !await readRecordedRental(existing.approval.quote)) {
      throw new Error(translateNow('Previous operation requires reconciliation.'));
    }
    const savedRentalError = (canResume: boolean, expired = false, signed = false) =>
      new SavedSwapRentalError(wallet.id, existing.approval.quote!.orderId!, existing.approval.operationId!, canResume, expired, signed);
    const finalTxId = existing.stages.swap?.txId ?? (await getRecordedTransfer(`operation:${owner}:swap:swap`))?.txId;
    if (finalTxId) {
      if (!matchesIntent(existing.identity) && existing.approval.operationId) throw savedRentalError(true, false, true);
      throw new ConfirmationPendingError(finalTxId);
    }
    if (!matchesIntent(existing.identity) && existing.approval.operationId) {
      try {
        await verifyDeliveredRental(existing.approval.quote);
      } catch (error) {
        if (error instanceof RentalDeliveryFailedError && error.status === 'expired') {
          throw savedRentalError(false, true);
        }
      }
      throw savedRentalError(true);
    }
    try {
      await reconcilePaidRental(existing.approval.quote);
    } catch (error) {
      if (error instanceof RentalDeliveryFailedError && error.status === 'expired' && existing.approval.operationId) {
        throw savedRentalError(false, true);
      }
      throw error;
    }
    if (!existing.stages.approval) {
      await reconcileRecordedContract(owner, 'swap', hash => readSwapReceipt(hash), { stage: 'approval', matchesIntent });
    }
    paidRental = await readRenewablePaidSwap(owner);
    if (!paidRental) throw new Error(translateNow('Previous operation requires reconciliation.'));
  }
  const planOnServer = operationRelayEnabled() && !paidRental && !confirmedApproval;
  const tron = createReadOnlyTronWeb();
  const deadline = Math.floor(Date.now() / 1000) + DEFAULT_DEADLINE_SECONDS;
  const [routes, balances, pricing, allowance, trxUsd, trxBalance, sponsor] = await Promise.all([
    getSwapQuotes({ amountIn, sourceToken: source, targetToken: target }),
    tron.trx.getAccountResources(owner), getResourceUnitPricing(tron),
    checkAllowance(createReadOnlyTronWeb(), owner, source, amountIn),
    getTrxUsdPrice(), tron.trx.getBalance(owner), planOnServer ? null : readContractEnergySponsor(tron, owner, ROUTER),
  ]);
  const guardedPair = isFourteenTrxPair(source.address, target.address);
  const eligibleRoutes = guardedPair ? await verifyFourteenTrxRoutes(routes, tron, owner, slippage) : routes;
  if (guardedPair && !eligibleRoutes.length) throw new Error(translateNow('No routes available right now.'));
  // Use the widest fee_limit encoding the network allows, for sizing only.
  // It adds no arbitrary Bandwidth margin and is never signed or broadcast.
  const sizingFeeLimit = pricing.maxContractFeeSun;
  if (sizingFeeLimit === undefined) throw new Error(translateNow('TRON network fees are unavailable. Try again.'));
  const available = {
    energy: Math.max(0, Number(balances.EnergyLimit || 0) - Number(balances.EnergyUsed || 0)),
    staked: Math.max(0, Number(balances.NetLimit || 0) - Number(balances.NetUsed || 0)),
    free: Math.max(0, Number(balances.freeNetLimit || 0) - Number(balances.freeNetUsed || 0)),
  };
  const stageOptions = { ...available, bandwidth: available.free + available.staked, owner, pricing };
  // No signing at review time. For token-in trades, use an existing Permit2
  // allowance for simulation when possible; a fresh permit is signed only after user approval.
  const needsApproval = !allowance.hasEnoughAllowance;
  const legacyApproval = planOnServer || !needsApproval ? null : await (async () => {
    const call = approvalCall(source, amountRaw);
    const [simulated, bandwidth] = await Promise.all([
      simulateSwapCall(tron, owner, call), measureSwapBandwidth(tron, owner, call, sizingFeeLimit),
    ]);
    return estimateStage(readSimulatedEnergy(simulated), bandwidth, stageOptions);
  })();
  if ((paidRental?.stages.approval || confirmedApproval) && needsApproval) {
    throw new Error(translateNow('Previous operation requires reconciliation.'));
  }
  const tokenIn = !isNativeSwapToken(source);
  // Relay confirmation uses a fresh permit for first-use approval; size that same shape in review.
  const permit = tokenIn ? await permitMessage(tron, owner, source.address, amountRaw,
    deadline + Math.ceil(REVIEW_TTL_MS / 1000), !(planOnServer && needsApproval)) : null;
  const previewPermit = permit ? { ...permit.message, signature: ('0x' + '11'.repeat(64) + '1b') as `0x${string}` } : undefined;
  const rentalPrices = new Map<string, ReturnType<typeof priceSwapRental>>();
  const priced = [];
  for (const [key, entry] of permitEnergyMeasurements) {
    if (entry.expiresAt <= Date.now()) permitEnergyMeasurements.delete(key);
  }
  const getPermitEnergy = (route: SunioRoute) => {
    // A fresh token approval changes what must execute before the swap can
    // be simulated again. Don't size an upfront rental from the old sample.
    if (planOnServer || !previewPermit || legacyApproval) return undefined;
    const measured = permitEnergyMeasurements.get(swapMeasureKey(owner, amountRaw, slippage, route));
    return measured && measured.expiresAt > Date.now() ? measured.units : undefined;
  };
  // Bound parallel preview traffic to avoid flooding the chain proxy and rental service.
  // If the last authorized simulation changed this review, stick to routes
  // with a measured cost rather than swapping in another provisional estimate.
  const measuredRoutes = eligibleRoutes.filter(route => getPermitEnergy(route) !== undefined);
  const reviewedRoutes = measuredRoutes.length ? measuredRoutes : eligibleRoutes;
  let missingFirstUseRental = false;
  for (let i = 0; i < reviewedRoutes.length; i += 3) {
    const batch = await Promise.allSettled(reviewedRoutes.slice(i, i + 3).map(async route => {
      const encoded = buildUniversalCall(route.apiRoute, slippage, deadline);
      const call = { ...encoded, contractAddress: ROUTER };
      // For a fresh Permit2 use a same-length placeholder only to build
      // the unsigned transaction. Never simulate or sign that placeholder.
      const sizedCall = previewPermit ? { ...buildUniversalCall(route.apiRoute, slippage, deadline, previewPermit),
        contractAddress: ROUTER } : call;
      let budgetRequest: SwapBudgetRequest | null = null;
      let approval = legacyApproval;
      let swap: ContractCallResourceEstimate;
      let provisional: boolean;
      if (planOnServer) {
        const calldata = swapCalldata(call);
        budgetRequest = { wallet: owner, calldata, sizedCalldata: previewPermit ? swapCalldata(sizedCall) : calldata,
          callValue: call.callValue, usesPermit: Boolean(previewPermit),
          approval: needsApproval ? { token: source.address, amountRaw } : null,
          route: { hops: route.path.length - 1, includesV4: route.poolVersion.includes('v4') }, rental: null };
        const plan = await requestSwapBudget(budgetRequest, sizingFeeLimit);
        const stage = (budget: typeof plan.swap) => ({ ...estimateStage(budget.energy, budget.bandwidth, stageOptions),
          recommendedFeeLimitSun: budget.feeLimitSun });
        swap = stage(plan.swap);
        approval = plan.approval ? stage(plan.approval) : null;
        provisional = Boolean(previewPermit);
      } else {
        const [simulated, bandwidth] = await Promise.all([
          simulateSwapCall(tron, owner, call), measureSwapBandwidth(tron, owner, sizedCall, sizingFeeLimit),
        ]);
        const failed = !simulationSucceeded(simulated);
        if (failed && (!permit || !missingPermitAllowance(simulated))) throw new Error('Unable to simulate swap.');
        const energyWithoutPermit = failed ? Math.max(Number(simulated.energy_used ?? 0),
          (route.poolVersion.includes('v4') ? 270_000 : 115_000) + 45_000 * (route.path.length - 2))
          : readSimulatedEnergy(simulated);
        const measured = getPermitEnergy(route);
        provisional = Boolean(previewPermit) && measured === undefined;
        // An authorized measurement includes Permit2; the preview does not.
        const totalEnergy = measured ?? (energyWithoutPermit + (previewPermit ? 32_000 : 0));
        swap = estimateStage(callerEnergyForContract(totalEnergy, sponsor), bandwidth, stageOptions);
      }
      const stages = approval ? [approval, swap] : [swap];
      const bare = resourceDeficits(stages, available);
      const burnSun = bare.energy * pricing.energySun + bare.burnBandwidth * pricing.bandwidthSun;
      // A paid rental can only be resumed on a fresh review. Never start a
      // second rental, and offer a residual network fee only within the new cap.
      if (paidRental && (bare.energy > Math.floor(stages.reduce((sum, stage) => sum + stage.estimatedEnergy, 0) / 20) ||
          bare.bandwidth > Math.floor(stages.reduce((sum, stage) => sum + stage.estimatedBandwidth, 0) / 20) ||
          burnSun > rentalFallbackLimit(Number(paidRental.approval.quote?.amountSun ?? 0)))) {
        throw new Error(translateNow('The previous rental no longer covers this swap. No new payment was sent.'));
      }
      const required = bare;
      const bandwidthStages = stages.map(stage => stage.estimatedBandwidth);
      const key = `${required.energy}:${bandwidthStages.join(':')}`;
      let rentalPrice = null;
      if (!paidRental && (required.energy || required.bandwidth)) {
        if (!rentalPrices.has(key)) rentalPrices.set(key, priceSwapRental(owner, required.energy, required.bandwidth, bandwidthStages));
        rentalPrice = await rentalPrices.get(key)!;
      }
      const estimatedPaymentSun = (rentalPrice?.paymentBurnBytes ?? 0) * pricing.bandwidthSun;
      if (approval && (required.energy || required.bandwidth) && !rentalPrice) {
        missingFirstUseRental = true;
        throw new Error('Resources do not cover both swap steps. Approval was not sent.');
      }
      const rentalAlternativeSun = rentalPrice ? rentalPrice.amountSun + estimatedPaymentSun : Infinity;
      if (!approval && rentalAlternativeSun >= burnSun) rentalPrice = null;
      const paymentSun = rentalPrice ? estimatedPaymentSun : 0;
      const feeSun = rentalPrice ? rentalPrice.amountSun + paymentSun : burnSun;
      const maxFeeSun = (rentalPrice?.amountSun ?? 0) + paymentSun + stages.reduce((sum, stage) =>
        sum + Math.ceil(stage.estimatedEnergy * pricing.energySun * 1.15) + MAX_SWAP_BANDWIDTH * pricing.bandwidthSun, 0);
      const minOutRaw = BigInt(route.expectedOutRaw) * (10000n - slippage) / 10000n;
      return { route, swap, approval, budgetRequest, provisional, required, burnSun, rentalPrice, rentalAlternativeSun, paymentSun, feeSun, maxFeeSun, minOutRaw,
        minOutUsd: route.outUsd * Number(10000n - slippage) / 10000 };
    }));
    for (const result of batch) if (result.status === 'fulfilled') priced.push(result.value);
  }
  const callValueSun = isNativeSwapToken(source) ? Number(amountRaw) : 0;
  // SUN.io can return zero USD for 4TEEN even when the route has valid output.
  // Compare like with like across all eligible routes without inventing a price.
  const missingFourteenUsd = target.address === FOURTEEN_CONTRACT &&
    (!Number.isFinite(trxUsd) || trxUsd <= 0 || priced.some(route => !(route.minOutUsd > 0 && Number.isFinite(route.minOutUsd))));
  const { best, requiredSun } = selectFundedSwapRoute(priced, trxUsd, trxBalance, callValueSun,
    missingFourteenUsd ? 'token-output' : 'net-usd');
  if (!best) {
    if (paidRental?.approval.operationId && paidRental.approval.quote?.orderId) {
      throw new SavedSwapRentalError(wallet.id, paidRental.approval.quote.orderId, paidRental.approval.operationId, false);
    }
    if (requiredSun !== null && requiredSun > trxBalance) throw new SwapFundingError(requiredSun, trxBalance);
    if (missingFirstUseRental) throw new Error(translateNow('Resources do not cover both swap steps. Approval was not sent.'));
    throw swapReviewUnavailable();
  }
  const now = Date.now();
  const { approval, swap } = best;
  const offer = best.rentalPrice ? await lockSwapRental(owner, best.required.energy, best.required.bandwidth, best.rentalPrice) : null;
  const quote = paidRental?.approval.quote ?? (offer && (approval || Number(offer.amountSun) + best.paymentSun < best.burnSun) ? offer : null);
  const selectedFee = quote && !paidRental ? Number(quote.amountSun) + best.paymentSun : best.burnSun;
  if (selectedFee + callValueSun > trxBalance) throw new SwapFundingError(selectedFee + callValueSun, trxBalance);
  const paidCost = paidRental?.rentalReservedSun ?? 0;
  const rentalSun = Number(quote?.amountSun ?? 0);
  const legacyFallbackSun = rentalFallbackLimit(rentalSun);
  const previouslySpent = Object.values((paidRental ?? confirmedApproval)?.stages ?? {}).reduce((total, stage) => total + stage.feeSun, 0);
  const approvalPlan: OperationFeeApproval = { operationId: randomUUID(), wallet: owner, purpose: 'swap',
    feeSun: selectedFee + paidCost, burnEstimateSun: paidRental ? undefined : best.burnSun,
    maxFeeSun: best.maxFeeSun - (best.rentalPrice?.amountSun ?? 0) - best.paymentSun
      + (quote && !paidRental ? selectedFee : 0) + paidCost + previouslySpent + legacyFallbackSun,
    maxExecutionBurnSun: quote ? undefined : best.burnSun,
    rentalFallbackSun: legacyFallbackSun || undefined,
    paymentSun: paidRental?.approval.paymentSun ?? (quote ? best.paymentSun : 0), quote,
    paymentBandwidth: quote && !paidRental ? best.rentalPrice?.paymentBandwidth : undefined,
    reuseRentalFromOperationId: paidRental?.approval.operationId,
    reuseApprovalFromOperationId: confirmedApproval?.approval.operationId };
  if (quote && typeof process !== 'undefined' && usesDurableSwapRelay(approvalPlan)) {
    // The reserve authorizes only a portion of the existing hard cap; it
    // doesn't add a second Bandwidth charge or increase the reviewed total.
    const stageBandwidthSun = quote.bandwidthQuantity
      ? Math.max(swap.estimatedBandwidth, approval?.estimatedBandwidth ?? 0) * pricing.bandwidthSun : 0;
    const eligibleFallback = Math.min(rentalFallbackLimit(rentalSun, stageBandwidthSun), approvalPlan.maxFeeSun - selectedFee);
    approvalPlan.rentalFallbackSun = eligibleFallback > 0 && await (await import('./relay-client')).rentalFallbackRelayAvailable()
      ? eligibleFallback : undefined;
  }
  if (best.budgetRequest) {
    const packageBudgetSun = approvalPlan.maxFeeSun;
    const rental = quote ? { energyQuantity: quote.energyQuantity, amountSun: Number(quote.amountSun) } : null;
    if (!Number.isSafeInteger(packageBudgetSun) || packageBudgetSun <= 0) throw swapReviewUnavailable();
    // Reuse the original stage sizes and lock; the second call only sets signed fee limits.
    const selected = await requestSwapBudget({ ...best.budgetRequest, rental, packageBudgetSun,
      ...(rental ? { exactPaymentBandwidth: true } : {}) }, sizingFeeLimit);
    if (rental && selected.paymentBandwidth !== null && selected.paymentBandwidth > (approvalPlan.paymentBandwidth ?? 0))
      throw swapReviewUnavailable();
    const bandwidth = selected.swap.bandwidth + (selected.approval?.bandwidth ?? 0) + (approvalPlan.paymentBandwidth ?? 0);
    const contractFeeLimitSun = selected.swap.feeLimitSun + (selected.approval?.feeLimitSun ?? 0);
    const packageSun = (rental?.amountSun ?? 0) + contractFeeLimitSun + bandwidth * pricing.bandwidthSun;
    // A changed preview must not silently increase the requirements of the locked rental.
    if (selected.swap.energy > swap.estimatedEnergy || selected.swap.bandwidth > swap.estimatedBandwidth ||
        (approval && selected.approval && (selected.approval.energy > approval.estimatedEnergy ||
          selected.approval.bandwidth > approval.estimatedBandwidth)) ||
        (rental && contractFeeLimitSun > (available.energy + rental.energyQuantity) * pricing.energySun) ||
        !Number.isSafeInteger(packageSun) || packageSun > packageBudgetSun) throw swapReviewUnavailable();
    // The package ceiling includes Bandwidth reserves and is not consent
    // to burn that amount for Energy. Headroom can use existing resources.
    const noRentalBandwidth = best.required.burnBandwidth * pricing.bandwidthSun;
    swap.recommendedFeeLimitSun = quote || approval ? selected.swap.feeLimitSun :
      Math.min(selected.swap.feeLimitSun, available.energy * pricing.energySun +
        Math.max(0, best.burnSun - noRentalBandwidth));
    if (approval && selected.approval) approval.recommendedFeeLimitSun = selected.approval.feeLimitSun;
  } else if (typeof process !== 'undefined' && usesDurableSwapRelay(approvalPlan) && approval && best.provisional) {
    // The Permit2 swap can't be measured exactly until Approve lands. Reserve
    // Approve first, then use only capacity already covered by the current
    // package and the reviewed ceiling; never buy extra quota for the cap.
    const afterApproval = available.energy + (quote?.energyQuantity ?? 0) - approval.estimatedEnergy;
    const bandwidthBytes = approval.estimatedBandwidth + swap.estimatedBandwidth + (approvalPlan.paymentBandwidth ?? 0);
    const remainderSun = approvalPlan.maxFeeSun - Number(quote?.amountSun ?? 0)
      - approval.recommendedFeeLimitSun - bandwidthBytes * pricing.bandwidthSun;
    const coveredLimit = Math.min(afterApproval * pricing.energySun, sizingFeeLimit, remainderSun);
    swap.recommendedFeeLimitSun = Math.max(swap.recommendedFeeLimitSun, coveredLimit);
  } else if (typeof process !== 'undefined' && usesDurableSwapRelay(approvalPlan) && !approval) {
    // The signed call is measured after confirmation. Show its authorized
    // capacity now; the tighter estimated charge is not the TVM fee limit.
    const bandwidthSun = swap.estimatedBandwidth * pricing.bandwidthSun;
    const withinBudget = approvalPlan.maxFeeSun - (quote ? selectedFee : 0) - bandwidthSun;
    if (quote) {
      // Reuse any surplus already included in the locked order (e.g. minimum
      // package size); this doesn't change the rental amount or authorize burn.
      swap.recommendedFeeLimitSun = Math.min(withinBudget, sizingFeeLimit,
        (available.energy + quote.energyQuantity) * pricing.energySun);
    } else {
      approvalPlan.maxExecutionBurnSun = Math.min(approvalPlan.maxFeeSun, best.rentalAlternativeSun);
      const bandwidthBurn = best.required.burnBandwidth * pricing.bandwidthSun;
      swap.recommendedFeeLimitSun = Math.min(withinBudget, sizingFeeLimit,
        available.energy * pricing.energySun + approvalPlan.maxExecutionBurnSun - bandwidthBurn);
    }
  }
  return {
    wallet, inputToken: { ...source, balanceFormatted: source.balanceFormatted ?? '', balance: source.balance ?? 0 },
    outputToken: target, amountIn, slippage: input.slippage, route: best.route,
    expectedOut: rawToDecimalString(best.route.expectedOutRaw, target.decimals),
    minReceived: rawToDecimalString(best.minOutRaw.toString(), target.decimals),
    approvalRequired: Boolean(approval),
    feeApproval: Object.freeze({ ...approvalPlan, quote: quote ? Object.freeze({ ...quote }) : null }),
    expiresAt: Math.min(now + REVIEW_TTL_MS, (deadline - DEFAULT_DEADLINE_SECONDS) * 1000 + REVIEW_TTL_MS,
      quote && !paidRental ? Date.parse(quote.expiresAt!) : Infinity),
    provisional: best.provisional,
    usesPermit: Boolean(previewPermit),
    resources: { approval, swap, estimatedBurnSun: best.burnSun },
  };
}

export async function buildFourteenSwapReview(input: {
  amountIn: string;
  slippage: string;
  targetToken: SwapTargetToken;
  preferredRouteId?: string;
}): Promise<FourteenSwapReview> {
  return buildSwapReview({
    amountIn: input.amountIn,
    slippage: input.slippage,
    preferredRouteId: input.preferredRouteId,
    sourceToken: {
      tokenId: FOURTEEN_CONTRACT,
      symbol: FOURTEEN_SWAP_INPUT.symbol,
      name: FOURTEEN_SWAP_INPUT.symbol,
      logo: FOURTEEN_SWAP_INPUT.logo,
      address: FOURTEEN_SWAP_INPUT.address,
      decimals: 6,
    },
    targetToken: {
      tokenId: input.targetToken === 'TRX' ? TRX_TOKEN_ID : USDT_CONTRACT,
      symbol: FOURTEEN_SWAP_TARGETS[input.targetToken].symbol,
      name: FOURTEEN_SWAP_TARGETS[input.targetToken].symbol,
      logo: FOURTEEN_SWAP_TARGETS[input.targetToken].logo,
      address: FOURTEEN_SWAP_TARGETS[input.targetToken].address,
      decimals: 6,
      isNative: input.targetToken === 'TRX',
    },
  });
}


export async function executeSwap(input: {
  route: SunioRoute;
  amountIn: string;
  slippage: string;
  sourceToken: SwapTokenMeta;
  walletId?: string;
  feeLimitSun?: number;
  approvalFeeLimitSun?: number;
  swapBandwidth?: number;
  approvalBandwidth?: number;
  swapAfterApproval?: { estimatedEnergy: number; estimatedBandwidth: number };
  feeApproval?: OperationFeeApproval;
  expiresAt: number;
  usesPermit: boolean;
  onProgress?: (progress: SwapExecutionProgress) => void;
}): Promise<ExecuteSwapResult> {
  const sourceToken = normalizeSwapTokenMeta(input.sourceToken);
  const approved = input.feeApproval;
  const plan = approved ? { ...approved, quote: approved.quote ? { ...approved.quote } : null } : undefined;
  assertSwapAmountWithinSpendableBalance(sourceToken, input.amountIn);
  const { wallet, privateKey } = await getSigningContext(input.walletId);
  const owner = wallet.address;
  if (!plan || plan.wallet !== owner || plan.purpose !== 'swap' ||
      !Number.isFinite(input.expiresAt) || input.expiresAt <= Date.now()) {
    throw new Error(translateNow('Transaction fee expired. Refresh before approval.'));
  }
  const amountInRaw = decimalToRaw(input.amountIn, sourceToken.decimals);
  const route = validateRoute({ ...input.route.apiRoute }, sourceToken.address, input.route.path.at(-1) || '', amountInRaw);
  const slippage = BigInt(parseSlippageBps(input.slippage));
  if (slippage < 0n || slippage > 5000n) throw new Error('Invalid slippage.');
  const beforeRentalPayment = () => {
    if (Date.now() >= input.expiresAt) {
      throw new Error(translateNow('Transaction fee expired. Refresh before approval.'));
    }
  };
  let deadline = 0;
  // Limit automatic continuation to the same live job and accepted intent.
  const acceptedUntil = Math.floor(Date.now() / 1000) + 8 * 60;
  const beforeApprovalSign = () => {
    if (Date.now() >= acceptedUntil * 1000 - 15_000) {
      throw new Error(translateNow('Transaction fee expired. Refresh before approval.'));
    }
  };
  const beforeSwapSign = () => {
    if (Date.now() >= deadline * 1000 - 15_000) {
      throw new Error(translateNow('Transaction fee expired. Refresh before approval.'));
    }
  };
  const operationIdentity = JSON.stringify(['swap', owner, sourceToken.address, input.amountIn, input.slippage, input.route]);
  const tronWeb = createTronWeb(privateKey);
  prepareTronWebForSigning(tronWeb, owner);

  const report = (progress: SwapExecutionProgress) => {
    input.onProgress?.(progress);
  };

  try {
    report({
      step: 'validating',
      message: 'Preparing swap...',
    });

    report({
      step: 'checking-allowance',
      message: 'Checking token approval...',
    });

    if (isFourteenTrxPair(route.tokens[0], route.tokens.at(-1)!) &&
        !await verifyFourteenRouteLiquidity(tronWeb, owner, route, slippage).catch(() => false)) {
      throw new Error(translateNow('No routes available right now.'));
    }
    // An accepted or ambiguous handoff never falls through to the old local
    // runner. A recovery of a legacy paid order remains explicit and local.
    if (typeof process !== 'undefined') {
      const { getActiveRelaySwap, relayAvailable, rentalFallbackRelayAvailable, handoffSwap } = await import('./relay-client');
      const active = await getActiveRelaySwap(owner);
      if (active) throw new ConfirmationPendingError(active.txId);
      if (usesDurableSwapRelay(plan)) {
        const fallbackSun = plan.rentalFallbackSun;
        if (!await (fallbackSun === undefined ? relayAvailable() : rentalFallbackRelayAvailable()))
          throw swapReviewUnavailable();
        if (await readOperationLedger(owner, 'swap') || await getPendingEnergyRentalQuote('swap', owner) ||
            await getRecordedTransfer(`operation:${owner}:swap:approval`) ||
            await getRecordedTransfer(`operation:${owner}:swap:swap`))
          throw new Error(translateNow('Previous operation requires reconciliation.'));
        const { prepareRelayEnvelope } = await import('./relay-drafts');
        const { digestStringAsync, CryptoDigestAlgorithm, getRandomBytes } = await import('expo-crypto');
        const pricing = await getResourceUnitPricing(tronWeb);
        const quote = plan.quote;
        const rentalSun = Number(quote?.amountSun ?? 0);
        const executionBandwidthSun = quote?.bandwidthQuantity
          ? Math.max(input.swapBandwidth ?? 0, input.approvalBandwidth ?? 0) * pricing.bandwidthSun : 0;
        const ordinaryBurnSun = plan.maxExecutionBurnSun ?? 0;
        if (fallbackSun !== undefined && (!quote || quote.wallet !== owner || quote.mode !== 'tronix' || quote.purpose !== 'swap' ||
            !Number.isSafeInteger(plan.maxFeeSun) || !Number.isSafeInteger(plan.paymentSun) || plan.paymentSun < 0 ||
            ordinaryBurnSun !== 0 || !isValidRentalFallback(fallbackSun, rentalSun, executionBandwidthSun,
              plan.maxFeeSun - rentalSun - plan.paymentSun - ordinaryBurnSun))) throw swapReviewUnavailable();
        const needed = !isNativeSwapToken(sourceToken) && !(await checkAllowance(tronWeb, owner, sourceToken, input.amountIn)).hasEnoughAllowance;
        if (needed && !input.approvalFeeLimitSun || !input.feeLimitSun || !plan.operationId ||
            (operationRelayEnabled() && needed !== Boolean(input.approvalFeeLimitSun)))
          throw new Error(translateNow('Transaction fee expired. Refresh before approval.'));
        beforeRentalPayment();
        const deadlineSeconds = Math.min(Math.floor(Date.now() / 1000) + DEFAULT_DEADLINE_SECONDS, acceptedUntil);
        const permit = isNativeSwapToken(sourceToken) ? null : await permitMessage(tronWeb, owner, sourceToken.address, amountInRaw,
          deadlineSeconds, !(input.usesPermit || needed));
        if (Boolean(permit) !== input.usesPermit && !needed)
          throw new Error(translateNow('Transaction fee expired. Refresh before approval.'));
        let permitRevision: number | undefined;
        const signedPermit = permit ? { ...permit.message, signature: await withApprovedSigning(revision => {
          beforeRentalPayment();
          permitRevision = revision;
          return tronWeb.trx._signTypedData(permit.domain, PERMIT2_TYPES, permit.message, privateKey) as `0x${string}`;
        }) } : undefined;
        const call = buildUniversalCall(route, slippage, deadlineSeconds, signedPermit);
        let executionFeeLimitSun = input.feeLimitSun;
        if (!needed) {
          let [exact, sponsor, live] = await Promise.all([
            simulateSwapCall(tronWeb, owner, { ...call, contractAddress: ROUTER }),
            readContractEnergySponsor(tronWeb, owner, ROUTER),
            tronWeb.trx.getAccountResources(owner),
          ]);
          if (exact?.result?.result === true && !exact.result.message &&
              exact.transaction?.ret === undefined && exact.constant_result?.length === 1 &&
              /^(?:0x)?$/.test(exact.constant_result[0] ?? 'missing')) {
            // Do not accept a sparse full-node response as proof. Re-simulate
            // the identical signed call; a revert never takes this branch.
            exact = await simulateSwapCall(tronWeb, owner, { ...call, contractAddress: ROUTER }, true);
          }
          const total = readSimulatedEnergy(exact);
          const callerEnergy = callerEnergyForContract(total, sponsor);
          const exactFee = callerEnergy * pricing.energySun;
          const available = {
            energy: Math.max(0, (live?.EnergyLimit ?? 0) - (live?.EnergyUsed ?? 0)),
            staked: Math.max(0, (live?.NetLimit ?? 0) - (live?.NetUsed ?? 0)),
            free: Math.max(0, (live?.freeNetLimit ?? 0) - (live?.freeNetUsed ?? 0)),
          };
          const bandwidth = input.swapBandwidth;
          if (!live || !Object.values(available).every(Number.isSafeInteger) || !bandwidth || !Number.isSafeInteger(exactFee))
            throw new Error('Unable to verify available resources.');
          const stages = [{ estimatedEnergy: callerEnergy, estimatedBandwidth: bandwidth }];
          // The locked offer includes the exact payment amount (and suffix).
          // Draft it unsigned before validating quota/fee; never submit here.
          const paymentBytes = quote ? estimateSignedTransactionBandwidth(
            await tronWeb.transactionBuilder.sendTrx(quote.paymentAddress, Number(quote.amountSun), owner)
          ) : 0;
          if (quote && (!plan.paymentBandwidth || paymentBytes > plan.paymentBandwidth)) throw swapReviewUnavailable();
          const gaps = quote ? swapRentalDeficits(stages, available, paymentBytes) : resourceDeficits(stages, available);
          const liveCostAllowed = quote
            ? gaps.energy <= quote.energyQuantity && gaps.bandwidth <= (quote.bandwidthQuantity ?? 0) &&
              gaps.paymentBurnBytes * pricing.bandwidthSun <= plan.paymentSun
            : gaps.energy * pricing.energySun + gaps.burnBandwidth * pricing.bandwidthSun <= (plan.maxExecutionBurnSun ?? 0);
          if (exactFee > input.feeLimitSun || !liveCostAllowed) {
            throw new SwapEnergyRequoteError(total);
          }
          if (operationRelayEnabled()) {
            // The review reserved headroom for changing execution costs.
            // Keep it only if quota and the approved burn can still back it;
            // the current simulation is a lower bound, not the signed cap.
            const required = [{ estimatedEnergy: Math.ceil(input.feeLimitSun / pricing.energySun),
              estimatedBandwidth: bandwidth }];
            const headroom = quote ? swapRentalDeficits(required, available, paymentBytes)
              : resourceDeficits(required, available);
            const headroomCovered = quote
              ? headroom.energy <= quote.energyQuantity && headroom.bandwidth <= (quote.bandwidthQuantity ?? 0)
                && headroom.paymentBurnBytes * pricing.bandwidthSun <= plan.paymentSun
              : headroom.energy * pricing.energySun + headroom.burnBandwidth * pricing.bandwidthSun
                <= (plan.maxExecutionBurnSun ?? 0);
            if (!headroomCovered) throw new SwapEnergyRequoteError(total);
          } else {
            executionFeeLimitSun = exactFee;
          }
        }
        let signingRevision: number | undefined = permitRevision;
        const signingGate: typeof withApprovedSigning = (action) => withApprovedSigning(revision => {
          beforeRentalPayment();
          signingRevision ??= revision;
          if (signingRevision !== revision) throw new Error(translateNow('Transaction fee expired. Refresh before approval.'));
          return action(revision);
        });
        const envelope = await prepareRelayEnvelope({ id: plan.operationId, tron: tronWeb, owner,
          feeBudgetSun: plan.maxFeeSun, bandwidthPriceSun: pricing.bandwidthSun,
          paymentMaxBandwidth: quote ? plan.paymentBandwidth : undefined,
          expiresAt: deadlineSeconds * 1000, extendExecutionExpiry: true,
          order: quote ? { id: quote.orderId ?? '', paymentAddress: quote.paymentAddress, amountSun: Number(quote.amountSun),
            expiresAt: Date.parse(quote.expiresAt ?? ''), energy: quote.energyQuantity, bandwidth: quote.bandwidthQuantity ?? 0 } : null,
          approval: needed ? { ...approvalCall(sourceToken, amountInRaw), feeLimitSun: input.approvalFeeLimitSun!,
            maxBandwidth: input.approvalBandwidth } : undefined,
          swap: { ...call, contractAddress: ROUTER, feeLimitSun: executionFeeLimitSun, maxBandwidth: input.swapBandwidth },
          verifyFunding: async maximumCostSun => {
            const required = call.callValue + maximumCostSun;
            const available = await tronWeb.trx.getBalance(owner);
            if (!Number.isSafeInteger(required) || !Number.isSafeInteger(available) || available < required)
              throw new SwapFundingError(required, available);
          },
          withApprovedSigning: signingGate, sign: tx => tronWeb.trx.sign(tx, privateKey),
        });
        envelope.burnBudgetSun = plan.maxExecutionBurnSun ?? 0;
        envelope.paymentBurnSun = plan.paymentSun;
        if (fallbackSun !== undefined) {
          envelope.kind = 'swap';
          envelope.rentalFallbackSun = fallbackSun;
        }
        const secret = Array.from(getRandomBytes(32), byte => byte.toString(16).padStart(2, '0')).join('');
        const digest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, secret);
        const ids = [envelope.steps.payment?.txID ?? '-', envelope.steps.approval?.txID ?? '-', envelope.steps.swap.txID];
        const signedOrder = envelope.order;
        const prefix = fallbackSun === undefined ? ['4TEEN Swap Relay v1'] : ['4TEEN Operation Relay v2', 'swap'];
        const message = [...prefix, envelope.id, digest, String(envelope.expiresAt), String(envelope.feeBudgetSun),
          String(envelope.burnBudgetSun), String(envelope.paymentBurnSun),
          ...(signedOrder ? [signedOrder.id, signedOrder.paymentAddress, signedOrder.amountSun,
            signedOrder.expiresAt, signedOrder.energy, signedOrder.bandwidth] : ['-']), ...ids,
          ...(fallbackSun === undefined ? [] : [`rentalFallbackSun:${fallbackSun}`])].join('\n');
        const proof = await signingGate(() => tronWeb.trx.signMessageV2(message, privateKey));
        const job = await handoffSwap(envelope, secret, proof, quote ? { approval: plan, identity: operationIdentity } : undefined);
        throw new ConfirmationPendingError(job.txId);
      }
    }
    let approvalTxid: string | null = null;
    const onRentalProgress = (progress: { step: 'payment-submitted' | 'waiting-energy' | 'energy-ready'; message: string }) => {
      report({ step: progress.step === 'energy-ready' ? 'rental-ready' : 'rental-waiting', message: progress.message });
    };
    if (!isNativeSwapToken(sourceToken)) {
      const [allowance, recorded] = await Promise.all([
        checkAllowance(tronWeb, owner, sourceToken, input.amountIn),
        getRecordedTransfer(`operation:${owner}:swap:approval`),
      ]);
      if (plan.reuseApprovalFromOperationId && !allowance.hasEnoughAllowance) {
        throw new Error('Token allowance changed. Review the swap again.');
      }
      if ((!plan.reuseRentalFromOperationId && !plan.reuseApprovalFromOperationId && recorded) || !allowance.hasEnoughAllowance) {
        if (!input.approvalFeeLimitSun && !recorded) throw new Error('Token allowance changed. Review the swap again.');
        report({ step: 'approval-required', message: 'Approval required before swap.' });
        approvalTxid = await executeContractOperation({ tronWeb, privateKey, wallet: owner, walletId: wallet.id,
          approval: plan, identity: operationIdentity, stage: 'approval', beforeRentalPayment,
          beforeContractSign: beforeApprovalSign, onRentalProgress,
          swapAfterApproval: input.swapAfterApproval,
          beforeBroadcast: async txid => {
            report({ step: 'approval-submitted', message: 'Approval transaction sent.', txid });
          },
          ...approvalCall(sourceToken, amountInRaw) });
      }
    }

    if (approvalTxid) {
      report({
        step: 'approval-confirmed',
        message: 'Approval confirmed.',
        txid: approvalTxid,
      });
    }

    const refreshSwapParameters = async () => {
      // Renew time bounds only, not the user's route, amount, fee cap or minimum.
      deadline = Math.min(Math.floor(Date.now() / 1000) + DEFAULT_DEADLINE_SECONDS, acceptedUntil);
      beforeSwapSign();
      const unsignedPermit = isNativeSwapToken(sourceToken) ? null :
        await permitMessage(tronWeb, owner, sourceToken.address, amountInRaw, deadline, !input.usesPermit);
      if (Boolean(unsignedPermit) !== input.usesPermit) {
        throw new Error(translateNow('Transaction fee expired. Refresh before approval.'));
      }
      const permit = unsignedPermit ? { ...unsignedPermit.message,
        signature: await withApprovedSigning(() => {
          beforeSwapSign();
          return tronWeb.trx._signTypedData(unsignedPermit.domain, PERMIT2_TYPES,
            unsignedPermit.message, privateKey) as `0x${string}`;
        }) } : undefined;
      return buildUniversalCall(route, slippage, deadline, permit).parameters;
    };
    const call = buildUniversalCall(route, slippage, 0);

    report({
      step: 'swap-submitting',
      message: 'Sending swap transaction...',
    });

    const txid = await executeContractOperation({ tronWeb, privateKey, wallet: owner, walletId: wallet.id,
      approval: plan, identity: operationIdentity, stage: 'swap',
      contractAddress: ROUTER, beforeRentalPayment, beforeContractSign: beforeSwapSign,
      functionSelector: call.functionSelector, callValue: call.callValue, refreshSwapParameters, onRentalProgress });

    const normalizedTxid = String(txid || '');

    report({
      step: 'swap-submitted',
      message: 'Swap transaction sent.',
      txid: normalizedTxid,
    });

    report({
      step: 'swap-confirmed',
      message: 'Swap confirmed on-chain.',
      txid: normalizedTxid,
    });

    report({
      step: 'success',
      message: `Swap completed. ${input.route.toTokenSymbol} received.`,
      txid: normalizedTxid,
    });

    return {
      txid: normalizedTxid,
      approvalTxid,
    };
  } catch (error) {
    if (error instanceof SwapEnergyRequoteError) {
      if (input.usesPermit && Number.isSafeInteger(error.energyUsed) && error.energyUsed > 0) {
        permitEnergyMeasurements.set(swapMeasureKey(owner, amountInRaw, slippage, input.route), {
          units: error.energyUsed, expiresAt: Date.now() + REVIEW_TTL_MS,
        });
      }
      throw error;
    }
    if (error instanceof SwapFundingError || error instanceof ConfirmationPendingError || error instanceof TransactionFailedError || error instanceof RentalDeliveryPendingError ||
        error instanceof RentalDeliveryFailedError) throw error;
    throw new Error(extractErrorMessage(error));
  }
}

export async function getActiveSwapWallet(): Promise<WalletMeta | null> {
  return getActiveWallet();
}

export async function recoverPaidRelaySwap(wallet: string, job: import('./relay-client').LocalRelay, paymentTxId: string) {
  const recovery = job.recovery;
  const approval = recovery?.approval;
  if (!recovery || !approval?.quote || approval.wallet !== wallet || approval.operationId !== job.id ||
      approval.quote.orderId !== job.orderId) throw new Error(translateNow('Previous operation requires reconciliation.'));
  const existing = await readOperationLedger(wallet, 'swap');
  if (existing && existing.approval.operationId !== job.id) throw new Error(translateNow('Previous operation requires reconciliation.'));
  const { adoptPaidSwapRental } = await import('../energy-resale');
  await adoptPaidSwapRental(approval.quote, paymentTxId);
  if (!existing) {
    const { writeOperationLedger } = await import('../wallet/operation-ledger');
    await writeOperationLedger({ identity: recovery.identity, intentId: job.id, approval,
      rentalReservedSun: Number(approval.quote.amountSun) + approval.paymentSun, stages: {} });
  }
}

function readSwapReceipt(hash: string) {
  const tron = createReadOnlyTronWeb();
  return pollTransactionReceipt({
    txId: hash, maxWaitMs: 12_000, requireContractSuccess: true,
    read: () => tron.trx.getTransactionInfo(hash),
  });
}

async function readSavedRental(input: SavedSwapRentalError) {
  const wallet = await getWalletById(input.walletId);
  const ledger = wallet && await readOperationLedger(wallet.address, 'swap');
  const quote = ledger?.approval.quote;
  if (!wallet || !ledger || ledger.approval.operationId !== input.operationId || !quote || quote.orderId !== input.orderId) {
    throw new Error(translateNow('Previous operation requires reconciliation.'));
  }
  return { wallet, ledger, quote };
}

export async function restoreSavedSwapDraft(input: SavedSwapRentalError): Promise<FourteenSwapDraft> {
  const { wallet, ledger } = await readSavedRental(input);
  return draftFromSwapIdentity(wallet, ledger.identity);
}

export async function restoreSwapAfterApprovalDraft(walletId: string, expectedOperationId?: string, expectedApprovalTxId?: string): Promise<FourteenSwapDraft> {
  const wallet = await getWalletById(walletId);
  if (!wallet || await getPendingEnergyRentalQuote('swap', wallet.address))
    throw new Error(translateNow('Previous operation requires reconciliation.'));
  const previous = await readOperationLedger(wallet.address, 'swap');
  if (!previous || (expectedOperationId && previous.approval.operationId !== expectedOperationId) ||
      (previous.approval.quote && !previous.approval.reuseApprovalFromOperationId) || previous.rentalReservedSun)
    throw new Error(translateNow('Previous operation requires reconciliation.'));
  if (!previous.stages.approval) {
    await reconcileRecordedContract(wallet.address, 'swap', readSwapReceipt, {
      stage: 'approval', expectedTxId: expectedApprovalTxId, matchesIntent: identity => identity === previous.identity,
    });
  }
  const ledger = await readSwapAfterApproval(wallet.address);
  if (!ledger || ledger.approval.operationId !== previous.approval.operationId ||
      (expectedApprovalTxId && ledger.stages.approval?.txId !== expectedApprovalTxId))
    throw new Error(translateNow('Previous operation requires reconciliation.'));
  return draftFromSwapIdentity(wallet, ledger.identity);
}

async function draftFromSwapIdentity(wallet: WalletMeta, identity: string): Promise<FourteenSwapDraft> {
  const intent = readSavedSwapIntent(identity);
  if (!intent || intent.wallet !== wallet.address) throw new Error(translateNow('Previous operation requires reconciliation.'));
  const read = async (tokenId: string): Promise<SwapTokenMeta> => {
    const token = await getTokenDetails(wallet.address, tokenId, false, wallet.id);
    return { ...token, isNative: tokenId === TRX_TOKEN_ID,
      balance: Number(rawToDecimalString(token.balanceRaw, token.decimals)), valueInUsd: token.balanceValueUsd };
  };
  const [sourceToken, targetToken] = await Promise.all([read(intent.sourceTokenId), read(intent.targetTokenId)]);
  if (normalizeSwapTokenMeta(sourceToken).address !== intent.source) throw new Error(translateNow('Previous operation requires reconciliation.'));
  return { walletId: wallet.id, amountIn: intent.amount, slippage: intent.slippage, sourceToken, targetToken, preferredRouteId: '' };
}

export async function getHistorySwap(walletId: string, orderId: string) {
  const wallet = await getWalletById(walletId);
  const ledger = wallet && await readOperationLedger(wallet.address, 'swap');
  if (!wallet || !ledger?.approval.operationId || ledger.approval.quote?.orderId !== orderId)
    throw new Error(translateNow('Previous operation requires reconciliation.'));
  return new SavedSwapRentalError(wallet.id, orderId, ledger.approval.operationId, true);
}

export async function checkHistorySwapTransaction(walletId: string, txId: string) {
  const wallet = await getWalletById(walletId);
  if (!wallet || !/^[a-f0-9]{64}$/i.test(txId))
    throw new Error(translateNow('Previous operation requires reconciliation.'));
  const receipt = await createReadOnlyTronWeb().solidityNode.request<{
    id?: string; blockNumber?: number; fee?: number; result?: string; receipt?: { result?: string };
  }>('walletsolidity/gettransactioninfobyid', { value: txId }, 'post');
  if (receipt?.id !== txId || !Number.isSafeInteger(receipt.blockNumber)) throw new ConfirmationPendingError(txId);
  const result = receipt.receipt?.result;
  if (receipt.result === 'FAILED' || (result && result !== 'SUCCESS'))
    throw new TransactionFailedError(txId);
  if (result !== 'SUCCESS') throw new ConfirmationPendingError(txId);
  const recorded = await reconcileRecordedContract(wallet.address, 'swap', async () => receipt, { expectedTxId: txId });
  return { txId, wallet, recorded: recorded === txId };
}

export async function closeDeliveredSwapRental(input: SavedSwapRentalError, options?: { explicitCancel?: boolean }) {
  const { wallet, quote } = await readSavedRental(input);
  if (isExecutingContract(wallet.address) || isSwapSubmissionActive(wallet.address)) throw new Error(translateNow('Previous operation requires reconciliation.'));
  // This is only a read-back of the already paid order; no sign, refund or payment.
  await verifySwapRentalCanBeClosed(quote, options);
  await reconcileRecordedContract(wallet.address, 'swap', readSwapReceipt, { stage: 'approval' });
  if (!await archiveUnsentSwap(wallet.address, input.operationId, input.orderId,
      () => detachDeliveredSwapRental(wallet.address, input.orderId))) {
    throw new Error(translateNow('Previous operation requires reconciliation.'));
  }
}

export async function cancelHistorySwap(walletId: string, operationId: string, orderId?: string, approvalTxId?: string) {
  const wallet = await getWalletById(walletId);
  if (!wallet || !operationId) return 'changed';
  if (isSwapSubmissionActive(wallet.address) || isApprovedOperationActive(wallet.address, 'swap')) return 'pending';
  if (orderId) {
    const ledger = await readOperationLedger(wallet.address, 'swap');
    if (ledger?.approval.operationId !== operationId || ledger.approval.quote?.orderId !== orderId) return 'changed';
    if (ledger.stages.swap || await getRecordedTransfer(`operation:${wallet.address}:swap:swap`)) return 'submitted';
    await closeDeliveredSwapRental(new SavedSwapRentalError(wallet.id, orderId, operationId, true), { explicitCancel: true });
    return 'canceled';
  }
  return approvalTxId ? archiveApprovalOnlySwap(wallet.address, operationId, approvalTxId,
    hash => createReadOnlyTronWeb().solidityNode.request(
      'walletsolidity/gettransactioninfobyid', { value: hash }, 'post',
    ), order => detachDeliveredSwapRental(wallet.address, order)) : 'changed';
}

export async function confirmRecordedSwap(input: {
  walletId?: string; sourceToken: SwapTokenMeta; targetToken: SwapTokenMeta; amountIn: string; slippage: string;
}) {
  const wallet = input.walletId ? await getWalletById(input.walletId) : await getActiveWallet();
  if (!wallet) return null;
  const txId = await reconcileRecordedContract(wallet.address, 'swap', readSwapReceipt, {
    matchesIntent: identity => matchesPaidSwapIntent(identity, { wallet: wallet.address,
      source: normalizeSwapTokenMeta(input.sourceToken).address, targetTokenId: normalizeSwapTokenMeta(input.targetToken).tokenId,
      amount: normalizeAmountInput(input.amountIn), slippage: input.slippage,
    }),
  });
  return txId ? { txId, wallet } : null;
}
