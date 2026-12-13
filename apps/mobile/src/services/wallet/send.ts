import { TronWeb } from 'tronweb';

import {
  buildTrongridHeaders,
  TRONGRID_BASE_URL,
} from '../../config/tron';
import {
  FOURTEEN_CONTRACT,
  TRX_TOKEN_ID,
  getTokenDetails,
  type WalletAccountResources,
} from '../tron/api';
import { getWalletPortfolio } from './portfolio';
import {
  getActiveWallet,
  getWalletById,
  getWalletSecret,
  type WalletMeta,
} from './storage';
import {
  clearWalletResourcePricingCache,
  estimateSignedTransactionBandwidth,
  getResourceShortfall,
  getAvailableResource,
  getResourceUnitPricing,
  readLiveResources,
  nativeTransferBandwidthCost,
  normalizeSunAmount,
} from './resources';
import { getDisplayCurrency } from '../../settings/display-currency';
import { formatDisplayCurrency } from '../../ui/currency-format';
import { translateNow } from '../../i18n';
import { executeContractOperation, type PaidSendResume } from './contract-operation';
import type { OperationFeeApproval } from './operation-fee';
import { pollTransactionReceipt } from './confirmation-poll';
import { notifyReceiptBroadcastAcknowledged } from '../../notice/receipt-monitor-events';
import { withApprovedSigning } from './approved-operation';
import type { EnergyResalePurpose } from '../energy-resale';
import { bandwidthCost, simulateContractEnergy } from './tron-fee';
import { assertApprovedTokenSend, type PreparedTokenSend } from './send-planner';

const DEFAULT_TRC20_FEE_LIMIT_SUN = 100_000_000;
const DEFAULT_TRC20_EXECUTION_FEE_LIMIT_SUN = 150_000_000;
const TRON_DERIVATION_PATH = "m/44'/195'/0'/0/0";
const MIN_FOURTEEN_REMAINDER_RAW = '1';

export function clearSendAssetCaches(): void {
  clearWalletResourcePricingCache();
}

export type SendAssetTransferInput = {
  tokenId: string;
  toAddress: string;
  amount: string;
  feeLimitSun?: number;
  expectedWalletAddress?: string;
  expectedWalletId?: string;
  requireResources?: boolean;
  maxNetworkFeeSun?: number;
  feeApproval?: OperationFeeApproval;
  resumePaidRental?: PaidSendResume;
  approvedSigningPurpose?: EnergyResalePurpose;
  beforeApprovedSign?: () => void;
  beforeBroadcast?: (txId: string, signedTransaction?: unknown) => Promise<void>;
};

export type SendAssetTransferResult = {
  txId: string;
  explorerUrl: string;
  receipt: unknown;
};

export type SendAssetTransferEstimate = {
  wallet: WalletMeta;
  requestedTokenId: string;
  token: {
    tokenId: string;
    symbol: string;
    name: string;
    logo: string | null;
    decimals: number;
    amount: string;
    amountRaw: string;
    amountDisplay: string;
    isNative: boolean;
    recommendedFeeLimitSun: number;
  };
  recipientAddress: string;
  trxCoverage: {
    trxBalanceRaw: string;
    trxBalanceDisplay: string;
    requiredTrxSun: number;
    missingTrxSun: number;
    canCoverBurn: boolean;
  };
  resources: {
    available: WalletAccountResources;
    estimatedEnergy: number;
    estimatedBandwidth: number;
    energyShortfall: number;
    bandwidthShortfall: number;
    estimatedBurnSun: number;
    energyPriceSun: number;
    bandwidthPriceSun: number;
  };
};

function createTronWeb(privateKey?: string) {
  return new TronWeb({
    fullHost: TRONGRID_BASE_URL,
    headers: buildTrongridHeaders(),
    privateKey,
  });
}

function normalizePrivateKey(value: string) {
  return String(value || '').trim().replace(/^0x/i, '');
}

function isValidPrivateKey(value: string) {
  return /^[0-9a-fA-F]{64}$/.test(normalizePrivateKey(value));
}

