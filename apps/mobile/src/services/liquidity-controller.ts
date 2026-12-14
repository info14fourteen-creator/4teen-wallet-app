import { TronWeb } from 'tronweb';

import { buildTrongridHeaders, TRONGRID_BASE_URL } from '../config/tron';
import { getCachedLanguage, getLanguageLocaleTag, translateNow } from '../i18n';
import { isValidPrivateKey, normalizePrivateKey } from './wallet/import';
import {
  ensureSigningWalletActive,
  getActiveWallet,
  getWalletSecret,
  type WalletMeta,
} from './wallet/storage';
import { getTokenDetails, TRX_TOKEN_ID, trongridFetch } from './tron/api';
import {
  estimateContractCallResources,
  type ContractCallResourceEstimate,
} from './wallet/resources';
import { executeContractOperation } from './wallet/contract-operation';
import type { OperationFeeApproval } from './wallet/operation-fee';
import {
  LIQUIDITY_CONTROLLER_ADDRESS, LIQUIDITY_BOOTSTRAPPER_ADDRESS, LIQUIDITY_JUSTMONEY_EXECUTOR_ADDRESS,
  LIQUIDITY_SUN_V4_EXECUTOR_ADDRESS,
} from '../config/liquidity';
export {
  LIQUIDITY_BOOTSTRAPPER_ADDRESS, LIQUIDITY_CONTRACT_EVENTS_URL, LIQUIDITY_CONTROLLER_CONTRACT_URL,
  LIQUIDITY_BOOTSTRAPPER_CONTRACT_URL, LIQUIDITY_JUSTMONEY_EXECUTOR_CONTRACT_URL, LIQUIDITY_SUN_V4_EXECUTOR_CONTRACT_URL,
} from '../config/liquidity';

const TRON_DERIVATION_PATH = "m/44'/195'/0'/0/0";
const SUN = 1_000_000;
const LIQUIDITY_EVENTS_LIMIT = 10;
const LIQUIDITY_CACHE_TTL_MS = 60 * 1000;
const DEFAULT_EXECUTE_FEE_LIMIT_SUN = 150_000_000;

export const LIQUIDITY_INFO_TITLE = 'How liquidity routing works';
export const LIQUIDITY_INFO_TEXT =
  'Direct 4TEEN buys send 90% of purchase TRX into the FourteenLiquidityReserve. That controller holds the liquidity-side TRX and enforces the release rules on-chain.\n\nEach liquidity route can execute once per UTC day when the controller balance is at least 100 TRX. The released amount is 6.43% of the controller balance, split 50/50 between the JustMoney executor and the SunSwap V4 executor.\n\nThe LiquidityBootstrapper prepares executor token balances from FourteenVault before executing each route independently. Automation may trigger the flow, but the schedule, threshold, percentage, and split are enforced by contracts.';

type TrongridEventsResponse = {
  data?: {
    transaction_id?: string;
    block_timestamp?: number | string;
    result?: Record<string, string | number | undefined>;
  }[];
};

export type LiquidityExecutionEvent = {
  txId: string;
  explorerUrl: string;
  timestamp: number;
  totalTrx: number;
  justMoneyTrx: number;
  sunIoTrx: number;
};

export type LiquidityReceivedEvent = {
  txId: string;
  explorerUrl: string;
  timestamp: number;
  amountTrx: number;
};

export type LiquidityControllerSnapshot = {
  controllerAddress: string;
  bootstrapperAddress: string;
  justMoneyExecutorAddress: string;
  sunV4ExecutorAddress: string;
  executions: LiquidityExecutionEvent[];
  received: LiquidityReceivedEvent[];
  lastExecuteAt: number | null;
  latestReceivedTrx: number | null;
  historyStatus: 'ready' | 'empty' | 'unavailable';
  historyMessage: string;
};

export type LiquidityExecutionReceipt = {
  wallet: WalletMeta;
  txId: string;
  explorerUrl: string;
};

