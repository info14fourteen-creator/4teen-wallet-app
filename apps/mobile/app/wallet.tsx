import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '../src/privacy/async-storage';
import {
  ActivityIndicator,
  Alert,
  Animated,
  NativeScrollEvent,
  NativeSyntheticEvent,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useIsFocused } from '@react-navigation/native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Image } from 'expo-image';

import AddressQrModal from '../src/ui/address-qr-modal';
import { useBottomInset } from '../src/ui/use-bottom-inset';
import { useNavigationInsets } from '../src/ui/navigation';
import ScreenLoadingOverlay from '../src/ui/screen-loading-overlay';
import ScreenLoadingState from '../src/ui/screen-loading-state';
import ScreenBrow from '../src/ui/screen-brow';
import useChromeLoading from '../src/ui/use-chrome-loading';
import { getCachedLanguage, getLanguageLocaleTag, translateNow, useI18n } from '../src/i18n';
import LottieIcon from '../src/ui/lottie-icon';
import { colors, layout, radius, spacing } from '../src/theme/tokens';
import { ui } from '../src/theme/ui';
import { useNotice } from '../src/notice/notice-provider';
import { operationCenter } from '../src/notice/operation-center';
import { readContractRelayHistory, updateContractRelayHistory, type ContractRelayHistoryAction,
  type ContractRelayHistoryItem } from '../src/notice/use-swap-relay-monitor';
import { useWalletNotificationPanel, WalletNotificationBell, WalletNotificationPanel, WalletOperationStatus } from '../src/ui/wallet-operation-status';
import {
  buildWalletHomeVisibleTokensStorageKey,
  canWalletExposeMnemonic,
  canWalletExposePrivateKey,
  ensureSigningWalletActive,
  getActiveWalletId,
  renameWallet,
  setActiveWalletId,
  type WalletMeta,
} from '../src/services/wallet/storage';
import {
  getAllWalletPortfolios,
  getCachedWalletPortfolio,
  getWalletPortfolio,
  type PortfolioAsset,
  type WalletPortfolioAggregate,
  type WalletPortfolioSnapshot,
} from '../src/services/wallet/portfolio';
import { loadSharedWalletHistory, useWalletHistorySnapshot, useWalletPortfolioIndex } from '../src/wallet/wallet-view';
import {
  clampResourcePercent,
  formatResourceAmount,
  normalizeResourceAmount,
} from '../src/services/wallet/resources';
import {
  FOURTEEN_CONTRACT,
  getAccountResources,
  getCustomTokenCatalog,
  getTokenDetails,
  TRX_TOKEN_ID,
  USDT_CONTRACT,
  type CustomTokenCatalogItem,
  type WalletAccountResources,
  type WalletHistoryItem,
} from '../src/services/tron/api';
import { openInAppBrowser } from '../src/utils/open-in-app-browser';
import { useWalletSession } from '../src/wallet/wallet-session';
import { readPendingWalletOperations } from '../src/services/wallet/operation-ledger';
import { closeContractRentalFromHistory, getPendingEnergyRentalQuote, reconcileFinalContractHistory, verifyDeliveredRental, type EnergyResalePurpose } from '../src/services/energy-resale';
import { pendingDebits } from '../src/services/wallet/pending-debit';
import { operationLabels } from '../src/services/wallet/operation-receipts';
import { cancelHistorySwap } from '../src/services/swap/sunio';
import { rawToDecimalString, readSolidTransferReceipt } from '../src/services/wallet/send';
import { receiptOutcome } from '../src/services/wallet/confirmation-poll';
import { getNoteTarget, HistoryNote } from '../src/features/transaction-notes/history-note';
import { TransactionCard } from '../src/features/transaction-notes/transaction-card';
import { useTransactionCard } from '../src/features/transaction-notes/use-transaction-card';
import {
  formatAdaptiveDisplayCurrency,
  formatAdaptiveSignedDisplayCurrency,
} from '../src/ui/currency-format';

import {
  AssetsIcon,
  ConfirmIcon,
  DeclineIcon,
  HistoryIcon,
  MoreIcon,
  OpenRightIcon,
  ReceiveIcon,
  SendIcon,
  WatchOnlyIcon,
} from '../src/ui/ui-icons';
import AzSortButtonSvg from '../assets/icons/ui/az_sort_btn.svg';
import CopyWalletSvg from '../assets/icons/ui/copy_btn.svg';
import ValueSortButtonSvg from '../assets/icons/ui/value_sort_btn.svg';

const BROW_WALLET_ASSET_VIEW_SOURCE = require('../assets/icons/ui/brow_wallet_asset_view.json');
const BROW_WALLET_ACCESS_SOURCE = require('../assets/icons/ui/brow_wallet_access_wallet.json');
const WALLET_RESOURCES_BATTERY_SOURCE = require('../assets/icons/ui/wallet_resources_battery.json');
const WALLET_CARD_QR_SOURCE = require('../assets/icons/ui/wallet_card_qr.json');
const WALLET_ACTION_RECEIVE_SOURCE = require('../assets/icons/ui/wallet_action_receive.json');
const WALLET_ACTION_SEND_SOURCE = require('../assets/icons/ui/wallet_action_send.json');
const WALLET_ACTION_HISTORY_LOOP_SOURCE = require('../assets/icons/ui/wallet_action_history_loop.json');
const WALLET_ACTION_HISTORY_TO_ASSETS_SOURCE = require('../assets/icons/ui/wallet_action_history_to_assets.json');
const WALLET_ACTION_ASSETS_TO_HISTORY_SOURCE = require('../assets/icons/ui/wallet_action_assets_to_history.json');
const WALLET_ACTION_MORE_TO_ASSETS_SOURCE = require('../assets/icons/ui/wallet_action_more_to_assets.json');
const WALLET_ACTION_ASSETS_TO_MORE_SOURCE = require('../assets/icons/ui/wallet_action_assets_to_more.json');
const WALLET_ACTION_MANAGE_CRYPTO_WHITE_SOURCE = require('../assets/icons/ui/wallet_action_manage_crypto_white.json');
const WALLET_ACTION_MANAGE_CRYPTO_ORANGE_SOURCE = require('../assets/icons/ui/wallet_action_manage_crypto_orange.json');
const WALLET_ACTION_ASSET_CROSS_SOURCE = require('../assets/icons/ui/wallet_action_asset_cross.json');

const ASSET_SKELETON_ROWS = 4;
const HISTORY_SKELETON_ROWS = 4;
const MAX_WALLET_NAME_LENGTH = 18;

const DEFAULT_HOME_VISIBLE_TOKEN_IDS = [
  TRX_TOKEN_ID,
  FOURTEEN_CONTRACT,
  USDT_CONTRACT,
] as const;

type ContentMode = 'assets' | 'history' | 'more';

type WalletHomePreferences = {
  visibleTokenIds: string[];
  customTokenCatalog: CustomTokenCatalogItem[];
};
type WalletHistoryRowStatus = 'success' | 'failed' | 'pending';
type WalletHistoryRowTone = 'green' | 'red' | 'orange' | 'neutral';
type WalletHistoryRenderRow = {
  id: string;
  title: string;
  description: string;
  amount: string;
  tokenLabel: string;
  timestamp: number;
  txHash: string;
  status: WalletHistoryRowStatus;
  tone: WalletHistoryRowTone;
  openItem: WalletHistoryItem;
  isKnownContact?: boolean;
};