function formatTokenAmountDisplay(value: string, symbol: string) {
  return `${value} ${symbol}`.trim();
}

function normalizeAddress(value: string) {
  return String(value || '').trim();
}

function assertResolvedTokenId(requestedTokenId: string, resolvedTokenId: string) {
  const requested = String(requestedTokenId || '').trim() || TRX_TOKEN_ID;
  const resolved = String(resolvedTokenId || '').trim() || TRX_TOKEN_ID;

  if (requested !== resolved) {
    throw new Error(translateNow('Selected token changed before send confirmation. Go back and try again.'));
  }
}

function isValidTronAddress(value: string) {
  return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(normalizeAddress(value));
}

function normalizeAmountInput(value: string) {
  return String(value || '')
    .replace(',', '.')
    .trim();
}

export function decimalToRaw(amount: string, decimals: number) {
  const safe = normalizeAmountInput(amount);

  if (!/^\d+(\.\d+)?$/.test(safe)) {
    throw new Error(translateNow('Enter a valid amount.'));
  }

  const [wholePart, fractionPart = ''] = safe.split('.');
  const normalizedFraction = fractionPart.slice(0, Math.max(0, decimals));
  const paddedFraction = normalizedFraction.padEnd(decimals, '0');
  const normalized = `${wholePart}${paddedFraction}`.replace(/^0+(?=\d)/, '');

  return normalized || '0';
}

export function rawToDecimalString(raw: string, decimals: number) {
  const safeRaw = String(raw || '0').replace(/\D/g, '') || '0';

  if (decimals <= 0) {
    return safeRaw;
  }

  const padded = safeRaw.padStart(decimals + 1, '0');
  const whole = padded.slice(0, -decimals);
  const fraction = padded.slice(-decimals).replace(/0+$/, '');

  return fraction ? `${whole}.${fraction}` : whole;
}

function compareRawAmounts(left: string, right: string) {
  const a = String(left || '0').replace(/^0+/, '') || '0';
  const b = String(right || '0').replace(/^0+/, '') || '0';

  if (a.length !== b.length) {
    return a.length > b.length ? 1 : -1;
  }

  if (a === b) {
    return 0;
  }

  return a > b ? 1 : -1;
}

function isProtectedFourteenToken(tokenId: string) {
  return String(tokenId || '').trim() === FOURTEEN_CONTRACT;
}

function getProtectedTokenRemainderRaw(tokenId: string) {
  return isProtectedFourteenToken(tokenId) ? MIN_FOURTEEN_REMAINDER_RAW : '0';
}

function subtractRawAmounts(left: string, right: string) {
  if (compareRawAmounts(left, right) <= 0) {
    return '0';
  }

  return String(BigInt(left || '0') - BigInt(right || '0'));
}

function getTokenSpendableRaw(tokenId: string, balanceRaw: string) {
  return subtractRawAmounts(balanceRaw, getProtectedTokenRemainderRaw(tokenId));
}

function assertTokenTransferWithinSpendableBalance(
  tokenId: string,
  symbol: string,
  amountRaw: string,
  balanceRaw: string
) {
  const spendableRaw = getTokenSpendableRaw(tokenId, balanceRaw);

  if (compareRawAmounts(amountRaw, spendableRaw) <= 0) {
    return;
  }

  if (isProtectedFourteenToken(tokenId)) {
    throw new Error(translateNow('You must keep at least 0.000001 4TEEN in the wallet.'));
  }

  throw new Error(translateNow('Insufficient {{symbol}} balance.', { symbol }));
}

function estimateTrc20TransferEnergy(
  tronWeb: TronWeb, contractAddress: string, ownerAddress: string, toAddress: string, amountRaw: string,
) {
  return simulateContractEnergy({ tronWeb, contractAddress, ownerAddress,
    functionSelector: 'transfer(address,uint256)', callValue: 0,
    parameters: [{ type: 'address', value: toAddress }, { type: 'uint256', value: amountRaw }],
  });
}