export type LiquidityExecutionReview = {
  wallet: WalletMeta;
  controllerAddress: string;
  bootstrapperAddress: string;
  resources: ContractCallResourceEstimate;
  trxCoverage: {
    trxBalanceSun: number;
    trxBalanceDisplay: string;
    missingTrxSun: number;
    canCoverBurn: boolean;
  };
};

type LiquidityCacheEntry = {
  savedAt: number;
  snapshot: LiquidityControllerSnapshot;
};

const liquidityMemoryCache = new Map<string, LiquidityCacheEntry>();
const liquidityInflight = new Map<string, Promise<LiquidityControllerSnapshot>>();

function createTronWeb(privateKey?: string, address?: string) {
  const tronWeb = new TronWeb({
    fullHost: TRONGRID_BASE_URL,
    headers: buildTrongridHeaders(),
    privateKey,
  });

  if (address) {
    try {
      tronWeb.setAddress(address);
    } catch {}
  }

  return tronWeb;
}


function buildControllerTargetAbi() {
  return [
    {
      constant: true,
      inputs: [],
      name: 'targetA',
      outputs: [{ name: '', type: 'address' }],
      payable: false,
      stateMutability: 'view',
      type: 'function',
    },
    {
      constant: true,
      inputs: [],
      name: 'targetB',
      outputs: [{ name: '', type: 'address' }],
      payable: false,
      stateMutability: 'view',
      type: 'function',
    },
  ];
}