function formatHistoryTime(timestamp: number) {
  if (!timestamp) return translateNow('Unknown time');

  return new Date(timestamp).toLocaleString(getLanguageLocaleTag(getCachedLanguage()), {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatShortHash(hash: string) {
  if (!hash || hash.length < 12) return hash;
  return `${hash.slice(0, 8)}...${hash.slice(-8)}`;
}

function formatShortContract(value?: string) {
  const safe = String(value || '').trim();
  if (!safe) return translateNow('Unknown token');
  if (safe.length <= 14) return safe;
  return `${safe.slice(0, 6)}...${safe.slice(-6)}`;
}

function getBuiltInHistoryToken(tokenId: string) {
  if (tokenId === TRX_TOKEN_ID) return 'TRX';
  if (tokenId === USDT_CONTRACT) return 'USDT';
  if (tokenId === FOURTEEN_CONTRACT) return '4TEEN';
  return null;
}

function PendingHistoryRow({ title, details, reference, action, onPress, cancel, onCancel, busy, status }: {
  title: string; details?: string; reference?: string; action: string; onPress: () => void;
  cancel?: string; onCancel?: () => void; busy?: boolean; status?: string;
}) {
  return (
    <View style={[styles.historyRow, styles.historyRowPending]}>
      <Text style={styles.pendingHistoryTitle}>{title}</Text>
      {details ? <Text style={styles.historyCounterparty}>{details}</Text> : null}
      {reference ? <Text style={styles.historyCounterparty}>{reference}</Text> : null}
      {status ? <Text style={styles.historyCounterparty}>{status}</Text> : null}
      <TouchableOpacity accessibilityRole="button" onPress={onPress} disabled={busy} style={styles.pendingHistoryAction}>
        <Text style={[styles.historyType, styles.historyTypeSwap]}>{action}</Text>
      </TouchableOpacity>
      {cancel && onCancel ? <TouchableOpacity accessibilityRole="button" onPress={onCancel} disabled={busy} style={styles.pendingHistoryAction}>
        <Text style={[styles.historyType, { color: colors.red }]}>{cancel}</Text>
      </TouchableOpacity> : null}
    </View>
  );
}

function ContractRelayHistoryRow({ item, t, busy, onAction }: {
  item: ContractRelayHistoryItem; t: ReturnType<typeof useI18n>['t']; busy: boolean;
  onAction: (action: ContractRelayHistoryAction) => void;
}) {
  const { job, kind, paid } = item;
  return <PendingHistoryRow title={t(operationLabels[kind])}
    details={paid ? `${t('Transaction ID')}: ${formatShortHash(paid.paymentTxId)}` : undefined}
    reference={job.orderId ? `${t('Resource rental')}: ${formatShortHash(job.orderId)}`
      : `${t('Transaction ID')}: ${formatShortHash(job.txId)}`}
    status={paid ? t('The paid rental could not be used. Check the original order.') : undefined}
    action={t('Check status').toUpperCase()} onPress={() => onAction('check')}
    cancel={t(paid ? 'Abandon operation' : 'Cancel operation').toUpperCase()}
    onCancel={() => onAction(paid ? 'abandon' : 'stop')} busy={busy}
  />;
}

function getHistoryTokenLabel(item: WalletHistoryItem) {
  if (item.tokenId === TRX_TOKEN_ID) {
    return 'TRX';
  }

  const safeSymbol = String(item.tokenSymbol || '').trim();
  if (safeSymbol) {
    return safeSymbol;
  }

  const safeName = String(item.tokenName || '').trim();
  if (safeName && safeName.toLowerCase() !== 'token') {
    return safeName.split(/\s+/)[0];
  }

  return formatShortContract(item.tokenId);
}

function getHistoryContractActionLabel(item: WalletHistoryItem) {
  const contractType = String(item.contractType || '').trim();
  switch (contractType) {
    case 'DelegateResourceContract':
      return translateNow('DELEGATE');
    case 'UnDelegateResourceContract':
      return translateNow('UNDELEGATE');
    case 'FreezeBalanceContract':
    case 'FreezeBalanceV2Contract':
      return translateNow('FREEZE');
    case 'UnfreezeBalanceV2Contract':
      return translateNow('UNFREEZE');
    case 'WithdrawExpireUnfreezeContract':
      return translateNow('WITHDRAW');
    case 'VoteWitnessContract':
      return translateNow('VOTE');
    case 'AccountPermissionUpdateContract':
      return translateNow('PERMISSIONS');
    default:
      return item.methodName === 'contract-action' ? translateNow('ACTION') : '';
  }
}

function isHistoryContractAction(item: WalletHistoryItem) {
  return Boolean(getHistoryContractActionLabel(item));
}

function isHistoryApprove(item: WalletHistoryItem) {
  return String(item.methodName || '').trim().toLowerCase().includes('approve');
}

function getHistoryGroupStatus(items: WalletHistoryItem[]): WalletHistoryRowStatus {
  if (items.some((item) => item.transactionStatus === 'failed')) return 'failed';
  if (items.some((item) => item.transactionStatus === 'pending')) return 'pending';
  return 'success';
}

function historyRenderRowTone(row: WalletHistoryRenderRow) {
  if (row.status === 'failed') return styles.historyRowFailed;
  if (row.status === 'pending') return styles.historyRowPending;
  if (row.tone === 'orange') return styles.historyRowSwap;
  if (row.tone === 'green') return styles.historyRowReceive;
  if (row.tone === 'red') return styles.historyRowSend;
  return styles.historyRowAction;
}

function historyTypeLabel(item: WalletHistoryItem) {
  if (isHistoryApprove(item)) return translateNow('APPROVE');
  const contractActionLabel = getHistoryContractActionLabel(item);
  if (contractActionLabel) return contractActionLabel;
  if (item.displayType === 'RECEIVE') return translateNow('RECEIVE');
  return translateNow('SEND');
}

function historyCounterpartyLabel(item: WalletHistoryItem) {
  const label = item.counterpartyLabel || translateNow('Unknown');
  if (isHistoryApprove(item)) {
    return label === translateNow('Unknown')
      ? translateNow('Spender contract')
      : translateNow('Spender: {{label}}', { label });
  }
  if (isHistoryContractAction(item)) {
    return label === translateNow('Unknown') ? translateNow('Contract interaction') : label;
  }
  return label;
}

function historyRenderTypeLabel(row: WalletHistoryRenderRow) {
  if (row.status === 'failed') return `${row.title} ${translateNow('FAILED')}`;
  if (row.status === 'pending') return `${row.title} ${translateNow('PENDING')}`;
  return row.title;
}

function historyRenderToneStyle(row: WalletHistoryRenderRow) {
  if (row.status === 'failed') return styles.historyTypeFailed;
  if (row.status === 'pending') return styles.historyTypePending;
  if (row.tone === 'orange') return styles.historyTypeSwap;
  if (row.tone === 'green') return styles.historyTypeGreen;
  if (row.tone === 'red') return styles.historyTypeRed;
  return styles.historyTypeNeutral;
}

function formatHistoryAmount(item: WalletHistoryItem) {
  if (isHistoryApprove(item) || isHistoryContractAction(item)) {
    const clean = item.amountFormatted.replace(/^[+-]\s*/, '');
    if (!clean || clean === '0') {
      return '';
    }

    return clean;
  }

  const clean = item.amountFormatted.replace(/^[+-]\s*/, '');

  if (item.displayType === 'RECEIVE') {
    return `+ ${clean}`;
  }

  return `- ${clean}`;
}

function formatSwapHistoryAmount(sendItem: WalletHistoryItem, receiveItem: WalletHistoryItem) {
  const sent = formatHistoryAmount(sendItem);
  const received = formatHistoryAmount(receiveItem);
  const sentToken = getHistoryTokenLabel(sendItem);
  const receivedToken = getHistoryTokenLabel(receiveItem);
  return `${sent} ${sentToken} / ${received} ${receivedToken}`;
}

function formatHistoryTokenList(items: WalletHistoryItem[]) {
  const labels = Array.from(new Set(items.map(getHistoryTokenLabel).filter(Boolean)));
  if (labels.length <= 2) return labels.join(` ${translateNow('+')} `);
  return `${labels.slice(0, 2).join(` ${translateNow('+')} `)} ${translateNow('+{{count}}', { count: labels.length - 2 })}`;
}

function isHistoryLiquidityToken(item: WalletHistoryItem) {
  const symbol = String(item.tokenSymbol || '').trim().toUpperCase();
  const name = String(item.tokenName || '').trim().toUpperCase();
  return (
    symbol.includes('LP') ||
    symbol.includes('JMS') ||
    symbol.includes('SUN-V3') ||
    name.includes('LP') ||
    name.includes('LIQUIDITY') ||
    name.includes('POSITION')
  );
}

function canCombineWalletHistoryAsSwap(sendItem: WalletHistoryItem, receiveItem: WalletHistoryItem) {
  if (!sendItem.txHash || sendItem.txHash !== receiveItem.txHash) {
    return false;
  }

  if (
    isHistoryApprove(sendItem) ||
    isHistoryApprove(receiveItem) ||
    isHistoryContractAction(sendItem) ||
    isHistoryContractAction(receiveItem)
  ) {
    return false;
  }

  return normalizeHistoryTokenKey(sendItem) !== normalizeHistoryTokenKey(receiveItem);
}

function buildSingleHistoryRow(item: WalletHistoryItem, index = 0): WalletHistoryRenderRow {
  const tone: WalletHistoryRowTone = isHistoryApprove(item)
    ? 'orange'
    : isHistoryContractAction(item)
      ? 'neutral'
      : item.displayType === 'RECEIVE'
        ? 'green'
        : 'red';

  return {
    id: `${item.tokenId}:${item.txHash}:${item.displayType}:${item.amountRaw}:${index}`,
    title: historyTypeLabel(item),
    description: historyCounterpartyLabel(item),
    amount: formatHistoryAmount(item),
    tokenLabel: getHistoryTokenLabel(item),
    timestamp: item.timestamp,
    txHash: item.txHash,
    status: item.transactionStatus ?? 'success',
    tone,
    openItem: item,
    isKnownContact: item.isKnownContact,
  };
}

function buildWalletHistoryRows(items: WalletHistoryItem[]): WalletHistoryRenderRow[] {
  const groups = new Map<string, WalletHistoryItem[]>();

  for (const item of items) {
    const txHash = String(item.txHash || '').trim();
    const key = txHash || `${item.tokenId}:${item.displayType}:${item.amountRaw}:${item.timestamp}`;
    const current = groups.get(key) ?? [];
    current.push(item);
    groups.set(key, current);
  }

  const rows: WalletHistoryRenderRow[] = [];

  for (const [, groupItems] of groups) {
    const sortedGroup = [...groupItems].sort((a, b) => {
      if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
      if (a.displayType === b.displayType) return 0;
      return a.displayType === 'SEND' ? -1 : 1;
    });

    const transferItems = sortedGroup.filter(
      (item) =>
        !isHistoryApprove(item) && !isHistoryContractAction(item)
    );
    const approvalItems = sortedGroup.filter(isHistoryApprove);
    const sendItems = transferItems.filter((item) => item.displayType === 'SEND');
    const receiveItems = transferItems.filter((item) => item.displayType === 'RECEIVE');
    const sendItem = sendItems[0];
    const receiveItem = transferItems.find((item) => item.displayType === 'RECEIVE');
    const liquidityReceive = transferItems.find(
      (item) => item.displayType === 'RECEIVE' && isHistoryLiquidityToken(item)
    );

    if (sendItem && receiveItem && canCombineWalletHistoryAsSwap(sendItem, receiveItem)) {
      const isLiquidity = Boolean(liquidityReceive);
      rows.push({
        id: `${isLiquidity ? 'liquidity' : 'swap'}:${sendItem.txHash}`,
        title: isLiquidity ? translateNow('LIQUIDITY') : translateNow('SWAP'),
        description:
          approvalItems.length > 0
            ? `${isLiquidity ? translateNow('Add liquidity') : translateNow('Token swap')} · ${translateNow('includes approval')}`
            : isLiquidity
              ? translateNow('Add liquidity')
              : translateNow('Token swap'),
        amount: formatSwapHistoryAmount(sendItem, liquidityReceive || receiveItem),
        tokenLabel: `${formatHistoryTokenList(sendItems)} → ${formatHistoryTokenList(
          liquidityReceive ? [liquidityReceive] : receiveItems
        )}`,
        timestamp: Math.max(...sortedGroup.map((item) => item.timestamp || 0)),
        txHash: sendItem.txHash,
        status: getHistoryGroupStatus(sortedGroup),
        tone: 'orange',
        openItem: sendItem,
      });

      continue;
    }

    if (approvalItems.length > 0 && transferItems.length === 0) {
      rows.push(buildSingleHistoryRow(approvalItems[0]));
      continue;
    }

    sortedGroup.forEach((item, index) => {
      rows.push(buildSingleHistoryRow(item, index));
    });
  }

  return rows.sort((left, right) => {
    return right.timestamp - left.timestamp;
  });
}

function normalizeAssetTokenKey(asset: PortfolioAsset) {
  const id = String(asset.id || '').trim();
  const symbol = String(asset.symbol || '').trim().toUpperCase();

  if (id === TRX_TOKEN_ID || symbol === 'TRX') return TRX_TOKEN_ID;
  if (id === FOURTEEN_CONTRACT || symbol === '4TEEN') return FOURTEEN_CONTRACT;
  if (id === USDT_CONTRACT || symbol === 'USDT') return USDT_CONTRACT;

  return id;
}

function normalizeHistoryTokenKey(item: WalletHistoryItem) {
  const id = String(item.tokenId || '').trim();
  const symbol = String(item.tokenSymbol || '').trim().toUpperCase();

  if (id === TRX_TOKEN_ID || symbol === 'TRX') return TRX_TOKEN_ID;
  if (id === FOURTEEN_CONTRACT || symbol === '4TEEN') return FOURTEEN_CONTRACT;
  if (id === USDT_CONTRACT || symbol === 'USDT') return USDT_CONTRACT;

  return id;
}

function splitLeadingCurrencySymbol(value: string) {
  const safe = String(value || '').trim();
  if (!safe) {
    return { symbol: '', amount: '$0.00' };
  }

  const match = safe.match(/^([^\d-]+)\s*(.+)$/);

  if (match) {
    return {
      symbol: match[1].trim(),
      amount: match[2].trim() || '0.00',
    };
  }

  return {
    symbol: '',
    amount: safe,
  };
}

function areStringArraysEqual(left: string[], right: string[]) {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function areTokenCatalogsEqual(left: CustomTokenCatalogItem[], right: CustomTokenCatalogItem[]) {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.abbr !== b.abbr ||
      a.logo !== b.logo ||
      a.type !== b.type ||
      Boolean(a.vip) !== Boolean(b.vip)
    ) {
      return false;
    }
  }
  return true;
}

function areVisibleTokenMetaMapsEqual(
  left: Record<string, { name?: string; symbol?: string; logo?: string }>,
  right: Record<string, { name?: string; symbol?: string; logo?: string }>
) {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;

  for (const key of leftKeys) {
    const a = left[key];
    const b = right[key];
    if (!b) return false;
    if (a?.name !== b?.name || a?.symbol !== b?.symbol || a?.logo !== b?.logo) {
      return false;
    }
  }

  return true;
}

function getAvailableResource(limit?: number, used?: number) {
  const safeLimit = normalizeResourceAmount(limit);
  const safeUsed = normalizeResourceAmount(used);
  return Math.max(0, safeLimit - safeUsed);
}

function getAvailableResourcePercent(limit?: number, used?: number) {
  const safeLimit = normalizeResourceAmount(limit);

  if (safeLimit <= 0) {
    return 0;
  }

  return clampResourcePercent((getAvailableResource(safeLimit, used) / safeLimit) * 100);
}

export default function HomeScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const params = useLocalSearchParams<{ walletId?: string | string[]; walletNonce?: string | string[]; pendingBuy?: string }>();
  const notice = useNotice();
  const { walletDataRefreshKey, walletChainRevisions, consumePendingWalletSelectionId, triggerWalletDataRefresh } = useWalletSession();
  const navInsets = useNavigationInsets({ topExtra: 14 });
  const { width } = useWindowDimensions();

  const pagerRef = useRef<ScrollView>(null);
  const currentCardIndexRef = useRef(0);
  const currentPagerIndexRef = useRef(0);
  const walletCardsRef = useRef<WalletPortfolioAggregate['items']>([]);
  const walletCardsLengthRef = useRef(0);
  const activeWalletIdRef = useRef<string | null>(null);
  const consumedWalletRouteSelectionRef = useRef<string | null>(null);
  const programmaticWalletSelectionRef = useRef<string | null>(null);
  const ignoreWalletCardSnapUntilRef = useRef(0);
  const walletCardDragActiveRef = useRef(false);
  const walletCardSnapFallbackRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const walletPagerOffsetXRef = useRef(0);
  const walletSelectionInFlightRef = useRef<string | null>(null);
  const suppressNextWalletRefreshForIdRef = useRef<string | null>(null);
  const walletViewRequestIdRef = useRef(0);
  const resourceLoadingWalletIdRef = useRef<string | null>(null);
  const copyIconScale = useRef(new Animated.Value(1)).current;
  const assetSortIconScale = useRef(new Animated.Value(1)).current;

  const [qrVisible, setQrVisible] = useState(false);
  const [qrWallet, setQrWallet] = useState<WalletMeta | null>(null);

  const [aggregate, setAggregate] = useState<WalletPortfolioAggregate | null>(null);
  const [activeWallet, setActiveWallet] = useState<WalletMeta | null>(null);
  const activeChainRevision = activeWallet ? walletChainRevisions[activeWallet.address] ?? 0 : 0;
  const [pendingOps, setPendingOps] = useState<{ address: string; data: Awaited<ReturnType<typeof readPendingWalletOperations>> } | null>(null);
  const [contractRelayHistory, setContractRelayHistory] = useState<{ address: string; items: ContractRelayHistoryItem[] } | null>(null);
  const [cancelingHistory, setCancelingHistory] = useState(false);
  const cancelingHistoryRef = useRef(false);
  const pendingHistoryRevision = useRef(0);
  const transactionCard = useTransactionCard(activeWallet?.address);
  const [portfolio, setPortfolio] = useState<WalletPortfolioSnapshot | null>(null);
  const [portfolioCache, setPortfolioCache] = useState<Record<string, WalletPortfolioSnapshot>>({});
  const [portfolioLoadingWalletId, setPortfolioLoadingWalletId] = useState<string | null>(null);

  const sharedHistory = useWalletHistorySnapshot(activeWallet?.address);
  const [historyLoadingWalletId, setHistoryLoadingWalletId] = useState<string | null>(null);
  const [historyLoadingMoreWalletId, setHistoryLoadingMoreWalletId] = useState<string | null>(null);
  const [resourceExpandedWalletId, setResourceExpandedWalletId] = useState<string | null>(null);
  const [resourceLoadingWalletId, setResourceLoadingWalletId] = useState<string | null>(null);
  const [resourceCache, setResourceCache] = useState<Record<string, WalletAccountResources>>({});
  const [resourceBatteryAnimatingWalletId, setResourceBatteryAnimatingWalletId] = useState<string | null>(null);
  const [resourceBatteryPlayToken, setResourceBatteryPlayToken] = useState(0);
  const [resourceBatteryFrames, setResourceBatteryFrames] = useState<[number, number]>([0, 89]);
  const [qrAnimatingWalletId, setQrAnimatingWalletId] = useState<string | null>(null);
  const [qrPlayToken, setQrPlayToken] = useState(0);
  const [receiveAnimating, setReceiveAnimating] = useState(false);
  const [receivePlayToken, setReceivePlayToken] = useState(0);
  const [sendAnimating, setSendAnimating] = useState(false);
  const [sendPlayToken, setSendPlayToken] = useState(0);
  const [historyAnimating, setHistoryAnimating] = useState(false);
  const [historyPlayToken, setHistoryPlayToken] = useState(0);
  const [historyAnimationSource, setHistoryAnimationSource] = useState(WALLET_ACTION_HISTORY_TO_ASSETS_SOURCE);
  const [historyAnimationFrames, setHistoryAnimationFrames] = useState<[number, number]>([1, 59]);
  const [historyRefreshAnimating, setHistoryRefreshAnimating] = useState(false);
  const [historyRefreshPlayToken, setHistoryRefreshPlayToken] = useState(0);
  const [moreAnimating, setMoreAnimating] = useState(false);
  const [morePlayToken, setMorePlayToken] = useState(0);
  const [moreAnimationSource, setMoreAnimationSource] = useState(WALLET_ACTION_MORE_TO_ASSETS_SOURCE);
  const [moreAnimationFrames, setMoreAnimationFrames] = useState<[number, number]>([0, 59]);
  const [manageCryptoAnimating, setManageCryptoAnimating] = useState(false);
  const [manageCryptoPlayToken, setManageCryptoPlayToken] = useState(0);

  const [editingWalletId, setEditingWalletId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');


  const [loading, setLoading] = useState(true);
  const [entryLoading, setEntryLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorText, setErrorText] = useState('');
  const [currentCardIndex, setCurrentCardIndex] = useState(0);
  const [currentPagerIndex, setCurrentPagerIndex] = useState(0);
  const [assetSortMode, setAssetSortMode] = useState<'name' | 'value'>('name');
  const [contentMode, setContentMode] = useState<ContentMode>('assets');
  useFocusEffect(useCallback(() => {
    if (params.pendingBuy && params.pendingBuy === activeWallet?.id) setContentMode('history');
  }, [activeWallet?.id, params.pendingBuy]));
  const [homeVisibleTokenIds, setHomeVisibleTokenIds] = useState<string[]>([
    ...DEFAULT_HOME_VISIBLE_TOKEN_IDS,
  ]);
  const [customTokenCatalog, setCustomTokenCatalog] = useState<CustomTokenCatalogItem[]>([]);
  const [homePreferencesCache, setHomePreferencesCache] = useState<
    Record<string, WalletHomePreferences>
  >({});
  const [visibleTokenMetaMap, setVisibleTokenMetaMap] = useState<
    Record<
      string,
      {
        name?: string;
        symbol?: string;
        logo?: string;
      }
    >
  >({});
  const [pagerReady, setPagerReady] = useState(false);
  const cardWidth = Math.max(width - layout.screenPaddingX * 2, 1);
  const contentBottomInset = useBottomInset();
  const requestedWalletId = useMemo(() => {
    const raw = params.walletId;
    return Array.isArray(raw) ? raw[0] : raw;
  }, [params.walletId]);
  const requestedWalletNonce = useMemo(() => {
    const raw = params.walletNonce;
    return Array.isArray(raw) ? raw[0] : raw;
  }, [params.walletNonce]);
  const requestedWalletSelectionKey = useMemo(() => {
    if (!requestedWalletId || !requestedWalletNonce) return '';
    return `${requestedWalletId}:${requestedWalletNonce}`;
  }, [requestedWalletId, requestedWalletNonce]);

  const walletCards = useMemo(() => aggregate?.items ?? [], [aggregate]);
  const walletViewMatchesCard =
    walletCards.length === 0 || walletCards[currentCardIndex]?.wallet.id === activeWallet?.id;
  const walletScreenFocused = useIsFocused();
  const notificationPanel = useWalletNotificationPanel(activeWallet?.address, walletScreenFocused && walletViewMatchesCard);
  useEffect(() => {
    resourceLoadingWalletIdRef.current = resourceLoadingWalletId;
  }, [resourceLoadingWalletId]);

  const walletCardIdsKey = useMemo(
    () => walletCards.map((item) => item.wallet.id).join('|'),
    [walletCards]
  );
  const pagerCards = useMemo(() => {
    if (walletCards.length <= 1) {
      return walletCards.map((item, logicalIndex) => ({
        item,
        logicalIndex,
        key: item.wallet.id,
      }));
    }

    return Array.from({ length: 3 }, (_, copyIndex) =>
      walletCards.map((item, logicalIndex) => ({
        item,
        logicalIndex,
        key: `${copyIndex}:${item.wallet.id}:${logicalIndex}`,
      }))
    ).flat();
  }, [walletCards]);
  const scrollPagerToCardIndex = useCallback(
    (index: number, animated = false) => {
      const walletCardsLength = walletCardsLengthRef.current;
      const pagerIndex = walletCardsLength > 1 ? walletCardsLength + index : index;

      pagerRef.current?.scrollTo({
        x: pagerIndex * cardWidth,
        animated,
      });
    },
    [cardWidth]
  );

  const markProgrammaticWalletScroll = useCallback((walletId?: string | null) => {
    const normalizedWalletId = String(walletId || '').trim();

    if (!normalizedWalletId) {
      return;
    }

    walletCardDragActiveRef.current = false;
    programmaticWalletSelectionRef.current = normalizedWalletId;
    ignoreWalletCardSnapUntilRef.current = Date.now() + 900;
  }, []);

  const clearProgrammaticWalletScroll = useCallback(() => {
    programmaticWalletSelectionRef.current = null;
    ignoreWalletCardSnapUntilRef.current = 0;
  }, []);

  const clearWalletCardSnapFallback = useCallback(() => {
    if (walletCardSnapFallbackRef.current) {
      clearTimeout(walletCardSnapFallbackRef.current);
      walletCardSnapFallbackRef.current = null;
    }
  }, []);

  useEffect(() => clearWalletCardSnapFallback, [clearWalletCardSnapFallback]);

  useEffect(() => {
    currentCardIndexRef.current = currentCardIndex;
  }, [currentCardIndex]);

  useEffect(() => {
    currentPagerIndexRef.current = currentPagerIndex;
  }, [currentPagerIndex]);

  useEffect(() => {
    walletCardsRef.current = walletCards;
    walletCardsLengthRef.current = walletCards.length;
  }, [walletCards]);

  useEffect(() => {
    activeWalletIdRef.current = activeWallet?.id ?? null;
  }, [activeWallet?.id]);


  const applyHomePreferencesState = useCallback((preferences: WalletHomePreferences) => {
    const nextVisibleIds =
      preferences.visibleTokenIds.length > 0
        ? preferences.visibleTokenIds
        : [...DEFAULT_HOME_VISIBLE_TOKEN_IDS];

    setCustomTokenCatalog((prev) =>
      areTokenCatalogsEqual(prev, preferences.customTokenCatalog)
        ? prev
        : preferences.customTokenCatalog
    );
    setHomeVisibleTokenIds((prev) =>
      areStringArraysEqual(prev, nextVisibleIds) ? prev : nextVisibleIds
    );
  }, []);

  const readHomePreferences = useCallback(async (
    walletId?: string | null,
    portfolioAssets?: PortfolioAsset[]
  ): Promise<WalletHomePreferences> => {
    const resolvedWalletId = String(walletId || '').trim();

    if (!resolvedWalletId) {
      return {
        visibleTokenIds: [...DEFAULT_HOME_VISIBLE_TOKEN_IDS],
        customTokenCatalog: [],
      };
    }

    try {
      const storageKey = buildWalletHomeVisibleTokensStorageKey(resolvedWalletId);
      const [rawVisibleIds, catalog] = await Promise.all([
        AsyncStorage.getItem(storageKey),
        getCustomTokenCatalog(resolvedWalletId).catch(() => []),
      ]);

      const safeCatalog = Array.isArray(catalog) ? catalog : [];
      const allowedCustomIds = new Set(
        safeCatalog.map((item) => String(item.id || '').trim()).filter(Boolean)
      );
      const allowedPortfolioIds = new Set(
        (portfolioAssets ?? [])
          .map((asset) => normalizeAssetTokenKey(asset))
          .filter(Boolean)
      );

      if (!rawVisibleIds) {
        return {
          visibleTokenIds: [...DEFAULT_HOME_VISIBLE_TOKEN_IDS],
          customTokenCatalog: safeCatalog,
        };
      }

      const parsed = JSON.parse(rawVisibleIds);
      const next = Array.isArray(parsed)
        ? parsed.map((value) => String(value || '').trim()).filter(Boolean)
        : [];

      const filtered = next.filter((tokenId) => {
        return (
          DEFAULT_HOME_VISIBLE_TOKEN_IDS.includes(
            tokenId as (typeof DEFAULT_HOME_VISIBLE_TOKEN_IDS)[number]
          ) ||
          allowedCustomIds.has(tokenId) ||
          allowedPortfolioIds.has(tokenId)
        );
      });

      return {
        visibleTokenIds: filtered.length > 0 ? filtered : [...DEFAULT_HOME_VISIBLE_TOKEN_IDS],
        customTokenCatalog: safeCatalog,
      };
    } catch (error) {
      console.error(error);
      return {
        visibleTokenIds: [...DEFAULT_HOME_VISIBLE_TOKEN_IDS],
        customTokenCatalog: [],
      };
    }
  }, []);

  const primeHomePreferences = useCallback(async (
    walletId?: string | null,
    portfolioAssets?: PortfolioAsset[],
    options?: { apply?: boolean }
  ) => {
    const resolvedWalletId = String(walletId || '').trim();
    const shouldApply = options?.apply !== false;

    if (!resolvedWalletId) {
      const defaults = {
        visibleTokenIds: [...DEFAULT_HOME_VISIBLE_TOKEN_IDS],
        customTokenCatalog: [],
      };

      if (shouldApply) {
        applyHomePreferencesState(defaults);
      }

      return defaults;
    }

    const cached = homePreferencesCache[resolvedWalletId];
    if (cached) {
      if (shouldApply) {
        applyHomePreferencesState(cached);
      }

      return cached;
    }

    const nextPreferences = await readHomePreferences(resolvedWalletId, portfolioAssets);

    setHomePreferencesCache((prev) => {
      const current = prev[resolvedWalletId];
      if (
        current &&
        areStringArraysEqual(current.visibleTokenIds, nextPreferences.visibleTokenIds) &&
        areTokenCatalogsEqual(current.customTokenCatalog, nextPreferences.customTokenCatalog)
      ) {
        return prev;
      }

      return {
        ...prev,
        [resolvedWalletId]: nextPreferences,
      };
    });

    if (shouldApply) {
      applyHomePreferencesState(nextPreferences);
    }

    return nextPreferences;
  }, [applyHomePreferencesState, homePreferencesCache, readHomePreferences]);

  const portfolioIndex = useWalletPortfolioIndex();
  const publishedPortfolio = activeWallet?.address ? portfolioIndex.get(activeWallet.address) : undefined;
  const resolvedActivePortfolio = useMemo(() => {
    if (!activeWallet?.id) {
      return null;
    }

    if (publishedPortfolio) return publishedPortfolio;
    if (portfolio?.address && portfolio.address === activeWallet.address) {
      return portfolio;
    }

    return portfolioCache[activeWallet.id] ?? null;
  }, [activeWallet?.address, activeWallet?.id, portfolio, portfolioCache, publishedPortfolio]);

  useEffect(() => {
    const walletId = activeWallet?.id;

    if (!walletId) {
      applyHomePreferencesState({
        visibleTokenIds: [...DEFAULT_HOME_VISIBLE_TOKEN_IDS],
        customTokenCatalog: [],
      });
      return;
    }

    const cached = homePreferencesCache[walletId];
    if (cached) {
      applyHomePreferencesState(cached);
      return;
    }

    let cancelled = false;

    void (async () => {
      const nextPreferences = await primeHomePreferences(
        walletId,
        resolvedActivePortfolio?.assets,
        { apply: false }
      );

      if (cancelled || activeWalletIdRef.current !== walletId) {
        return;
      }

      applyHomePreferencesState(nextPreferences);
    })();

    return () => {
      cancelled = true;
    };
  }, [
    activeWallet?.id,
    applyHomePreferencesState,
    homePreferencesCache,
    primeHomePreferences,
    resolvedActivePortfolio?.assets,
  ]);

  useEffect(() => {
    let cancelled = false;

    const loadVisibleTokenMeta = async () => {
      if (!activeWallet?.address) {
        if (!cancelled) {
          setVisibleTokenMetaMap((prev) =>
            Object.keys(prev).length === 0 ? prev : {}
          );
        }
        return;
      }

      const activeVisibleTokenIds =
        homeVisibleTokenIds.length > 0
          ? homeVisibleTokenIds
          : [...DEFAULT_HOME_VISIBLE_TOKEN_IDS];

      const presentIds = new Set(
        (resolvedActivePortfolio?.assets ?? []).map((asset) => normalizeAssetTokenKey(asset))
      );

      const tokenIdsToLoad = activeVisibleTokenIds.filter((tokenId) => !presentIds.has(tokenId));

      if (tokenIdsToLoad.length === 0) {
        if (!cancelled) {
          setVisibleTokenMetaMap((prev) =>
            Object.keys(prev).length === 0 ? prev : {}
          );
        }
        return;
      }

      const customCatalogIndex = new Map(
        customTokenCatalog.map((item) => [String(item.id || '').trim(), item] as const)
      );

      const entries = await Promise.all(
        tokenIdsToLoad.map(async (tokenId) => {
          try {
            const details = await getTokenDetails(activeWallet.address, tokenId, false);
            return [
              tokenId,
              {
                name: details.name,
                symbol: details.symbol,
                logo: details.logo,
              },
            ] as const;
          } catch {
            const customItem = customCatalogIndex.get(tokenId);

            const fallbackName =
              customItem?.name ||
              customItem?.abbr ||
              (tokenId === TRX_TOKEN_ID
                ? 'TRX'
                : tokenId === FOURTEEN_CONTRACT
                  ? '4TEEN'
                  : tokenId === USDT_CONTRACT
                    ? 'USDT'
                    : tokenId);

            const fallbackSymbol =
              customItem?.abbr ||
              (tokenId === TRX_TOKEN_ID
                ? 'TRX'
                : tokenId === FOURTEEN_CONTRACT
                  ? '4TEEN'
                  : tokenId === USDT_CONTRACT
                    ? 'USDT'
                    : fallbackName);

            return [
              tokenId,
              {
                name: fallbackName,
                symbol: fallbackSymbol,
                logo: customItem?.logo,
              },
            ] as const;
          }
        })
      );

      if (!cancelled) {
        const nextMetaMap = Object.fromEntries(entries);
        setVisibleTokenMetaMap((prev) =>
          areVisibleTokenMetaMapsEqual(prev, nextMetaMap) ? prev : nextMetaMap
        );
      }
    };

    void loadVisibleTokenMeta();

    return () => {
      cancelled = true;
    };
  }, [activeWallet?.address, customTokenCatalog, homeVisibleTokenIds, resolvedActivePortfolio?.assets]);


  const visibleHistoryRows = useMemo(() => {
    return buildWalletHistoryRows(sharedHistory?.items ?? []);
  }, [sharedHistory?.items]);

  const activeHistoryHasMore = Boolean(sharedHistory?.hasMore);

  const visibleHomeAssets = useMemo(() => {
    const activeVisibleTokenIds =
      homeVisibleTokenIds.length > 0
        ? homeVisibleTokenIds
        : [...DEFAULT_HOME_VISIBLE_TOKEN_IDS];

    const visibleTokenIdSet = new Set(activeVisibleTokenIds);
    const sourceAssets: PortfolioAsset[] = (resolvedActivePortfolio?.assets ?? []).filter((asset) =>
      visibleTokenIdSet.has(normalizeAssetTokenKey(asset))
    );

    const merged = [...sourceAssets];
    const customCatalogIndex = new Map(
      customTokenCatalog.map((item) => [String(item.id || '').trim(), item] as const)
    );

    if (activeWallet?.id) {
      const historyItems = sharedHistory?.items ?? [];
      const historyIndex = new Map(
        historyItems.map((item) => [normalizeHistoryTokenKey(item), item] as const)
      );

      for (const tokenId of activeVisibleTokenIds) {
        if (merged.some((asset) => normalizeAssetTokenKey(asset) === tokenId)) continue;

        const historyItem = historyIndex.get(tokenId);
        const customItem = customCatalogIndex.get(tokenId);
        const metaItem = visibleTokenMetaMap[tokenId];

        const isDefaultToken =
          tokenId === TRX_TOKEN_ID ||
          tokenId === FOURTEEN_CONTRACT ||
          tokenId === USDT_CONTRACT;

        if (!isDefaultToken && !historyItem && !customItem && !metaItem) {
          continue;
        }

        const fallbackName =
          historyItem?.tokenName ||
          metaItem?.name ||
          customItem?.name ||
          customItem?.abbr ||
          (tokenId === TRX_TOKEN_ID
            ? 'TRX'
            : tokenId === FOURTEEN_CONTRACT
              ? '4TEEN'
              : tokenId === USDT_CONTRACT
                ? 'USDT'
                : tokenId);

        const fallbackSymbol =
          historyItem?.tokenSymbol ||
          metaItem?.symbol ||
          customItem?.abbr ||
          (tokenId === TRX_TOKEN_ID
            ? 'TRX'
            : tokenId === FOURTEEN_CONTRACT
              ? '4TEEN'
              : tokenId === USDT_CONTRACT
                ? 'USDT'
                : fallbackName);

        merged.push({
          id: tokenId,
          name: fallbackName,
          symbol: fallbackSymbol,
          logo: historyItem?.tokenLogo || metaItem?.logo || customItem?.logo,
          amountDisplay: '0',
          valueDisplay: formatAdaptiveDisplayCurrency(0),
          deltaDisplay: '—',
          deltaTone: 'dim',
          amount: 0,
          valueInUsd: 0,
          priceChange24h: undefined,
          deltaUsd24h: 0,
        });
      }
    }

    const deduped = merged.filter(
      (asset, index, array) =>
        array.findIndex((entry) => normalizeAssetTokenKey(entry) === normalizeAssetTokenKey(asset)) ===
        index
    );

    if (assetSortMode === 'value') {
      deduped.sort((a, b) => {
        if (b.valueInUsd !== a.valueInUsd) return b.valueInUsd - a.valueInUsd;
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      });
    } else {
      deduped.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
      );
    }

    return deduped;
  }, [
    activeWallet?.id,
    assetSortMode,
    customTokenCatalog,
    sharedHistory?.items,
    homeVisibleTokenIds,
    resolvedActivePortfolio,
    visibleTokenMetaMap,
  ]);

  const showWatchOnlyNotice = useCallback(() => {
    notice.showSuccessNotice(
      t('Watch-only wallet. You can view balances and assets here, but sending, signing, and full wallet actions are disabled.'),
      3200
    );
  }, [notice, t]);

  const handleToggleWalletResources = useCallback(
    async (wallet: WalletMeta) => {
      if (wallet.kind === 'watch-only') {
        showWatchOnlyNotice();
        return;
      }

      const isClosing = resourceExpandedWalletId === wallet.id;
      setResourceBatteryAnimatingWalletId(wallet.id);
      setResourceBatteryPlayToken((current) => current + 1);
      setResourceBatteryFrames(isClosing ? [89, 0] : [0, 89]);
      setResourceExpandedWalletId((current) => (current === wallet.id ? null : wallet.id));

      if (resourceCache[wallet.id] || resourceLoadingWalletId === wallet.id) {
        return;
      }

      try {
        setResourceLoadingWalletId(wallet.id);
        const resources = await getAccountResources(wallet.address);
        setResourceCache((current) => ({
          ...current,
          [wallet.id]: resources,
        }));
      } catch (error) {
        console.error(error);
        notice.showErrorNotice(
          error instanceof Error ? error.message : t('Failed to load wallet resources.'),
          2400
        );
      } finally {
        setResourceLoadingWalletId((current) => (current === wallet.id ? null : current));
      }
    },
    [notice, resourceCache, resourceExpandedWalletId, resourceLoadingWalletId, showWatchOnlyNotice, t]
  );

  const handleCopyAddress = useCallback(
    async (address?: string) => {
      if (!address) return;
      copyIconScale.stopAnimation();
      copyIconScale.setValue(0.92);
      Animated.sequence([
        Animated.timing(copyIconScale, {
          toValue: 1.06,
          duration: 140,
          useNativeDriver: true,
        }),
        Animated.timing(copyIconScale, {
          toValue: 1,
          duration: 140,
          useNativeDriver: true,
        }),
      ]).start();
      await Clipboard.setStringAsync(address);
      notice.showSuccessNotice(t('Wallet address copied.'), 2200);
    },
    [copyIconScale, notice, t]
  );

  const openQrModal = useCallback(
    (wallet?: WalletMeta | null) => {
      if (!wallet?.address) return;
      notice.hideNotice();
      setQrWallet(wallet);
      setQrVisible(true);
    },
    [notice]
  );

  const closeQrModal = useCallback(() => {
    setQrVisible(false);
  }, []);

  const handleCopyQrAddress = useCallback(async () => {
    if (!qrWallet?.address) return;
    await Clipboard.setStringAsync(qrWallet.address);
    notice.showSuccessNotice(t('Wallet address copied.'), 2200);
  }, [notice, qrWallet?.address, t]);

  const ensureWalletHistoryLoaded = useCallback(
    async (wallet: WalletMeta, options?: { force?: boolean; silent?: boolean }) => {
      try {
        if (!options?.silent) setHistoryLoadingWalletId(wallet.id);
        return (await loadSharedWalletHistory(wallet.address, options))?.items ?? [];
      } catch (error) {
        if (!options?.silent && wallet.id === activeWalletIdRef.current) {
          console.error(error);
          notice.showErrorNotice(t('Wallet history failed to load.'), 2400);
        }
        return [];
      } finally {
        if (!options?.silent) setHistoryLoadingWalletId((current) => (current === wallet.id ? null : current));
      }
    },
    [notice, t]
  );

  const refreshWalletFromChain = useCallback(async (wallet: WalletMeta, includeHistory: boolean, eligible: () => boolean) => {
    return Promise.allSettled([
      getWalletPortfolio(wallet.address, { force: true }).then(snapshot => {
        if (eligible()) setPortfolioCache(prev => prev[wallet.id] === snapshot ? prev : { ...prev, [wallet.id]: snapshot });
      }),
      includeHistory ? loadSharedWalletHistory(wallet.address, { force: true }) : undefined,
    ]);
  }, []);

  const handleLoadMoreHistory = useCallback(async () => {
    if (!activeWallet?.id) return;
    if (!sharedHistory?.hasMore || !sharedHistory.nextFingerprint) return;
    if (historyLoadingMoreWalletId === activeWallet.id) return;

    try {
      setHistoryLoadingMoreWalletId(activeWallet.id);

      await loadSharedWalletHistory(activeWallet.address, { more: true });
    } catch (error) {
      console.error(error);
      notice.showErrorNotice(t('More history failed to load.'), 2200);
    } finally {
      setHistoryLoadingMoreWalletId((current) => (current === activeWallet.id ? null : current));
    }
  }, [
    activeWallet,
    sharedHistory,
    historyLoadingMoreWalletId,
    notice,
    t,
  ]);

  const load = useCallback(
    async (preferredWalletId?: string, options?: { force?: boolean }) => {
      const force = Boolean(options?.force);
      const requestId = ++walletViewRequestIdRef.current;

      try {
        setLoading(true);
        setErrorText('');

        const [nextAggregate, storedActiveWalletId] = await Promise.all([
          getAllWalletPortfolios({ force }),
          getActiveWalletId(),
        ]);
        if (walletViewRequestIdRef.current !== requestId) return;

        setAggregate(nextAggregate);

        const nextCacheFromAggregate = (nextAggregate?.items ?? []).reduce<
          Record<string, WalletPortfolioSnapshot>
        >((acc, item) => {
          if (item.portfolio) {
            acc[item.wallet.id] = item.portfolio;
          }
          return acc;
        }, {});

        setPortfolioCache((prev) => ({
          ...prev,
          ...nextCacheFromAggregate,
        }));

        const items = nextAggregate?.items ?? [];
        if (items.length === 0) {
          setActiveWallet(null);
          setPortfolio(null);
          setPortfolioLoadingWalletId(null);
          setHistoryLoadingWalletId(null);
          setHistoryLoadingMoreWalletId(null);
          currentCardIndexRef.current = 0;
          setCurrentCardIndex(0);
          setEditingWalletId(null);
          setDraftName('');

          return;
        }

        const resolvedActiveWalletId =
          preferredWalletId ??
          storedActiveWalletId ??
          items[0]?.wallet.id ??
          null;

        const foundIndex = items.findIndex((item) => item.wallet.id === resolvedActiveWalletId);
        const nextIndex = foundIndex >= 0 ? foundIndex : 0;
        const nextActiveItem = items[nextIndex] ?? items[0];
        const nextActiveWallet = nextActiveItem.wallet;
        const nextPagerIndex = items.length > 1 ? items.length + nextIndex : nextIndex;
        currentCardIndexRef.current = nextIndex;
        currentPagerIndexRef.current = nextPagerIndex;
        setCurrentCardIndex(nextIndex);
        setCurrentPagerIndex(nextPagerIndex);
        markProgrammaticWalletScroll(nextActiveWallet.id);
        requestAnimationFrame(() => {
          if (walletViewRequestIdRef.current !== requestId) return;
          markProgrammaticWalletScroll(nextActiveWallet.id);
          scrollPagerToCardIndex(nextIndex, false);
        });

        if (editingWalletId && editingWalletId !== nextActiveWallet.id) {
          setEditingWalletId(null);
          setDraftName('');
        }


        let resolvedPortfolio =
          nextActiveItem.portfolio ??
          (await getCachedWalletPortfolio(nextActiveWallet.address, {
            allowStale: true,
          })) ??
          null;
        if (walletViewRequestIdRef.current !== requestId) return;

        if (resolvedPortfolio) {
          setPortfolio(resolvedPortfolio);
          setPortfolioLoadingWalletId(null);
        } else {
          setPortfolioLoadingWalletId(nextActiveWallet.id);

          const nextPortfolio = await getWalletPortfolio(nextActiveWallet.address, { force });
          if (walletViewRequestIdRef.current !== requestId) return;
          resolvedPortfolio = nextPortfolio;
          setPortfolio(nextPortfolio);
          setPortfolioLoadingWalletId(null);

          setPortfolioCache((prev) => ({
            ...prev,
            [nextActiveWallet.id]: nextPortfolio,
          }));
        }

        const nextHomePreferences = await primeHomePreferences(
          nextActiveWallet.id,
          resolvedPortfolio?.assets ?? [],
          { apply: false }
        );

        if (walletViewRequestIdRef.current !== requestId) {
          return;
        }

        setActiveWallet(nextActiveWallet);
        applyHomePreferencesState(nextHomePreferences);

        if (contentMode === 'history') await ensureWalletHistoryLoaded(nextActiveWallet);
      } catch (error) {
        if (walletViewRequestIdRef.current !== requestId) {
          return;
        }

        console.error(error);
        setPortfolio(null);
        setPortfolioLoadingWalletId(null);
        setHistoryLoadingWalletId(null);
        setHistoryLoadingMoreWalletId(null);
        setErrorText(t('Failed to load wallet data.'));
        notice.showErrorNotice(t('Wallet state failed to load.'), 2600);
      } finally {
        if (walletViewRequestIdRef.current === requestId) {
          setLoading(false);
          setEntryLoading(false);
        }
      }
    },
    [
      applyHomePreferencesState,
      contentMode,
      editingWalletId,
      ensureWalletHistoryLoaded,
      markProgrammaticWalletScroll,
      notice,
      primeHomePreferences,


      scrollPagerToCardIndex,
      t,
    ]
  );

  const handleRefresh = useCallback(async () => {
    try {
      setRefreshing(true);

      if (activeWallet) {
        await refreshWalletFromChain(activeWallet, contentMode === 'history',
          () => activeWalletIdRef.current === activeWallet.id);
      } else await load(undefined, { force: true });
    } finally {
      setRefreshing(false);
    }
  }, [activeWallet, contentMode, load, refreshWalletFromChain]);

  useFocusEffect(
    useCallback(() => {
      if (!activeWallet?.address || contentMode !== 'history') return;
      const address = activeWallet.address;
      let alive = true;
      const refresh = () => {
        const revision = pendingHistoryRevision.current;
        void readPendingWalletOperations(address).then(data => {
          if (alive && revision === pendingHistoryRevision.current) setPendingOps({ address, data });
        }).catch(() => {});
        void readContractRelayHistory(address).then(items => {
          if (alive && revision === pendingHistoryRevision.current) setContractRelayHistory({ address, items });
        }).catch(() => {});
      };
      refresh();
      const timer = setInterval(refresh, 6000);
      return () => { alive = false; clearInterval(timer); };
    }, [activeWallet?.address, contentMode, activeChainRevision, walletDataRefreshKey])
  );

  const ensureWalletHistoryLoadedRef = useRef(ensureWalletHistoryLoaded);
  useEffect(() => { ensureWalletHistoryLoadedRef.current = ensureWalletHistoryLoaded; }, [ensureWalletHistoryLoaded]);
  useEffect(() => {
    if (!walletScreenFocused || !activeWallet || contentMode !== 'history') return;
    void ensureWalletHistoryLoadedRef.current(activeWallet, { silent: Boolean(activeChainRevision) });
  }, [activeWallet, activeChainRevision, contentMode, walletScreenFocused]);

  useFocusEffect(
    useCallback(() => {
      setEntryLoading(true);
      const pendingWalletSelectionId = consumePendingWalletSelectionId();
      const preferredWalletId =
        pendingWalletSelectionId ||
        (requestedWalletSelectionKey && consumedWalletRouteSelectionRef.current !== requestedWalletSelectionKey
          ? requestedWalletId
          : undefined);

      void loadRef.current(preferredWalletId);

      return undefined;
    }, [
      consumePendingWalletSelectionId,
      requestedWalletId,
      requestedWalletSelectionKey,
    ])
  );

  useEffect(() => {
    if (!requestedWalletSelectionKey) return;
    if (consumedWalletRouteSelectionRef.current === requestedWalletSelectionKey) return;
    if (activeWallet?.id !== requestedWalletId) return;

    consumedWalletRouteSelectionRef.current = requestedWalletSelectionKey;
    router.replace('/wallet');
  }, [activeWallet?.id, requestedWalletId, requestedWalletSelectionKey, router]);

  const loadRef = useRef(load);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    if (walletDataRefreshKey === 0) return;

    let cancelled = false;

    const refreshActiveWallet = async () => {
      const storedActiveWalletId = await getActiveWalletId().catch(() => null);
      const walletId = storedActiveWalletId || activeWalletIdRef.current;

      if (cancelled || !walletId) return;

      if (suppressNextWalletRefreshForIdRef.current === walletId) {
        suppressNextWalletRefreshForIdRef.current = null;
        return;
      }

      setHomePreferencesCache((prev) => {
        if (!(walletId in prev)) return prev;
        const next = { ...prev };
        delete next[walletId];
        return next;
      });

      await loadRef.current(walletId, { force: true });
    };

    void refreshActiveWallet();

    return () => {
      cancelled = true;
    };
  }, [walletDataRefreshKey]);

  useEffect(() => {
    if (walletCards.length === 0) {
      setPagerReady(false);
      return;
    }

    setPagerReady(false);

    requestAnimationFrame(() => {
      const walletId = walletCardsRef.current[currentCardIndexRef.current]?.wallet.id;
      markProgrammaticWalletScroll(walletId);
      scrollPagerToCardIndex(currentCardIndexRef.current, false);
      currentPagerIndexRef.current =
        walletCards.length > 1
          ? walletCards.length + currentCardIndexRef.current
          : currentCardIndexRef.current;
      setCurrentPagerIndex(currentPagerIndexRef.current);

      requestAnimationFrame(() => {
        setPagerReady(true);
      });
    });
  }, [cardWidth, markProgrammaticWalletScroll, scrollPagerToCardIndex, walletCardIdsKey, walletCards.length]);

  const handleWalletCardSnap = useCallback(
    async (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      clearWalletCardSnapFallback();
      if (cardWidth <= 0 || walletCards.length === 0) {
        walletCardDragActiveRef.current = false;
        return;
      }

      const rawIndex = Math.round(event.nativeEvent.contentOffset.x / cardWidth);
      const nextIndex =
        walletCards.length > 1
          ? ((rawIndex % walletCards.length) + walletCards.length) % walletCards.length
          : rawIndex;
      const canonicalPagerIndex =
        walletCards.length > 1 ? walletCards.length + nextIndex : nextIndex;

      const nextItem = walletCards[nextIndex];

      if (!nextItem) {
        walletCardDragActiveRef.current = false;
        return;
      }

      const programmaticWalletId = programmaticWalletSelectionRef.current;
      const isProgrammaticSnapWindow = Date.now() < ignoreWalletCardSnapUntilRef.current;
      const isUserDrag =
        walletCardDragActiveRef.current ||
        (!programmaticWalletId && nextItem.wallet.id !== activeWallet?.id);

      if (!isUserDrag) {
        const targetIndex = programmaticWalletId
          ? walletCards.findIndex((item) => item.wallet.id === programmaticWalletId)
          : nextIndex;
        const safeIndex = targetIndex >= 0 ? targetIndex : nextIndex;
        const safePagerIndex =
          walletCards.length > 1 ? walletCards.length + safeIndex : safeIndex;

        currentCardIndexRef.current = safeIndex;
        currentPagerIndexRef.current = safePagerIndex;
        setCurrentCardIndex(safeIndex);
        setCurrentPagerIndex(safePagerIndex);

        if (isProgrammaticSnapWindow || rawIndex !== safePagerIndex) {
          requestAnimationFrame(() => {
            scrollPagerToCardIndex(safeIndex, false);
          });
        }

        if (!isProgrammaticSnapWindow || nextItem.wallet.id === programmaticWalletId) {
          clearProgrammaticWalletScroll();
        }

        return;
      }

      walletCardDragActiveRef.current = false;
      clearProgrammaticWalletScroll();

      currentCardIndexRef.current = nextIndex;
      currentPagerIndexRef.current = canonicalPagerIndex;
      setCurrentCardIndex(nextIndex);
      setCurrentPagerIndex(canonicalPagerIndex);

      if (walletCards.length > 1 && rawIndex !== canonicalPagerIndex) {
        pagerRef.current?.scrollTo({
          x: canonicalPagerIndex * cardWidth,
          animated: false,
        });
      }

      if (nextItem.wallet.id === activeWallet?.id) {
        return;
      }

      if (walletSelectionInFlightRef.current === nextItem.wallet.id) {
        return;
      }

      try {
        walletSelectionInFlightRef.current = nextItem.wallet.id;
        const requestId = ++walletViewRequestIdRef.current;

        setEditingWalletId(null);
        setDraftName('');
        setResourceExpandedWalletId(null);

        suppressNextWalletRefreshForIdRef.current = nextItem.wallet.id;
        await setActiveWalletId(nextItem.wallet.id);
        if (walletViewRequestIdRef.current !== requestId) return;

        const cachedPreferences = homePreferencesCache[nextItem.wallet.id] ?? {
          visibleTokenIds: [...DEFAULT_HOME_VISIBLE_TOKEN_IDS],
          customTokenCatalog: [],
        };

        setActiveWallet(nextItem.wallet);
        applyHomePreferencesState(cachedPreferences);

        const cached =
          portfolioCache[nextItem.wallet.id] ??
          nextItem.portfolio ??
          (await getCachedWalletPortfolio(nextItem.wallet.address, { allowStale: true }));
        const nextHomePreferences = homePreferencesCache[nextItem.wallet.id]
          ? cachedPreferences
          : await primeHomePreferences(
          nextItem.wallet.id,
          cached?.assets ?? [],
          { apply: false }
        );

        if (walletViewRequestIdRef.current !== requestId) {
          return;
        }

        applyHomePreferencesState(nextHomePreferences);

        if (cached) {
          setPortfolio(cached);
          setPortfolioLoadingWalletId(null);

          setPortfolioCache((prev) => ({
            ...prev,
            [nextItem.wallet.id]: cached,
          }));
        } else {
          setPortfolio(null);
          setPortfolioLoadingWalletId(nextItem.wallet.id);

          const nextPortfolio = await getWalletPortfolio(nextItem.wallet.address);
          if (walletViewRequestIdRef.current !== requestId) {
            return;
          }
          setPortfolio(nextPortfolio);
          setPortfolioLoadingWalletId(null);

          setPortfolioCache((prev) => ({
            ...prev,
            [nextItem.wallet.id]: nextPortfolio,
          }));
        }

        if (contentMode === 'history') {
          await ensureWalletHistoryLoaded(nextItem.wallet);
        }
      } catch (error) {
        suppressNextWalletRefreshForIdRef.current = null;
        console.error(error);
        setPortfolioLoadingWalletId(null);
        setHistoryLoadingWalletId(null);
        setHistoryLoadingMoreWalletId(null);
        notice.showErrorNotice(t('Wallet switch failed.'), 2400);
      } finally {
        if (walletSelectionInFlightRef.current === nextItem.wallet.id) {
          walletSelectionInFlightRef.current = null;
        }
      }
    },
    [
      activeWallet?.id,
      applyHomePreferencesState,
      cardWidth,
      clearProgrammaticWalletScroll,
      clearWalletCardSnapFallback,
      contentMode,
      ensureWalletHistoryLoaded,
      homePreferencesCache,
      notice,
      portfolioCache,
      primeHomePreferences,

      scrollPagerToCardIndex,
      t,
      walletCards,
    ]
  );

  const handleWalletAssetPress = useCallback(() => {
    router.push('/select-wallet');
  }, [router]);

  const handleToggleHistoryMode = useCallback(async () => {
    if (!activeWallet) {
      notice.showErrorNotice(t('No active wallet selected.'), 2200);
      return;
    }

    setEditingWalletId(null);
    setDraftName('');


    if (contentMode !== 'history') {
      setContentMode('history');
      return;
    }

    setContentMode('assets');
  }, [activeWallet, contentMode, notice, t]);

  const handleToggleMoreMode = useCallback(() => {
    if (!activeWallet) {
      notice.showErrorNotice(t('No active wallet selected.'), 2200);
      return;
    }

    setEditingWalletId(null);
    setDraftName('');

    setContentMode((prev) => (prev === 'more' ? 'assets' : 'more'));
  }, [activeWallet, notice, t]);

  const handleOpenWalletOptionRoute = useCallback(
    (pathname: '/export-mnemonic' | '/backup-private-key' | '/multisig-transactions' | '/connections') => {
      if (!activeWallet) {
        notice.showErrorNotice(t('No active wallet selected.'), 2200);
        return;
      }

      if (pathname === '/export-mnemonic') {
        if (!canWalletExposeMnemonic(activeWallet)) {
          notice.showErrorNotice(t('This wallet has no seed phrase to export.'), 2400);
          return;
        }

        router.push({
          pathname,
          params: { walletId: activeWallet.id },
        });
        return;
      }

      if (pathname === '/backup-private-key') {
        if (!canWalletExposePrivateKey(activeWallet)) {
          notice.showErrorNotice(t('This wallet has no private key to export.'), 2400);
          return;
        }

        router.push({
          pathname,
          params: { walletId: activeWallet.id },
        });
        return;
      }

      router.push(pathname);
    },
    [activeWallet, notice, router, t]
  );

  const handleRenameStart = useCallback(() => {
    if (!activeWallet?.id) {
      notice.showErrorNotice(t('No active wallet selected.'), 2200);
      return;
    }

    setEditingWalletId(activeWallet.id);
    setDraftName(activeWallet.name);
  }, [activeWallet?.id, activeWallet?.name, notice, t]);

  const handleRenameCancel = useCallback(() => {
    setEditingWalletId(null);
    setDraftName('');
  }, []);

  const handleRenameSave = useCallback(async () => {
    if (!activeWallet?.id) {
      notice.showErrorNotice(t('No active wallet selected.'), 2200);
      return;
    }

    const nextName = draftName.trim();

    if (!nextName) {
      notice.showErrorNotice(t('Wallet name is required.'), 2200);
      return;
    }

      if (nextName.length > MAX_WALLET_NAME_LENGTH) {
        notice.showErrorNotice(
          t('Wallet name must be {{count}} characters or less.', { count: MAX_WALLET_NAME_LENGTH }),
          2600
        );
        return;
    }

    try {
      const updated = await renameWallet(activeWallet.id, nextName);
      setEditingWalletId(null);
      setDraftName('');
      setActiveWallet((current) =>
        current && current.id === activeWallet.id
          ? {
              ...current,
              name: updated.name,
            }
          : current
      );

      setAggregate((current) => {
        if (!current) return current;

        return {
          ...current,
          items: current.items.map((item) =>
            item.wallet.id === activeWallet.id
              ? {
                  ...item,
                  wallet: {
                    ...item.wallet,
                    name: updated.name,
                  },
                }
              : item
          ),
        };
      });

      notice.showSuccessNotice(t('Wallet renamed to {{name}}.', { name: updated.name }), 2400);
    } catch (error) {
      console.error(error);
      notice.showErrorNotice(t('Wallet rename failed.'), 2600);
    }
  }, [activeWallet, draftName, notice, t]);

  const handleHomeAction = useCallback(
    async (label: string) => {
      if (walletCardsRef.current[currentCardIndexRef.current]?.wallet.id !== activeWalletIdRef.current) {
        return;
      }
      if (activeWallet?.kind === 'watch-only' && label === 'Send') {
        const signingWallet = await ensureSigningWalletActive();

        if (!signingWallet) {
          showWatchOnlyNotice();
          return;
        }
      }

      if (label === 'Receive') {
        setReceiveAnimating(true);
        setReceivePlayToken((current) => current + 1);
        return;
      }

      if (label === 'History') {
        setHistoryAnimating(true);
        setHistoryPlayToken((current) => current + 1);
        if (contentMode === 'history') {
          setHistoryAnimationSource(WALLET_ACTION_ASSETS_TO_HISTORY_SOURCE);
          setHistoryAnimationFrames([0, 59]);
        } else {
          setHistoryAnimationSource(WALLET_ACTION_HISTORY_TO_ASSETS_SOURCE);
          setHistoryAnimationFrames([1, 59]);
        }
        return;
      }

      if (label === 'Assets') {
        await handleToggleHistoryMode();
        return;
      }

      if (label === 'More') {
        setMoreAnimating(true);
        setMorePlayToken((current) => current + 1);
        if (contentMode === 'more') {
          setMoreAnimationSource(WALLET_ACTION_ASSETS_TO_MORE_SOURCE);
          setMoreAnimationFrames([0, 59]);
        } else {
          setMoreAnimationSource(WALLET_ACTION_MORE_TO_ASSETS_SOURCE);
          setMoreAnimationFrames([1, 59]);
        }
        return;
      }

      if (label === 'Send') {
        setSendAnimating(true);
        setSendPlayToken((current) => current + 1);
        return;
      }

      if (label === 'Manage Crypto') {
        setManageCryptoAnimating(true);
        setManageCryptoPlayToken((current) => current + 1);
        return;
      }

      notice.showNeutralNotice(t('{{label}} is not live yet.', { label: t(label) }), 2200);
    },
    [
      activeWallet,
      handleToggleHistoryMode,
      contentMode,
      notice,
      showWatchOnlyNotice,
      t,
    ]
  );

  const handleOpenToken = useCallback(
    (asset: PortfolioAsset) => {
      router.push({
        pathname: '/token-details',
        params: {
          tokenId: asset.id,
        },
      });
    },
    [router]
  );

  const handleOpenHistoryItem = useCallback(
    async (item: WalletHistoryItem) => {
      try {
        await openInAppBrowser(router, item.tronscanUrl);
      } catch (error) {
        console.error(error);
        notice.showErrorNotice(t('Failed to open Tronscan.'), 2200);
      }
    },
    [notice, router, t]
  );

  const handleOpenTransactionCard = (row: WalletHistoryRenderRow, focusNote = false) => {
    if (walletCardsRef.current[currentCardIndexRef.current]?.wallet.id !== activeWalletIdRef.current) {
      return;
    }
    const target = getNoteTarget(activeWallet?.address, row.txHash);
    if (!target) { void handleOpenHistoryItem(row.openItem); return; }
    transactionCard.select({
      target, title: historyRenderTypeLabel(row), amount: row.amount,
      tokenLabel: row.tokenLabel, timeLabel: formatHistoryTime(row.timestamp),
      statusLabel: t(row.status === 'failed' ? 'Failed' : row.status === 'pending' ? 'Pending' : 'Confirmed'),
      focusNote,
    });
  };

  const handleToggleAssetSort = useCallback(() => {
    assetSortIconScale.stopAnimation();
    assetSortIconScale.setValue(0.92);
    Animated.sequence([
      Animated.timing(assetSortIconScale, {
        toValue: 1.08,
        duration: 120,
        useNativeDriver: true,
      }),
      Animated.timing(assetSortIconScale, {
        toValue: 1,
        duration: 120,
        useNativeDriver: true,
      }),
    ]).start();
    setAssetSortMode((prev) => {
      const next = prev === 'name' ? 'value' : 'name';
      notice.showNeutralNotice(
        next === 'name'
          ? t('Assets are now sorted by name.')
          : t('Assets are now sorted by value.'),
        1800
      );
      return next;
    });
  }, [assetSortIconScale, notice, t]);

  const handleRefreshTransfers = useCallback(async () => {
    if (!activeWallet) return;

    try {
      setHistoryRefreshAnimating(true);
      setHistoryRefreshPlayToken((current) => current + 1);
      await ensureWalletHistoryLoaded(activeWallet, { force: true });
    } catch (error) {
      console.error(error);
      notice.showErrorNotice(t('Transfer refresh failed.'), 2200);
    }
  }, [activeWallet, ensureWalletHistoryLoaded, notice, t]);

  const isInitialScreenLoading =
    entryLoading ||
    (loading &&
      (!aggregate ||
        !activeWallet ||
        (Boolean(aggregate?.items?.length) && !resolvedActivePortfolio)));
  useChromeLoading(isInitialScreenLoading || refreshing);
  const isActivePortfolioLoading =
    !walletViewMatchesCard ||
    (Boolean(activeWallet?.id) &&
      portfolioLoadingWalletId === activeWallet?.id &&
      !resolvedActivePortfolio);
  const isActiveHistoryLoading =
    !walletViewMatchesCard ||
    (Boolean(activeWallet?.id) && historyLoadingWalletId === activeWallet?.id);
  const isActiveHistoryLoadingMore =
    Boolean(activeWallet?.id) && historyLoadingMoreWalletId === activeWallet?.id;
  const knownManagedTokenIds = useMemo(() => {
    const ids = new Set<string>();

    for (const asset of resolvedActivePortfolio?.assets ?? []) {
      ids.add(normalizeAssetTokenKey(asset));
    }

    return Array.from(ids);
  }, [resolvedActivePortfolio?.assets]);

  const hasHiddenManagedTokens = useMemo(() => {
    if (knownManagedTokenIds.length === 0) return false;
    const visibleSet = new Set(homeVisibleTokenIds);
    return knownManagedTokenIds.some((tokenId) => !visibleSet.has(tokenId));
  }, [homeVisibleTokenIds, knownManagedTokenIds]);

  const historyButtonLabel = contentMode === 'history' ? t('Assets') : t('History');
  const moreButtonLabel = contentMode === 'more' ? t('Assets') : t('More');
  const pending = activeWallet && pendingOps?.address === activeWallet.address ? pendingOps.data : null;
  const pendingContractRelays = contractRelayHistory && activeWallet?.address === contractRelayHistory.address
    ? contractRelayHistory.items : [];
  const actOnContractRelay = (wallet: WalletMeta, item: ContractRelayHistoryItem, action: ContractRelayHistoryAction) => {
    const { address, id } = wallet;
    const active = () => activeWalletIdRef.current === id;
    const pendingMessage = t('Confirmation is pending. Do not send another payment.');
    const run = () => {
      if (!active() || cancelingHistoryRef.current) return;
      cancelingHistoryRef.current = true;
      setCancelingHistory(true);
      void (async () => {
        if (await getActiveWalletId() !== id || !active()) return;
        const result = await updateContractRelayHistory(address, item, action, { t, active, refresh: triggerWalletDataRefresh });
        if (await getActiveWalletId() !== id || !active()) return;
        if (result?.cleared || result?.paid) {
          pendingHistoryRevision.current++;
          setContractRelayHistory(current => current?.address === address ? {
            address, items: current.items.flatMap(entry => {
              if (entry.kind !== item.kind || entry.job.id !== item.job.id || entry.job.txId !== item.job.txId) return [entry];
              return result.cleared ? [] : [{ ...entry, paid: result.paid }];
            }),
          } : current);
        }
        const paid = result?.paid ?? item.paid;
        if (result?.abandoned) {
          notice.showNeutralNotice(t('Operation canceled. Nothing else will be sent.'));
        } else if (result?.state === 'confirmed' && result.message) {
          notice.showNeutralNotice(result.message);
        } else if (paid && action !== 'abandon') {
          Alert.alert(t('The paid rental could not be used. Check the original order.'),
            `${t('Resource rental')}: ${paid.orderId}\n${t('Transaction ID')}: ${paid.paymentTxId}`);
        } else if (!result || result.pending || action === 'abandon') {
          notice.showNeutralNotice(pendingMessage);
        } else if (result.state === 'cancelled') {
          notice.showNeutralNotice(t('Operation canceled. Nothing else will be sent.'));
        } else if (result.message) {
          notice.showNeutralNotice(result.message);
        }
      })().catch(() => { if (active()) notice.showNeutralNotice(pendingMessage); }).finally(() => {
        cancelingHistoryRef.current = false;
        setCancelingHistory(false);
      });
    };
    if (action === 'check') return run();
    const abandon = action === 'abandon';
    const title = t(abandon ? 'Abandon operation' : 'Cancel operation');
    Alert.alert(title, t(abandon
      ? 'Abandon this operation? The original rental payment is not refunded. Trying again may require another payment.'
      : 'Cancel this operation? Any confirmed token approval or rental payment will stay on the network.'), [
      { text: t('Back'), style: 'cancel' },
      { text: title, style: 'destructive', onPress: run },
    ]);
  };
  const cancelPendingHistory = (
    cancel: () => Promise<'canceled' | 'submitted' | 'pending' | 'changed'>,
    context: { purpose: EnergyResalePurpose; orderId?: string; operationId?: string; approvalTxId?: string },
  ) => {
    if (!activeWallet || cancelingHistoryRef.current) return;
    const { address, id } = activeWallet;
    const label = t('Cancel operation');
    Alert.alert(label, t('Cancel this operation? Any confirmed token approval or rental payment will stay on the network.'), [
      { text: t('Back'), style: 'cancel' },
      { text: label, style: 'destructive', onPress: () => {
        if (cancelingHistoryRef.current) return;
        cancelingHistoryRef.current = true;
        setCancelingHistory(true);
        void (async () => {
          if (await getActiveWalletId() !== id) return;
          const outcome = await cancel();
          if (outcome === 'canceled') {
            pendingHistoryRevision.current++;
            setPendingOps(current => {
              if (current?.address !== address) return current;
              const data = current.data;
              if (context.purpose === 'swap' && data.swap &&
                (context.orderId ? data.swap.orderId === context.orderId : data.swap.approvalTxId === context.approvalTxId)) {
                return { address, data: { ...data, swap: null } };
              }
              if (context.purpose === 'send_transfer' && data.paidSend?.orderId === context.orderId) {
                return { address, data: { ...data, paidSend: null } };
              }
              return { address, data: { ...data, contracts: data.contracts.filter(item =>
                item.purpose !== context.purpose || item.orderId !== context.orderId ||
                (context.operationId !== undefined && item.operationId !== context.operationId)) } };
            });
            if (context.orderId) {
              pendingDebits.settleRental(address, context.purpose, context.orderId);
              await operationCenter.dismiss(address, `rental:${context.orderId}`).catch(() => {});
            }
            if (await getActiveWalletId() === id) notice.showNeutralNotice(t('Operation canceled. Nothing else will be sent.'));
          } else if (outcome === 'submitted') {
            notice.showNeutralNotice(t('This transaction was already signed or sent. It cannot be canceled. Check its status.'));
          } else {
            notice.showNeutralNotice(t('We cannot verify the operation yet. Nothing was canceled. Check its status before trying again.'));
          }
        })().catch(() => notice.showNeutralNotice(
          t('We cannot verify the operation yet. Nothing was canceled. Check its status before trying again.'),
        )).finally(() => {
          cancelingHistoryRef.current = false;
          setCancelingHistory(false);
        });
      } },
    ]);
  };
  const cancelLabel = t('Cancel operation').toUpperCase();
  const sentStatus = t('This transaction was already signed or sent. It cannot be canceled. Check its status.');
  const rejectSentCancel = () => notice.showNeutralNotice(sentStatus);
  const checkHistoryContract = async (item: { purpose: EnergyResalePurpose; txId?: string; orderId?: string }, wallet: WalletMeta) => {
    try {
      const operation = t(operationLabels[item.purpose]);
      if (item.txId && /^[a-f0-9]{64}$/i.test(item.txId)) {
        const receipt = await readSolidTransferReceipt(item.txId);
        const result = receiptOutcome(receipt, item.txId, true);
        if (await getActiveWalletId() !== wallet.id) return;
        if (result === 'confirmed' || result === 'failed') {
          if (await reconcileFinalContractHistory(wallet.address, item.purpose, item.txId, receipt, result)) {
            pendingHistoryRevision.current++;
            pendingDebits.settleReceipt(wallet.address, item.purpose, item.txId, result);
            const data = await readPendingWalletOperations(wallet.address);
            setPendingOps(current => current?.address === wallet.address ? { address: wallet.address, data } : current);
            void ensureWalletHistoryLoaded(wallet, { force: true }).catch(() => {});
          }
          if (await getActiveWalletId() !== wallet.id) return;
          notice.showNeutralNotice(t(result === 'confirmed' ? '{{operation}} confirmed on TRON.' : '{{operation}} failed on TRON.',
            { operation }));
          return;
        }
        rejectSentCancel();
        return;
      }
      if (item.purpose === 'direct_buy' && !item.orderId) {
        notice.showNeutralNotice(t('The operation was not sent.'));
        return;
      }
      const quote = await getPendingEnergyRentalQuote(item.purpose, wallet.address);
      if (!quote || quote.orderId !== item.orderId || await getActiveWalletId() !== wallet.id) throw new Error();
      await verifyDeliveredRental(quote);
      if (await getActiveWalletId() === wallet.id) {
        notice.showNeutralNotice(t('Rental delivered. Reopen the original operation to continue.'));
      }
    } catch {
      if (await getActiveWalletId() === wallet.id) {
        notice.showNeutralNotice(t('We cannot verify the operation yet. Nothing was canceled. Check its status before trying again.'));
      }
    }
  };
  const pendingTokenLabel = (tokenId: string) => getBuiltInHistoryToken(tokenId)
    ?? resolvedActivePortfolio?.assets.find(asset => normalizeAssetTokenKey(asset) === tokenId)?.symbol
    ?? customTokenCatalog.find(token => token.id === tokenId)?.abbr
    ?? formatShortContract(tokenId);
  const transferHistoryTitle = (tokenId: string, amount: string, raw?: string) => {
    const decimal = amount || (raw && getBuiltInHistoryToken(tokenId) ? rawToDecimalString(raw, 6) : '');
    return [t('Unfinished transfer'), [decimal, pendingTokenLabel(tokenId)].filter(Boolean).join(' ')].join(' · ');
  };

  if (isInitialScreenLoading) {
    return <ScreenLoadingState label={t('Loading wallet...')} />;
  }

  return (
    <SafeAreaView style={styles.safe} edges={['left', 'right']}>
      <View style={styles.screen}>
        <ScreenLoadingOverlay visible={refreshing} />
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.content,
            { paddingTop: navInsets.top, paddingBottom: contentBottomInset },
          ]}
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}
          bounces
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={colors.accent}
              colors={[colors.accent]}
              progressBackgroundColor={colors.bg}
            />
          }
        >
          <ScreenBrow
            label={t('WALLET ASSET')}
            variant="linkIcon"
            onLabelPress={handleWalletAssetPress}
            labelAccessoryAnimation={{
              source: BROW_WALLET_ASSET_VIEW_SOURCE,
              frames: [0, 59],
              staticFrame: 59,
              size: 18,
              speed: 1.35,
            }}
            rightIconAnimation={{
              source: BROW_WALLET_ACCESS_SOURCE,
              frames: [0, 58],
              staticFrame: 58,
              size: 18,
              speed: 1.35,
            }}
            onRightPress={() => router.push('/wallet-access')}
          />

          {walletCards.length > 0 ? (
            <View style={styles.walletCardSection}>
              <ScrollView
                ref={pagerRef}
                horizontal
                pagingEnabled
                nestedScrollEnabled
                showsHorizontalScrollIndicator={false}
                bounces={false}
                overScrollMode="never"
                onTouchStart={() => {
                  walletCardDragActiveRef.current = true;
                }}
                onScrollBeginDrag={() => {
                  walletCardDragActiveRef.current = true;
                  clearProgrammaticWalletScroll();
                  clearWalletCardSnapFallback();
                }}
                onScroll={(event) => {
                  walletPagerOffsetXRef.current = event.nativeEvent.contentOffset.x;
                  if (
                    programmaticWalletSelectionRef.current &&
                    Date.now() >= ignoreWalletCardSnapUntilRef.current
                  ) {
                    clearProgrammaticWalletScroll();
                  }
                  if (programmaticWalletSelectionRef.current || cardWidth <= 0 || walletCards.length === 0) return;
                  const rawIndex = Math.round(event.nativeEvent.contentOffset.x / cardWidth);
                  const nextIndex = ((rawIndex % walletCards.length) + walletCards.length) % walletCards.length;
                  if (nextIndex !== currentCardIndexRef.current) {
                    currentCardIndexRef.current = nextIndex;
                    setCurrentCardIndex(nextIndex);
                  }
                  if (
                    walletCards[nextIndex]?.wallet.id !== activeWalletIdRef.current &&
                    walletSelectionInFlightRef.current !== walletCards[nextIndex]?.wallet.id
                  ) {
                    clearWalletCardSnapFallback();
                    walletCardSnapFallbackRef.current = setTimeout(() => {
                      walletCardSnapFallbackRef.current = null;
                      void handleWalletCardSnap({
                        nativeEvent: { contentOffset: { x: walletPagerOffsetXRef.current, y: 0 } },
                      } as NativeSyntheticEvent<NativeScrollEvent>);
                    }, 180);
                  }
                }}
                scrollEventThrottle={16}
                onScrollEndDrag={(event) => {
                  // iOS can finish a short swipe without firing onMomentumScrollEnd.
                  // Defer briefly so a real momentum event can take precedence.
                  walletPagerOffsetXRef.current = event.nativeEvent.contentOffset.x;
                  clearWalletCardSnapFallback();
                  walletCardSnapFallbackRef.current = setTimeout(() => {
                    walletCardSnapFallbackRef.current = null;
                    void handleWalletCardSnap({
                      nativeEvent: { contentOffset: { x: walletPagerOffsetXRef.current, y: 0 } },
                    } as NativeSyntheticEvent<NativeScrollEvent>);
                  }, 180);
                }}
                onMomentumScrollBegin={clearWalletCardSnapFallback}
                onMomentumScrollEnd={handleWalletCardSnap}
                contentContainerStyle={styles.walletPagerContent}
                style={[styles.walletPager, !pagerReady ? styles.walletPagerHidden : null]}
              >
                {pagerCards.map(({ item, key }, pagerIndex) => {
                  const wallet = item.wallet;
                  const isActive = pagerIndex === currentPagerIndex;
                  const isWatchOnly = wallet.kind === 'watch-only';
                  const resourceData = resourceCache[wallet.id] ?? null;
                  const resourcesExpanded = resourceExpandedWalletId === wallet.id;
                  const resourcesLoading = resourceLoadingWalletId === wallet.id;

                  const fallbackPortfolio = portfolioIndex.get(wallet.address) ?? portfolioCache[wallet.id] ?? item.portfolio ?? null;
                  const visiblePortfolio =
                    isActive && resolvedActivePortfolio?.address === wallet.address
                      ? resolvedActivePortfolio
                      : fallbackPortfolio;
                  const isWalletPortfolioLoading =
                    portfolioLoadingWalletId === wallet.id && !visiblePortfolio;

                  const balanceDisplay =
                    visiblePortfolio?.totalBalanceDisplay ?? formatAdaptiveDisplayCurrency(0);
                  const balanceParts = splitLeadingCurrencySymbol(balanceDisplay);
                  const deltaDisplay =
                    visiblePortfolio?.totalDeltaDisplay ??
                    `${formatAdaptiveSignedDisplayCurrency(0)} (0.00%)`;
                  const deltaTone = visiblePortfolio?.totalDeltaTone ?? 'dim';
                  const energyAvailable = getAvailableResource(
                    resourceData?.energyLimit,
                    resourceData?.energyUsed
                  );
                  const bandwidthAvailable = getAvailableResource(
                    resourceData?.bandwidthLimit,
                    resourceData?.bandwidthUsed
                  );
                  const energyAvailablePercent = getAvailableResourcePercent(
                    resourceData?.energyLimit,
                    resourceData?.energyUsed
                  );
                  const bandwidthAvailablePercent = getAvailableResourcePercent(
                    resourceData?.bandwidthLimit,
                    resourceData?.bandwidthUsed
                  );

                  return (
                    <View key={key} style={[styles.walletCardPage, { width: cardWidth }]}>
                      <View style={styles.walletCard}>
                        <View style={styles.walletNameRow}>
                          <Text
                            style={styles.walletName}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.72}
                          >
                            {wallet.name}
                          </Text>

                          <TouchableOpacity
                            activeOpacity={0.85}
                            style={styles.watchOnlyButton}
                            onPress={() => void handleToggleWalletResources(wallet)}
                          >
                            {isWatchOnly ? (
                              <WatchOnlyIcon width={18} height={18} />
                            ) : resourceBatteryAnimatingWalletId === wallet.id ? (
                              <LottieIcon
                                key={`wallet-resource-battery-${wallet.id}-${resourceBatteryPlayToken}`}
                                source={WALLET_RESOURCES_BATTERY_SOURCE}
                                size={18}
                                playToken={resourceBatteryPlayToken}
                                frames={resourceBatteryFrames}
                                speed={1.2}
                                style={styles.resourcesBatteryIcon}
                                onAnimationFinish={(isCancelled) => {
                                  if (isCancelled) {
                                    return;
                                  }

                                  if (
                                    resourceLoadingWalletIdRef.current === wallet.id &&
                                    resourceBatteryFrames[0] < resourceBatteryFrames[1]
                                  ) {
                                    requestAnimationFrame(() => {
                                      if (resourceLoadingWalletIdRef.current === wallet.id) {
                                        setResourceBatteryPlayToken((current) => current + 1);
                                        return;
                                      }

                                      setResourceBatteryAnimatingWalletId((current) =>
                                        current === wallet.id ? null : current
                                      );
                                    });
                                    return;
                                  }

                                  setResourceBatteryAnimatingWalletId((current) =>
                                    current === wallet.id ? null : current
                                  );
                                }}
                              />
                            ) : (
                              <LottieIcon
                                source={WALLET_RESOURCES_BATTERY_SOURCE}
                                size={18}
                                staticFrame={0}
                                style={styles.resourcesBatteryIcon}
                              />
                            )}
                          </TouchableOpacity>
                        </View>

                        {resourcesExpanded && !isWatchOnly ? (
                          <View style={styles.resourcesBlock}>
                            {resourcesLoading && !resourceData ? (
                              <View style={styles.resourcesLoaderRow}>
                                <ActivityIndicator color={colors.accent} size="small" />
                              </View>
                            ) : resourceData ? (
                              <>
                                <View style={styles.resourcesSummaryRow}>
                                  <Text style={[styles.resourcesSummaryText, styles.resourcesEnergyText]}>
                                    Energy ({formatResourceAmount(energyAvailable)}/
                                    {formatResourceAmount(resourceData.energyLimit)})
                                  </Text>
                                  <Text style={styles.resourcesSummaryText}>
                                    Bandwidth ({formatResourceAmount(bandwidthAvailable)}/
                                    {formatResourceAmount(resourceData.bandwidthLimit)})
                                  </Text>
                                </View>

                                <View style={styles.resourceBarsRow}>
                                  <View style={styles.resourceBarCol}>
                                    <View style={styles.resourceBarTrack}>
                                      <View
                                        style={[
                                          styles.resourceBarAvailable,
                                          { width: `${energyAvailablePercent}%` },
                                        ]}
                                      />
                                    </View>
                                  </View>

                                  <View style={styles.resourceBarCol}>
                                    <View style={styles.resourceBarTrack}>
                                      <View
                                        style={[
                                          styles.resourceBarAvailable,
                                          { width: `${bandwidthAvailablePercent}%` },
                                        ]}
                                      />
                                    </View>
                                  </View>
                                </View>
                              </>
                            ) : null}
                          </View>
                        ) : null}

                        <View style={styles.addressRow}>
                          <Text style={styles.walletAddress} numberOfLines={1} ellipsizeMode="middle">
                            {wallet.address}
                          </Text>

                          <TouchableOpacity
                            activeOpacity={0.85}
                            onPress={() => void handleCopyAddress(wallet.address)}
                            style={styles.iconActionButton}
                          >
                            <Animated.View style={{ transform: [{ scale: copyIconScale }] }}>
                              <CopyWalletSvg width={18} height={18} />
                            </Animated.View>
                          </TouchableOpacity>

                          <TouchableOpacity
                            activeOpacity={0.85}
                            onPress={() => {
                              if (wallet.kind === 'watch-only') {
                                notice.showErrorNotice(
                                  t('Make sure you have full access to this wallet. You will not be able to send anything from a watch-only wallet.'),
                                  3200
                                );
                                return;
                              }

                              setQrAnimatingWalletId(wallet.id);
                              setQrPlayToken((current) => current + 1);
                            }}
                            style={styles.iconActionButton}
                          >
                            {qrAnimatingWalletId === wallet.id ? (
                              <LottieIcon
                                key={`wallet-card-qr-${wallet.id}-${qrPlayToken}`}
                                source={WALLET_CARD_QR_SOURCE}
                                size={18}
                                playToken={qrPlayToken}
                                frames={[0, 269]}
                                speed={4.5}
                                onAnimationFinish={(isCancelled) => {
                                  setQrAnimatingWalletId((current) =>
                                    current === wallet.id ? null : current
                                  );

                                  if (!isCancelled) {
                                    openQrModal(wallet);
                                  }
                                }}
                              />
                            ) : (
                              <LottieIcon
                                source={WALLET_CARD_QR_SOURCE}
                                size={18}
                                staticFrame={269}
                              />
                            )}
                          </TouchableOpacity>
                        </View>

                        <View style={styles.balanceBlock}>
                          {isWalletPortfolioLoading ? (
                            <View style={styles.balanceLoaderWrap}>
                              <ActivityIndicator color={colors.accent} />
                            </View>
                          ) : (
                            <>
                              <View style={styles.balanceValueRow}>
                                {balanceParts.symbol ? (
                                  <Text
                                    style={styles.balanceCurrencySymbol}
                                    numberOfLines={1}
                                    adjustsFontSizeToFit
                                    minimumFontScale={0.72}
                                  >
                                    {balanceParts.symbol}
                                  </Text>
                                ) : null}
                                <Text
                                  style={styles.balanceValueAmount}
                                  numberOfLines={1}
                                  adjustsFontSizeToFit
                                  minimumFontScale={0.58}
                                >
                                  {balanceParts.amount}
                                </Text>
                              </View>

                              <Text
                                style={[
                                  styles.balanceDelta,
                                  deltaTone === 'green'
                                    ? styles.deltaGreen
                                    : deltaTone === 'red'
                                      ? styles.deltaRed
                                      : styles.deltaDim,
                                ]}
                                numberOfLines={1}
                                adjustsFontSizeToFit
                                minimumFontScale={0.72}
                              >
                                {deltaDisplay}
                              </Text>
                            </>
                          )}
                          {isActive && wallet.id === activeWallet?.id ? (
                            <WalletNotificationBell expanded={notificationPanel.expanded} unread={notificationPanel.unread}
                              animate={notificationPanel.animate} onPress={notificationPanel.toggle} />
                          ) : null}
                        </View>
                        {isActive && wallet.id === activeWallet?.id && notificationPanel.expanded ? (
                          <WalletNotificationPanel items={notificationPanel.items} />
                        ) : null}
                      </View>
                    </View>
                  );
                })}
              </ScrollView>

              {walletCards.length > 1 ? (
                <View style={styles.walletDots}>
                  {walletCards.map((item, index) => (
                    <View
                      key={item.wallet.id}
                      style={[styles.walletDot, index === currentCardIndex && styles.walletDotActive]}
                    />
                  ))}
                </View>
              ) : null}
            </View>
          ) : (
            <View style={styles.emptyWalletCard}>
              <Text style={styles.emptyWalletTitle}>{t('No wallet selected')}</Text>
              <Text style={styles.emptyWalletText}>
                {t('Add or import a wallet first, then balances, tokens and activity will appear here.')}
              </Text>

                <TouchableOpacity
                  activeOpacity={0.9}
                  style={styles.primaryButton}
                  onPress={() => router.push('/wallet-access')}
                >
                <Text style={styles.primaryButtonText}>{t('Add Wallet')}</Text>
              </TouchableOpacity>
            </View>
          )}

          {activeWallet ? <WalletOperationStatus key={activeWallet.id} wallet={activeWallet.address} /> : null}

          <View style={styles.actionsRow}>
            <View style={styles.actionEdgeSlot}>
              <ActionButton
                icon="send"
                label={t('Send')}
                onPress={() => void handleHomeAction('Send')}
                animatedSource={WALLET_ACTION_SEND_SOURCE}
                animatedFrames={[0, 59]}
                staticFrame={59}
                isAnimating={sendAnimating}
                playToken={sendPlayToken}
                onAnimationComplete={() => {
                  setSendAnimating(false);
                  router.push('/send');
                }}
              />
            </View>

            <View style={styles.actionMiddleSlot}>
              <ActionButton
                icon="receive"
                label={t('Receive')}
                onPress={() => void handleHomeAction('Receive')}
                animatedSource={WALLET_ACTION_RECEIVE_SOURCE}
                animatedFrames={[0, 59]}
                staticFrame={59}
                isAnimating={receiveAnimating}
                playToken={receivePlayToken}
                onAnimationComplete={() => {
                  setReceiveAnimating(false);
                  if (activeWallet) {
                    openQrModal(activeWallet);
                  }
                }}
              />
            </View>

            <View style={styles.actionMiddleSlot}>
              <ActionButton
                icon={contentMode === 'history' ? 'assets' : 'history'}
                label={historyButtonLabel}
                onPress={() => void handleHomeAction('History')}
                animatedSource={historyAnimationSource}
                animatedFrames={historyAnimationFrames}
                staticSource={
                  contentMode === 'history'
                    ? WALLET_ACTION_ASSET_CROSS_SOURCE
                    : WALLET_ACTION_HISTORY_TO_ASSETS_SOURCE
                }
                staticFrame={contentMode === 'history' ? 59 : 1}
                isAnimating={historyAnimating}
                playToken={historyPlayToken}
                onAnimationComplete={() => {
                  setHistoryAnimating(false);
                  void handleToggleHistoryMode();
                }}
              />
            </View>

            <View style={styles.actionEdgeSlotRight}>
              <ActionButton
                icon={contentMode === 'more' ? 'assets' : 'more'}
                label={moreButtonLabel}
                onPress={() => void handleHomeAction('More')}
                animatedSource={moreAnimationSource}
                animatedFrames={moreAnimationFrames}
                staticSource={
                  contentMode === 'more'
                    ? WALLET_ACTION_ASSET_CROSS_SOURCE
                    : WALLET_ACTION_MORE_TO_ASSETS_SOURCE
                }
                staticFrame={contentMode === 'more' ? 59 : 1}
                isAnimating={moreAnimating}
                playToken={morePlayToken}
                iconSize={30}
                onAnimationComplete={() => {
                  setMoreAnimating(false);
                  handleToggleMoreMode();
                }}
              />
            </View>
          </View>

          {errorText ? <Text style={styles.errorText}>{errorText}</Text> : null}

          {contentMode === 'assets' ? (
            <>
              <View style={styles.sectionHeaderRow}>
                <View style={styles.sectionHeaderSide}>
                  <Text style={[ui.sectionEyebrow, styles.assetsEyebrowBar]}>{t('Assets')}</Text>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    style={styles.assetsHeaderLeftButton}
                    onPress={handleToggleAssetSort}
                  >
                    <Animated.View
                      style={{
                        transform: [{ scale: assetSortIconScale }],
                      }}
                    >
                      {assetSortMode === 'value' ? (
                        <ValueSortButtonSvg width={20} height={20} />
                      ) : (
                        <AzSortButtonSvg width={20} height={20} />
                      )}
                    </Animated.View>
                  </TouchableOpacity>
                </View>

                <View style={styles.sectionHeaderSide}>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    style={styles.assetsHeaderRightButton}
                    onPress={() => void handleHomeAction('Manage Crypto')}
                  >
                    {manageCryptoAnimating ? (
                      <LottieIcon
                        key={`manage-crypto-${hasHiddenManagedTokens ? 'orange' : 'white'}-${manageCryptoPlayToken}`}
                        source={
                          hasHiddenManagedTokens
                            ? WALLET_ACTION_MANAGE_CRYPTO_ORANGE_SOURCE
                            : WALLET_ACTION_MANAGE_CRYPTO_WHITE_SOURCE
                        }
                        size={20}
                        playToken={manageCryptoPlayToken}
                        frames={[0, 59]}
                        speed={1.2}
                        onAnimationFinish={(isCancelled) => {
                          setManageCryptoAnimating(false);
                          if (!isCancelled) {
                            router.push('/manage-crypto');
                          }
                        }}
                      />
                    ) : (
                      <LottieIcon
                        source={
                          hasHiddenManagedTokens
                            ? WALLET_ACTION_MANAGE_CRYPTO_ORANGE_SOURCE
                            : WALLET_ACTION_MANAGE_CRYPTO_WHITE_SOURCE
                        }
                        size={20}
                        staticFrame={0}
                      />
                    )}
                  </TouchableOpacity>
                </View>
              </View>

              <View style={styles.assetList}>
                {isActivePortfolioLoading ? (
                  <View style={styles.assetSkeletonList}>
                    {Array.from({ length: ASSET_SKELETON_ROWS }).map((_, index) => (
                      <View key={`asset-skeleton-${index}`} style={styles.assetSkeletonRow}>
                        <View style={styles.assetSkeletonLeft}>
                          <View style={styles.assetSkeletonLogo} />
                          <View style={styles.assetSkeletonMeta}>
                            <View style={styles.assetSkeletonName} />
                            <View style={styles.assetSkeletonAmount} />
                          </View>
                        </View>

                        <View style={styles.assetSkeletonRight}>
                          <View style={styles.assetSkeletonValue} />
                          <View style={styles.assetSkeletonDelta} />
                        </View>
                      </View>
                    ))}
                  </View>
                ) : (
                  visibleHomeAssets.map((asset) => (
                    <TouchableOpacity
                      key={asset.id}
                      activeOpacity={0.9}
                      style={styles.assetRow}
                      onPress={() => handleOpenToken(asset)}
                    >
                      <View style={styles.assetLeft}>
                        {asset.logo ? (
                          <Image
                            source={{ uri: asset.logo }}
                            style={styles.assetLogo}
                            contentFit="contain"
                          />
                        ) : (
                          <View style={styles.assetFallbackLogo}>
                            <Text style={styles.assetFallbackText}>
                              {asset.symbol.slice(0, 1).toUpperCase()}
                            </Text>
                          </View>
                        )}

                        <View style={styles.assetMeta}>
                          <Text style={styles.assetName}>{asset.name}</Text>
                          <Text style={styles.assetAmount}>{asset.amountDisplay}</Text>
                        </View>
                      </View>

                      <View style={styles.assetRight}>
                        <Text
                          style={styles.assetValue}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.72}
                        >
                          {asset.valueDisplay}
                        </Text>
                        <Text
                          style={[
                            styles.assetDelta,
                            asset.deltaTone === 'green'
                              ? styles.deltaGreen
                              : asset.deltaTone === 'red'
                                ? styles.deltaRed
                                : styles.deltaDim,
                          ]}
                        >
                          {asset.deltaDisplay}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  ))
                )}
              </View>

              <TouchableOpacity
                activeOpacity={0.85}
                style={styles.manageCryptoTextButton}
                onPress={() => void handleHomeAction('Manage Crypto')}
              >
                <Text style={styles.manageCryptoText}>{t('Manage Crypto')}</Text>
              </TouchableOpacity>
            </>
          ) : contentMode === 'history' ? (
            <>
              <View style={styles.sectionHeaderRow}>
                <View style={styles.sectionHeaderSide}>
                  <Text style={[ui.sectionEyebrow, styles.historyEyebrowBar]}>{t('Transactions')}</Text>
                </View>

                <TouchableOpacity
                  activeOpacity={0.85}
                  style={styles.historyRefreshButton}
                  onPress={() => void handleRefreshTransfers()}
                  disabled={isActiveHistoryLoading}
                >
                  {isActiveHistoryLoading ? (
                    <LottieIcon
                      source={WALLET_ACTION_HISTORY_LOOP_SOURCE}
                      size={18}
                      loop
                      playToken={1}
                    />
                  ) : historyRefreshAnimating ? (
                    <LottieIcon
                      key={`history-refresh-${historyRefreshPlayToken}`}
                      source={WALLET_ACTION_HISTORY_LOOP_SOURCE}
                      size={18}
                      playToken={historyRefreshPlayToken}
                      frames={[0, 59]}
                      onAnimationFinish={() => {
                        setHistoryRefreshAnimating(false);
                      }}
                    />
                  ) : (
                    <LottieIcon
                      source={WALLET_ACTION_HISTORY_LOOP_SOURCE}
                      size={18}
                      staticFrame={0}
                    />
                  )}
                </TouchableOpacity>
              </View>

              <View style={styles.historyBlockHome}>
                {pending?.relaySwap && activeWallet ? (() => {
                  const { intent, job } = pending.relaySwap;
                  const openRelay = (showCancel = false) => router.push({ pathname: '/swap-confirm', params: {
                    historyWalletId: activeWallet.id, historyRelayId: job.id,
                    ...(showCancel ? { historyCancel: '1' } : {}),
                  } });
                  return <PendingHistoryRow title={t('Unfinished swap')}
                    details={intent ? `${intent.amount} ${pendingTokenLabel(intent.sourceTokenId)} → ${pendingTokenLabel(intent.targetTokenId)}` : undefined}
                    reference={job.orderId ? `${t('Resource rental')}: ${formatShortHash(job.orderId)}` : undefined}
                    action={t('Check status').toUpperCase()}
                    onPress={() => openRelay()}
                    cancel={cancelLabel}
                    onCancel={() => openRelay(true)}
                  />;
                })() : null}
                {pending?.swap && activeWallet ? (() => {
                  const { intent, txId, orderId, approvalOnly, operationId, approvalTxId } = pending.swap;
                  return <PendingHistoryRow title={t('Unfinished swap')}
                    details={intent ? `${intent.amount} ${pendingTokenLabel(intent.sourceTokenId)} → ${pendingTokenLabel(intent.targetTokenId)}` : undefined}
                    reference={txId ? `${t('Transaction ID')}: ${formatShortHash(txId)}`
                      : orderId ? `${t('Resource rental')}: ${formatShortHash(orderId)}`
                      : approvalTxId ? `${t('Operation: Token approval')}: ${formatShortHash(approvalTxId)}` : undefined}
                    action={t('Check status').toUpperCase()}
                    cancel={cancelLabel} busy={cancelingHistory} status={txId ? sentStatus : undefined}
                    onCancel={txId ? rejectSentCancel : () => cancelPendingHistory(() => operationId
                      ? cancelHistorySwap(activeWallet.id, operationId, orderId, approvalTxId) : Promise.resolve('changed'),
                    { purpose: 'swap', orderId, approvalTxId })}
                    onPress={txId ? () => void checkHistoryContract({ purpose: 'swap', txId, orderId }, activeWallet)
                      : () => router.push({ pathname: '/swap-confirm', params: { historyWalletId: activeWallet.id,
                      ...(orderId ? { historyOrderId: orderId } : approvalOnly
                        ? { afterApproval: '1', historyOperationId: operationId, historyApprovalTxId: approvalTxId } : {}) } })}
                  />;
                })() : null}
                {pending?.send && activeWallet ? (() => {
                  const intent = pending.send;
                  return <PendingHistoryRow
                    title={transferHistoryTitle(intent.tokenId, intent.amount, 'amountRaw' in intent ? intent.amountRaw : undefined)}
                    details={`${t('TO')}: ${formatShortContract(intent.recipient)}`}
                    reference={`${t('Transaction ID')}: ${formatShortHash(intent.txId)}`}
                    action={t('Check status').toUpperCase()}
                    cancel={cancelLabel} busy={cancelingHistory} status={sentStatus} onCancel={rejectSentCancel}
                    onPress={() => router.push({ pathname: '/send-confirm', params: {
                      tokenId: intent.tokenId, address: intent.recipient, amount: intent.amount,
                      historyWalletId: activeWallet.id, historyTxId: intent.txId,
                    } })}
                  />;
                })() : null}
                {pending?.paidSend && activeWallet ? (() => {
                  const intent = pending.paidSend;
                  return <PendingHistoryRow
                    title={transferHistoryTitle(intent.tokenId, '', intent.amountRaw)}
                    details={`${t('TO')}: ${formatShortContract(intent.recipient)}`}
                    reference={`${t('Resource rental')}: ${formatShortHash(intent.orderId)}`}
                    action={t('Check status').toUpperCase()}
                    cancel={cancelLabel} busy={cancelingHistory}
                    onCancel={() => cancelPendingHistory(
                      () => closeContractRentalFromHistory(activeWallet.address, 'send_transfer', intent.orderId),
                      { purpose: 'send_transfer', orderId: intent.orderId },
                    )}
                    onPress={async () => {
                      try {
                        let decimals = 6;
                        if (!getBuiltInHistoryToken(intent.tokenId)) {
                          const token = await getTokenDetails(activeWallet.address, intent.tokenId, false, activeWallet.id);
                          if (token.tokenId !== intent.tokenId || !Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > 255) return;
                          decimals = token.decimals;
                        }
                        if (await getActiveWalletId() !== activeWallet.id) return;
                        router.push({ pathname: '/send-confirm', params: { tokenId: intent.tokenId, address: intent.recipient,
                          amount: rawToDecimalString(intent.amountRaw, decimals),
                          historyWalletId: activeWallet.id, historyRentalOrderId: intent.orderId } });
                      } catch {
                        notice.showErrorNotice(t('The paid rental could not be used. Check the original order.'));
                      }
                    }} />;
                })() : null}
                {activeWallet && pendingContractRelays.map(item => (
                  <ContractRelayHistoryRow key={`relay:${item.kind}:${item.job.id}`} item={item} t={t} busy={cancelingHistory}
                    onAction={action => actOnContractRelay(activeWallet, item, action)} />
                ))}
                {activeWallet && pending?.contracts.map(item => (
                  <PendingHistoryRow key={item.purpose} title={t(operationLabels[item.purpose])}
                    details={item.buyAmountSun ? `${rawToDecimalString(String(item.buyAmountSun), 6)} TRX` : undefined}
                    reference={item.txId ? `${t('Transaction ID')}: ${formatShortHash(item.txId)}`
                      : item.orderId ? `${t('Resource rental')}: ${formatShortHash(item.orderId)}` : undefined}
                    action={t('Check status').toUpperCase()} onPress={() => void checkHistoryContract(item, activeWallet)}
                    cancel={cancelLabel} busy={cancelingHistory} status={item.txId ? sentStatus : undefined}
                    onCancel={item.txId ? rejectSentCancel : () => cancelPendingHistory(
                      () => item.purpose === 'direct_buy' || (item.orderId && item.operationId)
                        ? closeContractRentalFromHistory(activeWallet.address, item.purpose, item.orderId, item.operationId)
                        : Promise.resolve('changed'),
                      { purpose: item.purpose, orderId: item.orderId, operationId: item.operationId },
                    )}
                  />
                ))}
                {isActiveHistoryLoading ? (
                  <View style={styles.historySkeletonList}>
                    {Array.from({ length: HISTORY_SKELETON_ROWS }).map((_, index) => (
                      <View key={`history-skeleton-${index}`} style={styles.historySkeletonRow}>
                        <View style={styles.historySkeletonTopRow}>
                          <View style={styles.historySkeletonLeft}>
                            <View style={styles.historySkeletonTag} />
                            <View style={styles.historySkeletonCounterparty} />
                          </View>
                          <View style={styles.historySkeletonAmount} />
                        </View>

                        <View style={styles.historySkeletonTime} />

                        <View style={styles.historySkeletonBottomRow}>
                          <View style={styles.historySkeletonHash} />
                          <View style={styles.historySkeletonShare} />
                        </View>
                      </View>
                    ))}
                  </View>
                ) : visibleHistoryRows.length > 0 ? (
                  <>
                    <View style={styles.historyList}>
                      {visibleHistoryRows.map((row) => {
                        const noteTarget = getNoteTarget(activeWallet?.address, row.txHash);
                        return (
                        <View
                          key={row.id}
                          style={[styles.historyRow, historyRenderRowTone(row)]}
                        >
                          <TouchableOpacity activeOpacity={0.9} style={styles.historyMainAction} accessibilityRole="button" accessibilityLabel={`${t('Transaction details')}: ${historyRenderTypeLabel(row)}, ${row.amount} ${row.tokenLabel}`} onPress={() => handleOpenTransactionCard(row)}>
                          <View style={styles.historyTopLine}>
                            <View style={styles.historyTitleStack}>
                              <Text style={[styles.historyType, historyRenderToneStyle(row)]}>
                                {historyRenderTypeLabel(row)}
                              </Text>

                              <Text
                                style={[
                                  styles.historyCounterparty,
                                  row.isKnownContact ? styles.historyCounterpartyKnown : null,
                                ]}
                                numberOfLines={1}
                                ellipsizeMode="middle"
                              >
                                {row.description}
                              </Text>
                            </View>

                            <Text
                              style={[styles.historyAmount, historyRenderToneStyle(row)]}
                              numberOfLines={1}
                              ellipsizeMode="tail"
                            >
                              {row.amount}
                            </Text>
                          </View>

                          <View style={styles.historyMetaRow}>
                            <View style={styles.historyTokenInline}>
                              {row.openItem.tokenLogo ? (
                                <Image
                                  source={{ uri: row.openItem.tokenLogo }}
                                  style={styles.historyTokenLogo}
                                  contentFit="contain"
                                />
                              ) : null}

                              <Text
                                style={styles.historyTokenLabel}
                                numberOfLines={1}
                                ellipsizeMode="tail"
                              >
                                {row.tokenLabel}
                              </Text>
                            </View>

                            <Text style={styles.historyTime}>{formatHistoryTime(row.timestamp)}</Text>
                          </View>

                          <View style={styles.historyBottomRow}>
                            <Text style={styles.historyHash}>
                              {formatShortHash(row.txHash)}
                            </Text>

                            <View style={styles.historyBottomAction}>
                              <OpenRightIcon width={14} height={14} />
                            </View>
                          </View>
                          </TouchableOpacity>
                          {noteTarget && <HistoryNote target={noteTarget} onPress={() => handleOpenTransactionCard(row, true)} />}
                        </View>
                      ); })}
                    </View>

                    {activeHistoryHasMore ? (
                      <TouchableOpacity
                        activeOpacity={0.9}
                        style={styles.loadMoreButton}
                        onPress={() => void handleLoadMoreHistory()}
                        disabled={isActiveHistoryLoadingMore}
                      >
                        {isActiveHistoryLoadingMore ? (
                          <ActivityIndicator color={colors.accent} size="small" />
                        ) : (
                          <Text style={styles.loadMoreButtonText}>{t('Load More')}</Text>
                        )}
                      </TouchableOpacity>
                    ) : null}
                  </>
                ) : (
                  <View style={styles.historyEmpty}>
                    <Text style={styles.historyEmptyText}>{t('No transactions yet.')}</Text>
                  </View>
                )}
              </View>
            </>
          ) : (
            <>
              <View style={styles.sectionHeaderRow}>
                <View style={styles.sectionHeaderSide}>
                  <Text style={[ui.sectionEyebrow, styles.optionsEyebrowBar]}>{t('Options')}</Text>
                </View>
                <View style={styles.sectionHeaderSide} />
              </View>

              <View style={styles.optionsList}>
                {editingWalletId === activeWallet?.id ? (
                  <View style={styles.renameInlineRow}>
                    <TextInput
                      value={draftName}
                      onChangeText={(value) =>
                        setDraftName(value.slice(0, MAX_WALLET_NAME_LENGTH))
                      }
                      placeholder={t('Wallet name')}
                      placeholderTextColor={colors.textDim}
                      style={styles.renameInput}
                      autoFocus
                      maxLength={MAX_WALLET_NAME_LENGTH}
                      returnKeyType="done"
                      onSubmitEditing={() => void handleRenameSave()}
                    />

                    <TouchableOpacity
                      activeOpacity={0.85}
                      style={styles.renameIconButton}
                      onPress={handleRenameCancel}
                    >
                      <DeclineIcon width={18} height={18} />
                    </TouchableOpacity>

                    <TouchableOpacity
                      activeOpacity={0.85}
                      style={styles.renameIconButton}
                      onPress={() => void handleRenameSave()}
                    >
                      <ConfirmIcon width={18} height={18} />
                    </TouchableOpacity>
                  </View>
                ) : (
                  <TouchableOpacity
                    activeOpacity={0.9}
                    style={styles.optionRow}
                    onPress={handleRenameStart}
                  >
                    <Text style={ui.actionLabel}>{t('Rename Wallet')}</Text>
                    <OpenRightIcon width={18} height={18} />
                  </TouchableOpacity>
                )}

                {canWalletExposeMnemonic(activeWallet) ? (
                  <TouchableOpacity
                    activeOpacity={0.9}
                    style={styles.optionRow}
                    onPress={() => handleOpenWalletOptionRoute('/export-mnemonic')}
                  >
                    <Text style={ui.actionLabel}>{t('Export Mnemonic')}</Text>
                    <OpenRightIcon width={18} height={18} />
                  </TouchableOpacity>
                ) : null}

                {canWalletExposePrivateKey(activeWallet) ? (
                  <TouchableOpacity
                    activeOpacity={0.9}
                    style={styles.optionRow}
                    onPress={() => handleOpenWalletOptionRoute('/backup-private-key')}
                  >
                    <Text style={ui.actionLabel}>{t('Export Private Key')}</Text>
                    <OpenRightIcon width={18} height={18} />
                  </TouchableOpacity>
                ) : null}

                <TouchableOpacity
                  activeOpacity={0.9}
                  style={styles.optionRow}
                  onPress={() => handleOpenWalletOptionRoute('/multisig-transactions')}
                >
                  <Text style={ui.actionLabel}>{t('Multisig Transactions')}</Text>
                  <OpenRightIcon width={18} height={18} />
                </TouchableOpacity>

                <TouchableOpacity
                  activeOpacity={0.9}
                  style={styles.optionRow}
                  onPress={() => handleOpenWalletOptionRoute('/connections')}
                >
                  <Text style={ui.actionLabel}>{t('Connections')}</Text>
                  <OpenRightIcon width={18} height={18} />
                </TouchableOpacity>

                <TouchableOpacity
                  accessibilityRole="button"
                  activeOpacity={0.9}
                  style={styles.optionRow}
                  onPress={() => activeWallet && router.push({ pathname: '/delete-wallet', params: { walletId: activeWallet.id } })}
                >
                  <Text style={styles.optionRowDestructiveText}>{t('Delete this wallet')}</Text>
                  <OpenRightIcon width={18} height={18} />
                </TouchableOpacity>
              </View>
            </>
          )}
        </ScrollView>

        <TransactionCard transaction={transactionCard.selected} onClose={transactionCard.close} onOpenExplorer={() => void transactionCard.openExplorer()} />
        <AddressQrModal
          visible={qrVisible}
          walletName={qrWallet?.name}
          address={qrWallet?.address}
          onClose={closeQrModal}
          onCopy={() => {
            void handleCopyQrAddress();
          }}
        />
      </View>
    </SafeAreaView>
  );
}