async function resolveTransferWallet(input: Pick<SendAssetTransferInput, 'expectedWalletId' | 'expectedWalletAddress'>) {
  const wallet = input.expectedWalletId ? await getWalletById(input.expectedWalletId) : await getActiveWallet();
  if (!wallet && input.expectedWalletId) throw new Error(translateNow('The original wallet is no longer available.'));
  if (!wallet) throw new Error(translateNow('No active wallet selected.'));
  if (input.expectedWalletAddress && wallet.address !== input.expectedWalletAddress) {
    throw new Error('Active wallet changed. Reopen the transfer.');
  }
  if (wallet.kind === 'watch-only') throw new Error(translateNow('Watch-only wallet cannot sign transactions.'));
  return wallet;
}

async function getSigningContext(input: SendAssetTransferInput): Promise<{
  wallet: WalletMeta;
  privateKey: string;
}> {
  const wallet = await resolveTransferWallet(input);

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

  return {
    wallet,
    privateKey,
  };
}

async function submitPreparedTokenSend(review: SendAssetTransferEstimate, prepared: PreparedTokenSend) {
  assertApprovedTokenSend(review, prepared);
  const { walletId, intent, plan } = prepared;
  const requireActiveWallet = async () => {
    const active = await getActiveWallet();
    if (active?.id !== walletId || active.address !== intent.wallet || active.kind === 'watch-only') {
      throw new Error('Active wallet changed. Reopen the transfer.');
    }
  };
  await requireActiveWallet();
  const token = await getTokenDetails(intent.wallet, intent.token, false, walletId);
  assertResolvedTokenId(intent.token, token.tokenId);
  if (token.address !== intent.token || token.decimals !== review.token.decimals) {
    throw new Error('Selected token changed before approval. Go back and rebuild the transfer.');
  }
  assertTokenTransferWithinSpendableBalance(intent.token, token.symbol, intent.amountRaw, token.balanceRaw);
  const { privateKey } = await getSigningContext({
    expectedWalletAddress: intent.wallet, expectedWalletId: walletId,
    tokenId: intent.token, toAddress: intent.recipient, amount: review.token.amount,
  });
  if (TronWeb.address.fromPrivateKey(privateKey) !== intent.wallet) {
    throw new Error('Private key does not belong to the approved wallet.');
  }
  const { handoffTokenSend } = await import('../swap/relay-client');
  await requireActiveWallet();
  assertApprovedTokenSend(review, prepared);
  return handoffTokenSend({
    tron: createTronWeb(privateKey), owner: intent.wallet, privateKey, plan,
    token: intent.token, recipient: intent.recipient, amountRaw: intent.amountRaw,
  });
}

type RelayTokenSendInput = { mode: 'relay'; review: SendAssetTransferEstimate; prepared: PreparedTokenSend };