function fromSun(value: unknown) {
  const numeric = Number(value || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return numeric / SUN;
}

function normalizeTimestamp(value: unknown) {
  const numeric = Number(value || 0);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
}

function buildExplorerUrl(txId: string) {
  return txId ? `https://tronscan.org/#/transaction/${txId}` : 'https://tronscan.org/';
}

function extractTxId(result: unknown) {
  if (!result) return '';
  if (typeof result === 'string') return result;

  const candidate = result as {
    txid?: string;
    txID?: string;
    transaction?: string | { txID?: string };
    receipt?: { txID?: string };
    id?: string;
  };

  if (typeof candidate.txid === 'string') return candidate.txid;
  if (typeof candidate.txID === 'string') return candidate.txID;
  if (typeof candidate.transaction === 'string') return candidate.transaction;
  if (typeof candidate.transaction?.txID === 'string') return candidate.transaction.txID;
  if (typeof candidate.receipt?.txID === 'string') return candidate.receipt.txID;
  if (typeof candidate.id === 'string') return candidate.id;

  return '';
}

function formatTrxBalanceDisplay(valueSun: number) {
  const trx = Math.max(0, Number(valueSun || 0)) / SUN;

  return `${trx.toFixed(trx >= 1 ? 3 : 6).replace(/\.?0+$/, '') || '0'} TRX`;
}

async function fetchControllerEvents(eventName: 'LaneExecuted' | 'LegacyTrancheReceived') {
  const response = await trongridFetch<TrongridEventsResponse>(
    `/v1/contracts/${eventName === 'LaneExecuted' ? LIQUIDITY_BOOTSTRAPPER_ADDRESS : LIQUIDITY_CONTROLLER_ADDRESS}/events`,
    {
      event_name: eventName,
      only_confirmed: true,
      limit: LIQUIDITY_EVENTS_LIMIT,
    }
  );

  return Array.isArray(response.data) ? response.data : [];
}

function mapExecutionEvents(events: TrongridEventsResponse['data']): LiquidityExecutionEvent[] {
  const transactions = new Map<string, LiquidityExecutionEvent>();
  for (const event of events || []) {
    const txId = String(event.transaction_id || '').trim();
    const result = event.result || {};
    const lane = Number(result.lane ?? result[0]);
    const amount = fromSun(result.amount ?? result[2]);
    if (!txId || !amount || (lane !== 0 && lane !== 1)) continue;
    const row = transactions.get(txId) ?? {
      txId,
      explorerUrl: buildExplorerUrl(txId),
      timestamp: normalizeTimestamp(event.block_timestamp),
      totalTrx: 0,
      justMoneyTrx: 0,
      sunIoTrx: 0,
    };
    row.totalTrx += amount;
    if (lane === 0) row.justMoneyTrx += amount;
    else row.sunIoTrx += amount;
    transactions.set(txId, row);
  }
  return [...transactions.values()];
}

function mapReceivedEvents(events: TrongridEventsResponse['data']): LiquidityReceivedEvent[] {
  const transactions = new Map<string, LiquidityReceivedEvent>();
  for (const event of events || []) {
    const txId = String(event.transaction_id || '').trim();
    const amount = fromSun(event.result?.amount ?? event.result?.[0]);
    if (!txId || !amount) continue;
    const row = transactions.get(txId) ?? {
      txId,
      explorerUrl: buildExplorerUrl(txId),
      timestamp: normalizeTimestamp(event.block_timestamp),
      amountTrx: 0,
    };
    row.amountTrx += amount;
    transactions.set(txId, row);
  }
  return [...transactions.values()];
}

async function readLiquiditySnapshot() {
  const [executionEvents, receivedEvents] = await Promise.all([
    fetchControllerEvents('LaneExecuted'),
    fetchControllerEvents('LegacyTrancheReceived'),
  ]);

  const executions = mapExecutionEvents(executionEvents);
  const received = mapReceivedEvents(receivedEvents);

  return {
    controllerAddress: LIQUIDITY_CONTROLLER_ADDRESS,
    bootstrapperAddress: LIQUIDITY_BOOTSTRAPPER_ADDRESS,
    justMoneyExecutorAddress: LIQUIDITY_JUSTMONEY_EXECUTOR_ADDRESS,
    sunV4ExecutorAddress: LIQUIDITY_SUN_V4_EXECUTOR_ADDRESS,
    executions,
    received,
    lastExecuteAt: executions[0]?.timestamp || null,
    latestReceivedTrx: received[0]?.amountTrx ?? null,
    historyStatus: executions.length || received.length ? 'ready' : 'empty',
    historyMessage:
      executions.length || received.length
        ? ''
        : translateNow('No controller events found yet.'),
  } satisfies LiquidityControllerSnapshot;
}

export async function loadLiquidityControllerSnapshot(options?: {
  force?: boolean;
}): Promise<LiquidityControllerSnapshot> {
  const cacheKey = 'default';
  const cached = liquidityMemoryCache.get(cacheKey);

  if (!options?.force && cached && Date.now() - cached.savedAt < LIQUIDITY_CACHE_TTL_MS) {
    return cached.snapshot;
  }

  const inflightKey = options?.force ? `${cacheKey}:force` : cacheKey;
  const existing = liquidityInflight.get(inflightKey);

  if (existing) {
    return existing;
  }

  const task = readLiquiditySnapshot()
    .then((snapshot) => {
      liquidityMemoryCache.set(cacheKey, {
        savedAt: Date.now(),
        snapshot,
      });
      return snapshot;
    })
    .catch((error) => {
      const fallback: LiquidityControllerSnapshot = {
        controllerAddress: LIQUIDITY_CONTROLLER_ADDRESS,
        bootstrapperAddress: LIQUIDITY_BOOTSTRAPPER_ADDRESS,
        justMoneyExecutorAddress: LIQUIDITY_JUSTMONEY_EXECUTOR_ADDRESS,
        sunV4ExecutorAddress: LIQUIDITY_SUN_V4_EXECUTOR_ADDRESS,
        executions: [],
        received: [],
        lastExecuteAt: null,
        latestReceivedTrx: null,
        historyStatus: 'unavailable',
        historyMessage:
          error instanceof Error ? error.message : translateNow('Could not load liquidity events.'),
      };
      return fallback;
    })
    .finally(() => {
      liquidityInflight.delete(inflightKey);
    });

  liquidityInflight.set(inflightKey, task);
  return task;
}

export function clearLiquidityControllerCaches(): void {
  liquidityMemoryCache.clear();
  liquidityInflight.clear();
}

async function getSigningWalletContext() {
  const initialWallet = await getActiveWallet();
  const wallet = (await ensureSigningWalletActive()) ?? initialWallet;

  if (!wallet) {
    throw new Error(translateNow('No wallet available for liquidity execution.'));
  }

  if (wallet.kind === 'watch-only') {
    throw new Error(translateNow('Liquidity execution requires a full-access wallet.'));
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
    throw new Error(translateNow('Private key not found for this wallet.'));
  }

  return { wallet, privateKey };
}

export async function executeLiquidityController(options?: {
  feeApproval?: OperationFeeApproval;
  expectedWalletId?: string;
  onRentalProgress?: Parameters<typeof executeContractOperation>[0]['onRentalProgress'];
}): Promise<LiquidityExecutionReceipt> {
  const { wallet, privateKey } = await getSigningWalletContext();
  if (options?.expectedWalletId && wallet.id !== options.expectedWalletId) {
    throw new Error(translateNow('Active wallet changed'));
  }
  const tronWeb = createTronWeb(privateKey, wallet.address);
  const txId = await executeContractOperation({ tronWeb, privateKey, wallet: wallet.address, walletId: wallet.id,
    approval: options?.feeApproval, onRentalProgress: options?.onRentalProgress,
    identity: JSON.stringify(['liquidity', LIQUIDITY_BOOTSTRAPPER_ADDRESS]),
    contractAddress: LIQUIDITY_BOOTSTRAPPER_ADDRESS, functionSelector: 'bootstrapAndExecute()' });

  if (!txId) {
    throw new Error(translateNow('Transaction sent but txid was not returned.'));
  }

  liquidityMemoryCache.delete('default');

  return {
    wallet,
    txId,
    explorerUrl: buildExplorerUrl(txId),
  };
}

export async function estimateLiquidityControllerExecution(): Promise<LiquidityExecutionReview> {
  const { wallet } = await getSigningWalletContext();
  const tronWeb = createTronWeb(undefined, wallet.address);

  const resources = await estimateContractCallResources({
    tronWeb,
    ownerAddress: wallet.address,
    contractAddress: LIQUIDITY_BOOTSTRAPPER_ADDRESS,
    functionSelector: 'bootstrapAndExecute()',
    parameters: [],
    feeLimitSun: DEFAULT_EXECUTE_FEE_LIMIT_SUN,
    maxFeeLimitSun: DEFAULT_EXECUTE_FEE_LIMIT_SUN,
  });

  const trxBalance = await getTokenDetails(wallet.address, TRX_TOKEN_ID, false, wallet.id);
  const trxBalanceSun = Math.max(0, Number(trxBalance.balanceRaw || '0'));

  return {
    wallet,
    controllerAddress: LIQUIDITY_CONTROLLER_ADDRESS,
    bootstrapperAddress: LIQUIDITY_BOOTSTRAPPER_ADDRESS,
    resources,
    trxCoverage: {
      trxBalanceSun,
      trxBalanceDisplay: formatTrxBalanceDisplay(trxBalanceSun),
      missingTrxSun: Math.max(0, resources.estimatedBurnSun - trxBalanceSun),
      canCoverBurn: trxBalanceSun >= resources.estimatedBurnSun,
    },
  };
}

export function formatLiquidityTrx(value: number | null | undefined) {
  const safe = Number(value || 0);

  if (!Number.isFinite(safe) || safe <= 0) {
    return '0.00';
  }

  if (Math.abs(safe) >= 1_000_000_000) {
    return `${(safe / 1_000_000_000).toFixed(2)}b`;
  }

  if (Math.abs(safe) >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(2)}m`;
  }

  if (Math.abs(safe) >= 1_000) {
    return `${(safe / 1_000).toFixed(2)}k`;
  }

  return safe.toFixed(2);
}

export function formatLiquidityDate(timestamp: number | null | undefined) {
  const safe = Number(timestamp || 0);

  if (!Number.isFinite(safe) || safe <= 0) {
    return '—';
  }

  return new Date(safe).toLocaleString(getLanguageLocaleTag(getCachedLanguage()), {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  });
}

export function shortLiquidityTx(txId: string) {
  const value = String(txId || '').trim();
  return value ? `${value.slice(0, 8)}...` : 'View';
}