function ActionButton({
  icon,
  label,
  onPress,
  animatedSource,
  animatedFrames,
  staticSource,
  staticFrame,
  isAnimating = false,
  playToken = 0,
  onAnimationComplete,
  iconSize = 28,
}: {
  icon: 'send' | 'receive' | 'history' | 'assets' | 'more';
  label: string;
  onPress: () => void;
  animatedSource?: object | number;
  animatedFrames?: [number, number];
  staticSource?: object | number;
  staticFrame?: number;
  isAnimating?: boolean;
  playToken?: number;
  onAnimationComplete?: () => void;
  iconSize?: number;
}) {
  return (
    <TouchableOpacity activeOpacity={0.9} style={styles.actionButton} onPress={onPress}>
      <View style={styles.actionIconWrap}>
        {animatedSource && animatedFrames ? (
          isAnimating ? (
            <LottieIcon
              key={`action-${label}-${playToken}`}
              source={animatedSource}
              size={iconSize}
              playToken={playToken}
              frames={animatedFrames}
              speed={1.2}
              onAnimationFinish={(isCancelled) => {
                if (!isCancelled) {
                  onAnimationComplete?.();
                }
              }}
            />
          ) : (
            <LottieIcon
              source={staticSource ?? animatedSource}
              size={iconSize}
              staticFrame={staticFrame}
            />
          )
        ) : null}
        {icon === 'send' && !animatedSource ? <SendIcon width={iconSize} height={iconSize} /> : null}
        {icon === 'receive' && !animatedSource ? <ReceiveIcon width={iconSize} height={iconSize} /> : null}
        {icon === 'history' && !animatedSource ? <HistoryIcon width={iconSize} height={iconSize} /> : null}
        {icon === 'assets' && !animatedSource ? <AssetsIcon width={iconSize} height={iconSize} /> : null}
        {icon === 'more' && !animatedSource ? <MoreIcon width={iconSize} height={iconSize} /> : null}
      </View>
      <Text style={styles.actionLabel}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.bg,
  },

  screen: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingHorizontal: layout.screenPaddingX,
  },

  screenLoaderWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },

  scroll: {
    flex: 1,
    backgroundColor: colors.bg,
  },

  content: {},

  walletAssetRow: {
    minHeight: 24,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 22,
  },

  walletAssetTitleButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 1,
  },

  walletAssetInlineArrowWrap: {
    width: 18,
    height: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },

  walletAssetAddButton: {
    minHeight: 36,
    minWidth: 36,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },

  walletAssetAddIconWrap: {
    width: 16,
    height: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },

  walletAssetEyebrow: {
    marginBottom: 0,
  },

  walletCardSection: {
    marginBottom: 18,
  },

  walletPager: {
    minHeight: 198,
  },

  walletPagerHidden: {
    opacity: 0,
  },

  walletPagerContent: {
    alignItems: 'stretch',
  },

  walletCardPage: {
    paddingRight: 0,
  },

  walletCard: {
    backgroundColor: 'rgba(255,105,0,0.08)',
    borderWidth: 1,
    borderColor: colors.lineStrong,
    borderRadius: radius.sm,
    padding: 16,
  },

  walletNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },

  walletName: {
    flex: 1,
    color: colors.white,
    fontSize: 22,
    lineHeight: 28,
    fontFamily: 'Sora_700Bold',
  },

  watchOnlyButton: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },

  resourcesBatteryIcon: {
    transform: [{ rotate: '-90deg' }],
  },

  addressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
  },

  walletAddress: {
    flex: 1,
    color: colors.textDim,
    fontSize: 12,
    lineHeight: 18,
    fontFamily: 'Sora_600SemiBold',
  },

  iconActionButton: {
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },

  balanceBlock: {
    minHeight: 92,
    justifyContent: 'flex-start',
    paddingTop: 10,
    minWidth: 0,
    paddingRight: 38,
  },

  resourcesBlock: {
    marginTop: 4,
    paddingTop: 8,
    gap: 8,
  },

  resourcesLoaderRow: {
    minHeight: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },

  resourcesSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },

  resourcesSummaryText: {
    flex: 1,
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 15,
    fontFamily: 'Sora_600SemiBold',
  },

  resourcesEnergyText: {
    color: colors.green,
  },

  resourceBarsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },

  resourceBarCol: {
    flex: 1,
  },

  resourceBarTrack: {
    height: 6,
    borderRadius: 999,
    overflow: 'hidden',
    backgroundColor: colors.red,
  },

  resourceBarAvailable: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    backgroundColor: colors.green,
    opacity: 0.95,
  },

  balanceLoaderWrap: {
    minHeight: 72,
    alignItems: 'center',
    justifyContent: 'center',
  },

  balanceValueRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 2,
    marginTop: 4,
    minWidth: 0,
  },

  balanceCurrencySymbol: {
    color: colors.accent,
    fontSize: 36,
    lineHeight: 42,
    fontFamily: 'Sora_700Bold',
    flexShrink: 1,
  },

  balanceValueAmount: {
    color: colors.white,
    fontSize: 36,
    lineHeight: 42,
    fontFamily: 'Sora_700Bold',
    flexShrink: 1,
  },

  balanceDelta: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 18,
    fontFamily: 'Sora_600SemiBold',
    minWidth: 0,
  },

  walletDots: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 10,
    marginTop: 12,
  },

  walletDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.18)',
  },

  walletDotActive: {
    backgroundColor: colors.accent,
  },

  deltaGreen: {
    color: colors.green,
  },

  deltaRed: {
    color: colors.red,
  },

  deltaDim: {
    color: colors.textDim,
  },

  emptyWalletCard: {
    backgroundColor: colors.surfaceSoft,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    borderRadius: radius.sm,
    padding: 16,
    marginBottom: 16,
  },

  emptyWalletTitle: {
    color: colors.white,
    fontSize: 20,
    lineHeight: 26,
    fontFamily: 'Sora_700Bold',
  },

  emptyWalletText: {
    marginTop: 10,
    color: colors.textDim,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: 'Sora_600SemiBold',
  },

  primaryButton: {
    marginTop: 16,
    minHeight: 52,
    borderRadius: radius.sm,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
  },

  primaryButtonText: {
    textTransform: 'uppercase',
    color: colors.white,
    fontSize: 14,
    lineHeight: 18,
    fontFamily: 'Sora_700Bold',
  },

  actionsRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: 14,
  },

  actionEdgeSlot: {
    width: 72,
    alignItems: 'flex-start',
    justifyContent: 'center',
  },

  actionEdgeSlotRight: {
    width: 72,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },

  actionMiddleSlot: {
    width: 72,
    alignItems: 'center',
    justifyContent: 'center',
  },

  actionButton: {
    width: 72,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 64,
    paddingVertical: 8,
  },

  actionIconWrap: {
    width: 52,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: -6,
    backgroundColor: 'transparent',
  },

  actionLabel: {
    color: colors.white,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_600SemiBold',
    textTransform: 'uppercase',
    textAlign: 'center',
    marginTop: -2,
    marginBottom: 2,
  },

  errorText: {
    marginBottom: 14,
    color: colors.red,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: 'Sora_600SemiBold',
  },

  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 0,
    marginTop: 0,
    marginBottom: 6,
    minHeight: 28,
  },

  sectionHeaderSide: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },

  assetsEyebrowBar: {
    marginBottom: 0,
  },

  assetsHeaderLeftButton: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },

  assetsHeaderRightButton: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },

  assetList: {
    gap: 10,
    paddingBottom: 6,
  },

  assetSkeletonList: {
    gap: 10,
  },

  assetSkeletonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.surfaceSoft,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 72,
  },

  assetSkeletonLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
    paddingRight: 12,
  },

  assetSkeletonLogo: {
    width: 38,
    height: 38,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.07)',
  },

  assetSkeletonMeta: {
    flex: 1,
    gap: 8,
  },

  assetSkeletonName: {
    width: '62%',
    height: 14,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },

  assetSkeletonAmount: {
    width: '44%',
    height: 12,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.06)',
  },

  assetSkeletonRight: {
    alignItems: 'flex-end',
    gap: 8,
    width: 96,
    flexShrink: 0,
  },

  assetSkeletonValue: {
    width: 72,
    height: 14,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },

  assetSkeletonDelta: {
    width: 56,
    height: 12,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.06)',
  },

  assetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.surfaceSoft,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 72,
  },

  assetLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
    paddingRight: 12,
  },

  assetLogo: {
    width: 38,
    height: 38,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.04)',
  },

  assetFallbackLogo: {
    width: 38,
    height: 38,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,105,0,0.12)',
    borderWidth: 1,
    borderColor: colors.line,
  },

  assetFallbackText: {
    color: colors.accent,
    fontSize: 15,
    lineHeight: 18,
    fontFamily: 'Sora_700Bold',
  },

  assetMeta: {
    flex: 1,
    gap: 4,
  },

  assetName: {
    color: colors.white,
    fontSize: 15,
    lineHeight: 20,
    fontFamily: 'Sora_700Bold',
  },

  assetAmount: {
    color: colors.textDim,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
  },

  assetRight: {
    alignItems: 'flex-end',
    gap: 4,
    flexShrink: 0,
  },

  assetValue: {
    color: colors.white,
    fontSize: 15,
    lineHeight: 20,
    fontFamily: 'Sora_700Bold',
  },

  assetDelta: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
  },

  historyEyebrowBar: {
    marginBottom: 0,
  },

  historyRefreshButton: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },

  optionsEyebrowBar: {
    marginBottom: 0,
  },

  optionsList: {
    gap: 2,
    paddingBottom: spacing[3],
  },

  optionRow: {
    minHeight: 48,
    paddingHorizontal: 4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'transparent',
  },

  optionRowDestructiveText: {
    textTransform: 'uppercase',
    color: colors.red,
    fontSize: 16,
    lineHeight: 20,
    fontFamily: 'Sora_600SemiBold',
  },

  renameInlineRow: {
    minHeight: layout.fieldHeight,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },

  renameInput: {
    flex: 1,
    minHeight: layout.fieldHeight,
    borderRadius: radius.sm,
    borderWidth: 0,
    backgroundColor: 'rgba(255,255,255,0.03)',
    paddingHorizontal: 14,
    color: colors.white,
    fontFamily: 'Sora_600SemiBold',
  },

  renameIconButton: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },

  removeHoldRow: {
    minHeight: 48,
    overflow: 'hidden',
    paddingHorizontal: 4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'transparent',
    position: 'relative',
  },

  removeHoldFill: {
    position: 'absolute',
    left: 4,
    bottom: 6,
    height: 1,
    backgroundColor: colors.red,
    opacity: 0.95,
    borderRadius: radius.pill,
  },

  removeHoldLabelActive: {
    color: colors.white,
  },

  removeHoldProgress: {
    fontSize: 14,
    lineHeight: 18,
    fontFamily: 'Sora_700Bold',
    zIndex: 2,
  },

  removeHoldArrowPlaceholder: {
    width: 18,
  },

  historyBlockHome: {
    minHeight: 318,
    gap: 10,
    paddingBottom: spacing[3],
  },

  historySkeletonList: {
    gap: 10,
  },

  historySkeletonRow: {
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.surfaceSoft,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 96,
    gap: 8,
  },

  historySkeletonTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 10,
  },

  historySkeletonLeft: {
    flex: 1,
    gap: 8,
  },

  historySkeletonTag: {
    width: 110,
    height: 16,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },

  historySkeletonCounterparty: {
    width: '72%',
    height: 14,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.06)',
  },

  historySkeletonAmount: {
    width: 84,
    height: 18,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },

  historySkeletonTime: {
    width: 132,
    height: 12,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.06)',
  },

  historySkeletonBottomRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },

  historySkeletonHash: {
    width: 120,
    height: 14,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },

  historySkeletonShare: {
    width: 14,
    height: 14,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },

  historyList: {
    gap: 8,
  },

  historyRow: {
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.bg,
    paddingHorizontal: 14,
    paddingVertical: 13,
    gap: 9,
  },

  historyMainAction: { gap: 9, minHeight: 48 },

  historyRowSend: {
    backgroundColor: 'rgba(255,48,73,0.03)',
  },

  historyRowReceive: {
    backgroundColor: 'rgba(24,224,58,0.03)',
  },

  historyRowSwap: {
    backgroundColor: 'rgba(255,105,0,0.05)',
  },

  historyRowAction: {
    backgroundColor: 'rgba(255,255,255,0.03)',
  },

  historyRowFailed: {
    backgroundColor: 'rgba(255,48,73,0.05)',
  },

  historyRowPending: {
    backgroundColor: 'rgba(255,255,255,0.03)',
  },

  historyTopLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },

  historyTitleStack: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },

  historyMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },

  historyAddressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },

  historyBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },

  historyBottomAction: {
    width: 18,
    alignItems: 'flex-end',
    justifyContent: 'center',
    flexShrink: 0,
  },

  historyType: {
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.4,
  },

  historyTypeGreen: {
    color: colors.green,
  },

  historyTypeRed: {
    color: colors.red,
  },

  historyTypeSwap: {
    color: colors.accent,
  },

  historyTypeNeutral: {
    color: colors.textDim,
  },

  historyTypeFailed: {
    color: colors.red,
  },

  historyTypePending: {
    color: colors.textDim,
  },

  pendingHistoryAction: { alignSelf: 'flex-start', minHeight: 36, justifyContent: 'center' },
  pendingHistoryTitle: {
    color: colors.white,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: 'Sora_700Bold',
  },

  historyCounterparty: {
    color: colors.textDim,
    fontSize: 13,
    lineHeight: 17,
    fontFamily: 'Sora_600SemiBold',
  },

  historyCounterpartyKnown: {
    color: colors.white,
  },

  historyAmount: {
    color: colors.white,
    fontSize: 16,
    lineHeight: 20,
    fontFamily: 'Sora_700Bold',
    textAlign: 'right',
    maxWidth: '46%',
    flexShrink: 1,
  },

  historyTime: {
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_600SemiBold',
    textAlign: 'right',
    flexShrink: 0,
  },

  historyHash: {
    flex: 1,
    color: colors.accent,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
  },

  manageCryptoTextButton: {
    alignSelf: 'center',
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    justifyContent: 'center',
    marginTop: 0,
    marginBottom: 12,
  },

  manageCryptoText: {
    textTransform: 'uppercase',
    color: colors.accent,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
  },

  historyTokenRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 6,
    flexShrink: 0,
    maxWidth: 120,
  },

  historyTokenInline: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    maxWidth: '58%',
  },

  historyTokenLogo: {
    width: 14,
    height: 14,
    borderRadius: 0,
  },

  historyTokenLabel: {
    color: colors.white,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_700Bold',
    maxWidth: 148,
  },

  historyEmpty: {
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.bg,
    paddingHorizontal: 14,
    paddingVertical: 14,
  },

  historyEmptyText: {
    color: colors.textDim,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
  },

  loadMoreButton: {
    minHeight: 48,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: 'rgba(255,105,0,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    marginTop: 2,
  },

  loadMoreButtonText: {
    textTransform: 'uppercase',
    color: colors.accent,
    fontSize: 14,
    lineHeight: 18,
    fontFamily: 'Sora_600SemiBold',
  },
});