export function sendAssetTransfer(input: RelayTokenSendInput): ReturnType<typeof submitPreparedTokenSend>;
export function sendAssetTransfer(input: SendAssetTransferInput): Promise<SendAssetTransferResult>;
export async function sendAssetTransfer(
  input: SendAssetTransferInput | RelayTokenSendInput,
): Promise<SendAssetTransferResult | Awaited<ReturnType<typeof submitPreparedTokenSend>>> {
  if ('mode' in input) return submitPreparedTokenSend(input.review, input.prepared);
  const tokenId = String(input.tokenId || '').trim() || TRX_TOKEN_ID;
  const toAddress = normalizeAddress(input.toAddress);
  const amount = normalizeAmountInput(input.amount);
  const feeLimitSun =
    typeof input.feeLimitSun === 'number' && Number.isFinite(input.feeLimitSun)
      ? Math.max(1_000_000, Math.floor(Math.max(input.feeLimitSun, DEFAULT_TRC20_EXECUTION_FEE_LIMIT_SUN)))
      : DEFAULT_TRC20_EXECUTION_FEE_LIMIT_SUN;

  if (!isValidTronAddress(toAddress)) {
    throw new Error(translateNow('Enter a valid TRON address.'));
  }

  if (!amount) {
    throw new Error(translateNow('Amount is required.'));
  }

  const { wallet, privateKey } = await getSigningContext(input);
  const tronWeb = createTronWeb(privateKey);
  const trxBalance = await getTokenDetails(wallet.address, TRX_TOKEN_ID, false, wallet.id);
  const inAuthorizedSession = input.approvedSigningPurpose ? withApprovedSigning :
    async <T,>(action: (revision: number) => T) => await action(0);

  if (tokenId === TRX_TOKEN_ID) {
    const amountRaw = decimalToRaw(amount, 6);

    if (compareRawAmounts(amountRaw, '0') <= 0) {
      throw new Error(translateNow('Amount must be greater than zero.'));
    }

    if (compareRawAmounts(amountRaw, trxBalance.balanceRaw) > 0) {
      throw new Error(translateNow('Insufficient TRX balance.'));
    }

    let signedTx;
    for (;;) {
      const revision = await inAuthorizedSession(current => current);
      const unsignedTx = await tronWeb.transactionBuilder.sendTrx(
        toAddress,
        Number(amountRaw),
        wallet.address
      );

      const pricing = await getResourceUnitPricing(tronWeb);
      const balanceRaw = input.approvedSigningPurpose ? String(await tronWeb.trx.getBalance(wallet.address)) : trxBalance.balanceRaw;
      const available = await readLiveResources(tronWeb, wallet.address);
      const estimatedBandwidth = estimateSignedTransactionBandwidth(unsignedTx);
      const { shortfall: bandwidthShortfall, burnSun: estimatedBurnSun } =
        await nativeTransferBandwidthCost(tronWeb, toAddress, estimatedBandwidth, available, pricing);
      const totalRequiredSun = Number(amountRaw) + estimatedBurnSun;

      if (input.maxNetworkFeeSun !== undefined && (
        !Number.isSafeInteger(input.maxNetworkFeeSun) || input.maxNetworkFeeSun < 0 ||
        estimatedBurnSun > input.maxNetworkFeeSun
      )) throw new Error('Transaction fee changed. Refresh and confirm the new amount.');

      if (Number(balanceRaw || '0') < totalRequiredSun) {
        throw new Error(translateNow('Not enough TRX to cover amount and network burn. Top up TRX first.'));
      }

      if (input.requireResources && bandwidthShortfall > 0) {
        throw new Error('Bandwidth is not ready. The transfer has not been sent.');
      }
      signedTx = await inAuthorizedSession(current => {
        if (revision !== current) return null;
        input.beforeApprovedSign?.();
        return tronWeb.trx.sign(unsignedTx, privateKey);
      });
      if (!signedTx) continue;
      if (estimateSignedTransactionBandwidth(unsignedTx, signedTx) !== estimatedBandwidth)
        throw new Error('Signed transaction Bandwidth differs from the estimate.');
      break;
    }
    await input.beforeBroadcast?.(String(signedTx.txID || ''), signedTx);
    input.beforeApprovedSign?.();
    const receipt = await tronWeb.trx.sendRawTransaction(signedTx);

    const txId =
      String(
        (receipt as any)?.txid ||
        (receipt as any)?.txID ||
        (receipt as any)?.transaction?.txID ||
        signedTx?.txID ||
        ''
      ).trim();

    if (!(receipt as any)?.result || !txId) {
      throw new Error(
        String((receipt as any)?.code || (receipt as any)?.message || translateNow('Failed to broadcast TRX transaction.'))
      );
    }

    if (input.beforeBroadcast) notifyReceiptBroadcastAcknowledged(txId);
    return {
      txId,
      explorerUrl: `https://tronscan.org/#/transaction/${txId}`,
      receipt,
    };
  }

  const token = await getTokenDetails(wallet.address, tokenId, false, wallet.id);
  assertResolvedTokenId(tokenId, token.tokenId);
  const amountRaw = decimalToRaw(amount, token.decimals);

  if (compareRawAmounts(amountRaw, '0') <= 0) {
    throw new Error(translateNow('Amount must be greater than zero.'));
  }

  assertTokenTransferWithinSpendableBalance(
    token.tokenId,
    token.symbol,
    amountRaw,
    token.balanceRaw
  );

  const parameters = [
    { type: 'address', value: toAddress },
    { type: 'uint256', value: amountRaw },
  ];

  const guardedBurn = input.maxNetworkFeeSun !== undefined;
  if (input.feeApproval) {
    const txId = await executeContractOperation({ tronWeb, privateKey, wallet: wallet.address, walletId: wallet.id,
      approval: input.feeApproval, identity: JSON.stringify(['send', tokenId, toAddress, amountRaw]),
      contractAddress: token.address, functionSelector: 'transfer(address,uint256)', parameters,
      beforeBroadcast: input.beforeBroadcast, resumePaidRental: input.resumePaidRental });
    return { txId, explorerUrl: `https://tronscan.org/#/transaction/${txId}`, receipt: null };
  }
  let signedTx;
  for (;;) {
    const revision = await inAuthorizedSession(current => current);
    const available = await readLiveResources(tronWeb, wallet.address);
    const balanceRaw = input.approvedSigningPurpose ? String(await tronWeb.trx.getBalance(wallet.address)) : trxBalance.balanceRaw;
    const pricing = await getResourceUnitPricing(tronWeb);
    // Bound bandwidth separately because a contract fee_limit covers Energy only.
    const bandwidthReserveSun = Math.ceil(1000 * pricing.bandwidthSun);
    const contractFeeLimitSun = guardedBurn
      ? Math.min(feeLimitSun, Number(input.maxNetworkFeeSun) - bandwidthReserveSun)
      : feeLimitSun;
    if (guardedBurn && (!Number.isSafeInteger(input.maxNetworkFeeSun) ||
        !Number.isSafeInteger(contractFeeLimitSun) || contractFeeLimitSun <= 0)) {
      throw new Error('Transaction fee changed. Refresh and confirm the new amount.');
    }

    const triggerResult = await tronWeb.transactionBuilder.triggerSmartContract(
      token.address,
      'transfer(address,uint256)',
      {
        feeLimit: contractFeeLimitSun,
        callValue: 0,
      },
      parameters,
      wallet.address
    );

    const unsignedTx = triggerResult.transaction;

    if (!triggerResult.result?.result || !unsignedTx) {
      throw new Error(translateNow('Failed to build TRC20 transfer transaction.'));
    }

    const estimatedEnergy = await estimateTrc20TransferEnergy(
      tronWeb,
      token.address,
      wallet.address,
      toAddress,
      amountRaw,
    );
    const estimatedBandwidth = estimateSignedTransactionBandwidth(unsignedTx);
    const energyShortfall = getResourceShortfall(estimatedEnergy, getAvailableResource(available, 'energy'));
    const { shortfall: bandwidthShortfall, burnSun: bandwidthBurnSun } =
      bandwidthCost(estimatedBandwidth, available, pricing.bandwidthSun);
    const estimatedBurnSun = energyShortfall * pricing.energySun + bandwidthBurnSun;

    if (guardedBurn && (estimatedBandwidth > 1000 ||
        estimatedBurnSun > Number(input.maxNetworkFeeSun) ||
        estimatedEnergy * pricing.energySun > contractFeeLimitSun)) {
      throw new Error('Transaction fee changed. Refresh and confirm the new amount.');
    }

    if (Number(balanceRaw || '0') < estimatedBurnSun) {
      throw new Error(translateNow('Not enough TRX to cover network burn. Top up TRX first.'));
    }

    if (input.requireResources && (energyShortfall > 0 || bandwidthShortfall > 0)) {
      throw new Error('Resources are not ready. The transfer has not been sent.');
    }
    signedTx = await inAuthorizedSession(current => {
      if (revision !== current) return null;
      input.beforeApprovedSign?.();
      return tronWeb.trx.sign(unsignedTx, privateKey);
    });
    if (!signedTx) continue;
    if (estimateSignedTransactionBandwidth(unsignedTx, signedTx) !== estimatedBandwidth)
      throw new Error('Signed transaction Bandwidth differs from the estimate.');
    break;
  }
  await input.beforeBroadcast?.(String(signedTx.txID || ''), signedTx);
  input.beforeApprovedSign?.();
  const receipt = await tronWeb.trx.sendRawTransaction(signedTx);

  const txId =
    String(
      (receipt as any)?.txid ||
      (receipt as any)?.txID ||
      (receipt as any)?.transaction?.txID ||
      signedTx?.txID ||
      ''
    ).trim();

  if (!(receipt as any)?.result || !txId) {
    throw new Error(
      String((receipt as any)?.code || (receipt as any)?.message || translateNow('Failed to broadcast token transaction.'))
    );
  }

  if (input.beforeBroadcast) notifyReceiptBroadcastAcknowledged(txId);
  return {
    txId,
    explorerUrl: `https://tronscan.org/#/transaction/${txId}`,
    receipt,
  };
}

export function readSolidTransferReceipt(txId: string) {
  return createTronWeb().solidityNode.request<Awaited<ReturnType<TronWeb['trx']['getTransactionInfo']>>>(
    'walletsolidity/gettransactioninfobyid', { value: txId }, 'post');
}

export async function waitForTransferConfirmation(
  txId: string,
  signedTransaction?: unknown,
  pollOptions?: { maxWaitMs?: number; requestTimeoutMs?: number; pollDelayMs?: number;
    requireContractSuccess?: boolean; allowIncludedSuccess?: boolean },
): Promise<SendAssetTransferResult> {
  const tronWeb = createTronWeb();
  const storedTransaction = signedTransaction as any;
  if (storedTransaction && storedTransaction.txID !== txId) {
    throw new Error('Stored transaction hash mismatch');
  }
  let rebroadcastChecked = false;
  const info = await pollTransactionReceipt({
    txId,
    ...pollOptions,
    read: async () => {
      // Only an intermediate Swap authorization opts in. Failures and final
      // wallet actions still use the solid receipt, never the latest-head view.
      if (pollOptions?.allowIncludedSuccess) {
        try {
          const included = await tronWeb.trx.getUnconfirmedTransactionInfo(txId);
          const height = included?.blockNumber;
          if (included?.id === txId && Number.isSafeInteger(height) && height > 0 &&
              included.result !== 'FAILED' && included.receipt?.result === 'SUCCESS') {
            const block = await tronWeb.trx.getBlock(height);
            if (/^[a-f0-9]{64}$/i.test(block?.blockID ?? '') &&
                block?.block_header?.raw_data?.number === height &&
                block?.block_header?.raw_data?.timestamp === included.blockTimeStamp &&
                block.transactions?.some(tx => tx.txID === txId && tx.ret?.[0]?.contractRet === 'SUCCESS')) return included;
          }
        } catch { /* Read the final result from the solidity endpoint below. */ }
      }
      const receipt = await tronWeb.trx.getTransactionInfo(txId);
      if (!rebroadcastChecked && !receipt?.id && storedTransaction) {
        rebroadcastChecked = true;
        if (Number(storedTransaction.raw_data?.expiration || 0) > Date.now()) {
          try {
            // Rebroadcast the identical signed transaction, never create a new payment.
            await tronWeb.trx.sendRawTransaction(storedTransaction);
          } catch {
            // A duplicate response or lost acknowledgement still requires a chain read.
          }
        }
      }
      return receipt;
    },
  });
  return { txId, explorerUrl: `https://tronscan.org/#/transaction/${txId}`, receipt: info };
}

export async function estimateAssetTransfer(
  input: SendAssetTransferInput
): Promise<SendAssetTransferEstimate> {
  const tokenId = String(input.tokenId || '').trim() || TRX_TOKEN_ID;
  const toAddress = normalizeAddress(input.toAddress);
  const amount = normalizeAmountInput(input.amount);
  const feeLimitSun =
    typeof input.feeLimitSun === 'number' && Number.isFinite(input.feeLimitSun)
      ? Math.max(1_000_000, Math.floor(Math.max(input.feeLimitSun, DEFAULT_TRC20_EXECUTION_FEE_LIMIT_SUN)))
      : DEFAULT_TRC20_EXECUTION_FEE_LIMIT_SUN;

  if (!isValidTronAddress(toAddress)) {
    throw new Error(translateNow('Enter a valid TRON address.'));
  }

  if (!amount) {
    throw new Error(translateNow('Amount is required.'));
  }

  const wallet = await resolveTransferWallet(input);
  const tronWeb = createTronWeb();
  const available = await readLiveResources(tronWeb, wallet.address);
  const pricing = await getResourceUnitPricing(tronWeb);
  const trxBalance = await getTokenDetails(wallet.address, TRX_TOKEN_ID, false, wallet.id);

  if (tokenId === TRX_TOKEN_ID) {
    const token = await getTokenDetails(wallet.address, TRX_TOKEN_ID, false, wallet.id);
    const amountRaw = decimalToRaw(amount, token.decimals);

    if (compareRawAmounts(amountRaw, '0') <= 0) {
      throw new Error(translateNow('Amount must be greater than zero.'));
    }

    if (compareRawAmounts(amountRaw, token.balanceRaw) > 0) {
      throw new Error(translateNow('Insufficient TRX balance.'));
    }

    const unsignedTx = await tronWeb.transactionBuilder.sendTrx(
      toAddress,
      Number(amountRaw),
      wallet.address
    );

    const estimatedBandwidth = estimateSignedTransactionBandwidth(unsignedTx);
    const { shortfall: bandwidthShortfall, burnSun: estimatedBurnSun } =
      await nativeTransferBandwidthCost(tronWeb, toAddress, estimatedBandwidth, available, pricing);

    return {
      wallet,
      requestedTokenId: tokenId,
      token: {
        tokenId: token.tokenId,
        symbol: token.symbol,
        name: token.name,
        logo: token.logo || null,
        decimals: token.decimals,
        amount,
        amountRaw,
        amountDisplay: formatTokenAmountDisplay(amount, token.symbol),
        isNative: true,
        recommendedFeeLimitSun: 0,
      },
      recipientAddress: toAddress,
      trxCoverage: {
        trxBalanceRaw: trxBalance.balanceRaw,
        trxBalanceDisplay: formatTokenAmountDisplay(
          rawToDecimalString(trxBalance.balanceRaw, trxBalance.decimals),
          trxBalance.symbol
        ),
        requiredTrxSun: Number(amountRaw) + estimatedBurnSun,
        missingTrxSun: normalizeSunAmount(Number(amountRaw) + estimatedBurnSun - Number(trxBalance.balanceRaw || '0')),
        canCoverBurn: Number(trxBalance.balanceRaw || '0') >= Number(amountRaw) + estimatedBurnSun,
      },
      resources: {
        available,
        estimatedEnergy: 0,
        estimatedBandwidth,
        energyShortfall: 0,
        bandwidthShortfall,
        estimatedBurnSun,
        energyPriceSun: pricing.energySun,
        bandwidthPriceSun: pricing.bandwidthSun,
      },
    };
  }

  const token = await getTokenDetails(wallet.address, tokenId, false, wallet.id);
  assertResolvedTokenId(tokenId, token.tokenId);
  const amountRaw = decimalToRaw(amount, token.decimals);

  if (compareRawAmounts(amountRaw, '0') <= 0) {
    throw new Error(translateNow('Amount must be greater than zero.'));
  }

  assertTokenTransferWithinSpendableBalance(
    token.tokenId,
    token.symbol,
    amountRaw,
    token.balanceRaw
  );

  const parameters = [
    { type: 'address', value: toAddress },
    { type: 'uint256', value: amountRaw },
  ];

  const triggerResult = await tronWeb.transactionBuilder.triggerSmartContract(
    token.address,
    'transfer(address,uint256)',
    {
      feeLimit: feeLimitSun,
      callValue: 0,
    },
    parameters,
    wallet.address
  );

  const unsignedTx = triggerResult.transaction;

  if (!triggerResult.result?.result || !unsignedTx) {
    throw new Error(translateNow('Failed to build TRC20 transfer transaction.'));
  }

  const estimatedEnergy = await estimateTrc20TransferEnergy(
    tronWeb,
    token.address,
    wallet.address,
    toAddress,
    amountRaw,
  );
  const estimatedBandwidth = estimateSignedTransactionBandwidth(unsignedTx);
  const energyShortfall = getResourceShortfall(estimatedEnergy, getAvailableResource(available, 'energy'));
  const { shortfall: bandwidthShortfall, burnSun: bandwidthBurnSun } =
    bandwidthCost(estimatedBandwidth, available, pricing.bandwidthSun);
  const estimatedBurnSun = energyShortfall * pricing.energySun + bandwidthBurnSun;
  const recommendedFeeLimitSun = Math.max(
    1_000_000,
    Math.min(DEFAULT_TRC20_FEE_LIMIT_SUN, Math.ceil(Math.max(estimatedEnergy * pricing.energySun, 500_000) * 1.15))
  );

  return {
    wallet,
    requestedTokenId: tokenId,
    token: {
      tokenId: token.tokenId,
      symbol: token.symbol,
      name: token.name,
      logo: token.logo || null,
      decimals: token.decimals,
      amount,
      amountRaw,
      amountDisplay: formatTokenAmountDisplay(amount, token.symbol),
      isNative: false,
      recommendedFeeLimitSun,
    },
    recipientAddress: toAddress,
    trxCoverage: {
      trxBalanceRaw: trxBalance.balanceRaw,
      trxBalanceDisplay: formatTokenAmountDisplay(
        rawToDecimalString(trxBalance.balanceRaw, trxBalance.decimals),
        trxBalance.symbol
      ),
      requiredTrxSun: estimatedBurnSun,
      missingTrxSun: normalizeSunAmount(estimatedBurnSun - Number(trxBalance.balanceRaw || '0')),
      canCoverBurn: Number(trxBalance.balanceRaw || '0') >= estimatedBurnSun,
    },
    resources: {
      available,
      estimatedEnergy,
      estimatedBandwidth,
      energyShortfall,
      bandwidthShortfall,
      estimatedBurnSun,
      energyPriceSun: pricing.energySun,
      bandwidthPriceSun: pricing.bandwidthSun,
    },
  };
}

export async function getSendAssetDraft(tokenId?: string) {
  const wallet = await getActiveWallet();

  if (!wallet) {
    throw new Error(translateNow('No active wallet selected.'));
  }

  const requestedTokenId = String(tokenId || '').trim();
  let resolvedTokenId = requestedTokenId;

  if (!resolvedTokenId) {
    const portfolio = await getWalletPortfolio(wallet.address, { force: false });
    const sendableAssets = (portfolio.assets || [])
      .filter((asset) => Number.isFinite(asset.amount) && asset.amount > 0)
      .sort((a, b) => {
        const aUsd =
          typeof a.valueInUsd === 'number' && Number.isFinite(a.valueInUsd) ? a.valueInUsd : 0;
        const bUsd =
          typeof b.valueInUsd === 'number' && Number.isFinite(b.valueInUsd) ? b.valueInUsd : 0;

        if (bUsd !== aUsd) return bUsd - aUsd;
        if (b.amount !== a.amount) return b.amount - a.amount;

        return a.name.localeCompare(b.name, undefined, {
          numeric: true,
          sensitivity: 'base',
        });
      });

    resolvedTokenId = sendableAssets[0]?.id || TRX_TOKEN_ID;
  }

  const token = await getTokenDetails(wallet.address, resolvedTokenId, false, wallet.id);
  const valueInUsd =
    typeof token.balanceValueUsd === 'number' && Number.isFinite(token.balanceValueUsd)
      ? token.balanceValueUsd
      : 0;
  const displayCurrency = await getDisplayCurrency();

  return {
    wallet,
    token: {
      ...token,
      valueDisplay: formatDisplayCurrency(valueInUsd, { currency: displayCurrency }),
    },
    spendableAmount: rawToDecimalString(
      getTokenSpendableRaw(token.tokenId, token.balanceRaw),
      token.decimals
    ),
  };
}
