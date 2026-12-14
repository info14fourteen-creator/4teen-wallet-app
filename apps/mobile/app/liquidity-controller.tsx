import { useCallback, useMemo, useState } from 'react';
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useI18n } from '../src/i18n';
import { useNotice } from '../src/notice/notice-provider';
import {
  LEGACY_LIQUIDITY_CONTROLLER_ADDRESS,
  LEGACY_LIQUIDITY_CONTROLLER_URL,
  LIQUIDITY_BOOTSTRAPPER_CONTRACT_URL,
  LIQUIDITY_FOURTEEN_VAULT_ADDRESS,
  LIQUIDITY_FOURTEEN_VAULT_URL,
  LIQUIDITY_JUSTMONEY_PAIR_ADDRESS,
  LIQUIDITY_JUSTMONEY_PAIR_URL,
  LIQUIDITY_SUN_V4_POOL_ID,
  LIQUIDITY_SUN_V4_POOL_MANAGER_ADDRESS,
  LIQUIDITY_SUN_V4_POOL_MANAGER_URL,
  LIQUIDITY_CONTRACT_EVENTS_URL,
  LIQUIDITY_CONTROLLER_CONTRACT_URL,
  LIQUIDITY_JUSTMONEY_EXECUTOR_CONTRACT_URL,
  LIQUIDITY_SUN_V4_EXECUTOR_CONTRACT_URL,
} from '../src/config/liquidity';
import {
  LIQUIDITY_INFO_TEXT,
  LIQUIDITY_INFO_TITLE,
  formatLiquidityDate,
  formatLiquidityTrx,
  loadLiquidityControllerSnapshot,
  shortLiquidityTx,
  type LiquidityControllerSnapshot,
} from '../src/services/liquidity-controller';
import { FOURTEEN_LOGO } from '../src/services/tron/api';
import { getAllWalletPortfolios } from '../src/services/wallet/portfolio';
import { getActiveWallet, setActiveWalletId, type WalletMeta } from '../src/services/wallet/storage';
import { colors, layout, radius } from '../src/theme/tokens';
import { ui } from '../src/theme/ui';
import {
  FOOTER_NAV_BOTTOM_OFFSET,
  FOOTER_NAV_RESERVED_SPACE,
} from '../src/ui/footer-nav';
import { useNavigationInsets } from '../src/ui/navigation';
import SelectedWalletSwitcher, {
  type WalletSwitcherOption,
} from '../src/ui/selected-wallet-switcher';
import InfoToggleIcon from '../src/ui/info-toggle-icon';
import ScreenBrow from '../src/ui/screen-brow';
import ScreenLoadingOverlay from '../src/ui/screen-loading-overlay';
import ScreenLoadingState from '../src/ui/screen-loading-state';
import useChromeLoading from '../src/ui/use-chrome-loading';
import { openInAppBrowser } from '../src/utils/open-in-app-browser';
import { useWalletSession } from '../src/wallet/wallet-session';
import { formatAdaptiveDisplayCurrency } from '../src/ui/currency-format';

type WalletSwitcherItem = {
  id: string;
  name: string;
  address: string;
  kind: WalletMeta['kind'];
  balanceDisplay: string;
};

function shortenAddress(address: string) {
  const value = String(address || '').trim();
  if (!value) return '—';
  if (value.length <= 12) return value;
  return `${value.slice(0, 6)}...${value.slice(-6)}`;
}

export default function LiquidityControllerScreen() {
  const router = useRouter();
  const { t } = useI18n();
  const notice = useNotice();
  const { setPendingWalletSelectionId } = useWalletSession();
  const navInsets = useNavigationInsets({ topExtra: 14 });

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [snapshot, setSnapshot] = useState<LiquidityControllerSnapshot | null>(null);
  const [activeWallet, setActiveWallet] = useState<WalletMeta | null>(null);
  const [walletChoices, setWalletChoices] = useState<WalletSwitcherItem[]>([]);
  const [walletOptionsOpen, setWalletOptionsOpen] = useState(false);
  const [switchingWalletId, setSwitchingWalletId] = useState<string | null>(null);
  const [infoExpanded, setInfoExpanded] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [errorText, setErrorText] = useState('');

  useChromeLoading((loading && !snapshot) || refreshing);

  const load = useCallback(async (options?: { silent?: boolean; force?: boolean }) => {
    const silent = options?.silent === true;

    if (!silent) {
      setLoading(true);
    }

    try {
      const [wallet, aggregate, nextSnapshot] = await Promise.all([
        getActiveWallet(),
        getAllWalletPortfolios({ force: Boolean(options?.force) }),
        loadLiquidityControllerSnapshot({ force: Boolean(options?.force) }),
      ]);

      const nextWalletChoices = aggregate.items.map((item) => ({
        id: item.wallet.id,
        name: item.wallet.name,
        address: item.wallet.address,
        kind: item.wallet.kind,
        balanceDisplay: item.portfolio?.totalBalanceDisplay ?? formatAdaptiveDisplayCurrency(0),
      }));

      setWalletChoices(nextWalletChoices);
      setActiveWallet(wallet);
      setWalletOptionsOpen(false);
      setSnapshot(nextSnapshot);
      setErrorText('');
    } catch (error) {
      console.warn(error);
      setSnapshot(null);
      setErrorText(
        error instanceof Error ? error.message : t('Failed to load liquidity controller.')
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [t]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void load({ silent: true, force: true });
  }, [load]);

  const handleToggleWalletOptions = useCallback(() => {
    if (walletChoices.length <= 1) {
      notice.showNeutralNotice(t('No other wallets available.'), 2200);
      return;
    }

    setWalletOptionsOpen((prev) => !prev);
  }, [notice, t, walletChoices.length]);

  const handleChooseWallet = useCallback(
    async (wallet: WalletSwitcherOption) => {
      try {
        setSwitchingWalletId(wallet.id);
        setWalletOptionsOpen(false);
        await setActiveWalletId(wallet.id);
        setPendingWalletSelectionId(wallet.id);
        await load({ silent: true, force: true });
      } catch (error) {
        console.warn(error);
        notice.showErrorNotice(t('Failed to switch liquidity wallet.'), 2400);
      } finally {
        setSwitchingWalletId(null);
      }
    },
    [load, notice, setPendingWalletSelectionId, t]
  );

  const handleExecute = useCallback(async () => {
    if (!activeWallet) {
      setStatusText('');
      setErrorText(t('Create or import a wallet before execution.'));
      return;
    }

    if (activeWallet.kind === 'watch-only') {
      setStatusText('');
      setErrorText(t('Liquidity execution requires a full-access wallet.'));
      return;
    }

    router.push('/liquidity-confirm');
  }, [activeWallet, router, t]);

  const visibleWalletChoices = useMemo(() => {
    return walletChoices.filter((wallet) => wallet.id !== activeWallet?.id);
  }, [activeWallet?.id, walletChoices]);
  const selectedWalletOption = useMemo(
    () => walletChoices.find((wallet) => wallet.id === activeWallet?.id) ?? null,
    [activeWallet?.id, walletChoices]
  );

  const screenStatusText =
    errorText ||
    statusText ||
    (snapshot?.historyStatus === 'unavailable' ? snapshot.historyMessage : '');
  const statusTone = errorText || snapshot?.historyStatus === 'unavailable'
    ? styles.statusDanger
    : styles.statusNeutral;
  const contractLinks = useMemo(
    () => [
      {
        label: t('Liquidity reserve'),
        address: snapshot?.controllerAddress || '',
        body: t('release rules'),
        url: LIQUIDITY_CONTROLLER_CONTRACT_URL,
      },
      {
        label: t('Bootstrapper'),
        address: snapshot?.bootstrapperAddress || '',
        body: t('vault top-up + trigger'),
        url: LIQUIDITY_BOOTSTRAPPER_CONTRACT_URL,
      },
      {
        label: t('JustMoney executor'),
        address: snapshot?.justMoneyExecutorAddress || '',
        body: t('AMM liquidity path'),
        url: LIQUIDITY_JUSTMONEY_EXECUTOR_CONTRACT_URL,
      },
      {
        label: t('SunSwap V4 executor'),
        address: snapshot?.sunV4ExecutorAddress || '',
        body: t('concentrated liquidity path'),
        url: LIQUIDITY_SUN_V4_EXECUTOR_CONTRACT_URL,
      },
      {
        label: t('JustMoney pair'),
        address: LIQUIDITY_JUSTMONEY_PAIR_ADDRESS,
        body: '4TEEN / TRX',
        url: LIQUIDITY_JUSTMONEY_PAIR_URL,
      },
      {
        label: t('SunSwap V4 Pool Manager'),
        address: LIQUIDITY_SUN_V4_POOL_MANAGER_ADDRESS,
        body: t('Manages the 4TEEN / TRX pool'),
        url: LIQUIDITY_SUN_V4_POOL_MANAGER_URL,
      },
      {
        label: 'FourteenVault',
        address: LIQUIDITY_FOURTEEN_VAULT_ADDRESS,
        body: t('4TEEN inventory for both routes'),
        url: LIQUIDITY_FOURTEEN_VAULT_URL,
      },
      {
        label: t('Legacy controller'),
        address: LEGACY_LIQUIDITY_CONTROLLER_ADDRESS,
        body: t('Transfers old TRX to the new reserve'),
        url: LEGACY_LIQUIDITY_CONTROLLER_URL,
      },
    ],
    [
      snapshot?.bootstrapperAddress,
      snapshot?.controllerAddress,
      snapshot?.justMoneyExecutorAddress,
      snapshot?.sunV4ExecutorAddress,
      t,
    ]
  );

  if (loading && !snapshot) {
    return <ScreenLoadingState label={t('Loading liquidity controller')} />;
  }

  return (
    <SafeAreaView style={styles.safe} edges={['left', 'right']}>
      <ScreenLoadingOverlay visible={refreshing || Boolean(switchingWalletId)} />
      <ScrollView
        style={styles.screen}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: navInsets.top,
            paddingBottom: FOOTER_NAV_RESERVED_SPACE + FOOTER_NAV_BOTTOM_OFFSET + 30,
          },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={colors.accent}
          />
        }
        scrollEventThrottle={16}
      >
        <ScreenBrow
          label={t('LIQUIDITY CONTROLLER')}
          variant="backLink"
          labelAccessory={<InfoToggleIcon expanded={infoExpanded} />}
          onLabelPress={() => setInfoExpanded((prev) => !prev)}
        />

        {infoExpanded ? (
          <View style={styles.infoPanel}>
            <Text style={styles.infoTitle}>{t(LIQUIDITY_INFO_TITLE)}</Text>
            <Text style={styles.infoText}>{t(LIQUIDITY_INFO_TEXT)}</Text>
          </View>
        ) : null}

        {activeWallet ? (
          <>
            <View style={styles.selectionBlock}>
              <SelectedWalletSwitcher
                wallet={{
                  id: activeWallet.id,
                  name: activeWallet.name,
                  address: activeWallet.address,
                  kind: activeWallet.kind,
                  balanceDisplay: selectedWalletOption?.balanceDisplay ?? '$0.00',
                }}
                visibleWalletChoices={visibleWalletChoices}
                walletOptionsOpen={walletOptionsOpen}
                switchingWalletId={switchingWalletId}
                onToggle={handleToggleWalletOptions}
                onChooseWallet={(wallet) => {
                  void handleChooseWallet(wallet);
                }}
              />
            </View>
          </>
        ) : (
          <View style={styles.emptyWalletCard}>
            <Image
              source={{ uri: FOURTEEN_LOGO }}
              style={styles.heroWatermark}
              contentFit="contain"
            />

            <Text style={styles.emptyWalletTitle}>{t('No wallet connected')}</Text>
            <Text style={styles.emptyWalletBody}>
              {t('Create or import a signing wallet to execute liquidity routing.')}
            </Text>
            <TouchableOpacity
              activeOpacity={0.88}
              style={styles.primaryAction}
              onPress={() => router.push('/wallet-access')}
            >
              <Text style={styles.primaryActionLabel}>{t('OPEN WALLET ACCESS')}</Text>
            </TouchableOpacity>
          </View>
        )}

        <View style={styles.heroActions}>
          <TouchableOpacity
            activeOpacity={0.88}
            style={[styles.primaryAction, !activeWallet && styles.actionDisabled]}
            disabled={!activeWallet}
            onPress={() => void handleExecute()}
          >
            <Text style={styles.primaryActionLabel}>{t('TRIGGER LIQUIDITY')}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.88}
            style={styles.secondaryAction}
            onPress={() => void openInAppBrowser(router, LIQUIDITY_CONTRACT_EVENTS_URL)}
          >
            <MaterialCommunityIcons name="open-in-new" size={18} color={colors.accent} />
          </TouchableOpacity>
        </View>

        <View style={styles.summaryRow}>
          <View style={styles.summaryCard}>
            <Text style={styles.summaryLabel}>{t('CONTROLLER')}</Text>
            <Text style={styles.summaryValueSmall}>
              {shortenAddress(snapshot?.controllerAddress || '')}
            </Text>
            <Text style={styles.summaryUnit}>{t('on-chain')}</Text>
          </View>

          <View style={styles.summaryCard}>
            <Text style={styles.summaryLabel}>{t('LAST EXECUTE')}</Text>
            <Text style={styles.summaryValueSmall}>
              {formatLiquidityDate(snapshot?.lastExecuteAt)}
            </Text>
            <Text style={styles.summaryUnit}>UTC</Text>
          </View>
        </View>

        <View style={styles.detailGrid}>
          <View style={styles.detailCard}>
            <Text style={styles.detailLabel}>{t('LATEST TRX RECEIVED')}</Text>
            <Text style={styles.detailValue}>
              {formatLiquidityTrx(snapshot?.latestReceivedTrx)}
            </Text>
            <Text style={styles.detailUnit}>TRX</Text>
          </View>

          <View style={styles.detailCard}>
            <Text style={styles.detailLabel}>{t('MIN BALANCE')}</Text>
            <Text style={styles.detailValue}>100.00</Text>
            <Text style={styles.detailUnit}>{t('TRX required')}</Text>
          </View>

          <View style={styles.detailCard}>
            <Text style={styles.detailLabel}>{t('DAILY RELEASE')}</Text>
            <Text style={[styles.detailValue, styles.detailValueAvailable]}>6.43%</Text>
            <Text style={styles.detailUnit}>{t('of controller balance')}</Text>
          </View>

          <View style={styles.detailCard}>
            <Text style={styles.detailLabel}>{t('CADENCE')}</Text>
            <Text style={styles.detailValueSmall}>{t('once per UTC day')}</Text>
            <Text style={styles.detailSubvalue}>{t('contract-enforced')}</Text>
          </View>

          <View style={styles.detailCard}>
            <Text style={styles.detailLabel}>{t('TARGET SPLIT')}</Text>
            <Text style={styles.detailValueSmall}>50 / 50</Text>
            <Text style={styles.detailSubvalue}>{t('JustMoney · SunSwap V4')}</Text>
          </View>

          <View style={styles.detailCard}>
            <Text style={styles.detailLabel}>{t('BOOTSTRAPPER')}</Text>
            <Text style={styles.detailValueSmall}>
              {shortenAddress(snapshot?.bootstrapperAddress || '')}
            </Text>
            <Text style={styles.detailSubvalue}>{t('vault top-up + trigger')}</Text>
          </View>
        </View>

        <View style={styles.contractSection}>
          <View style={styles.contractHead}>
            <Text style={styles.historyEyebrow}>{t('CONTRACT LINKS')}</Text>
          </View>

          <View style={styles.contractGrid}>
            {contractLinks.map((contract) => (
              <TouchableOpacity
                key={contract.label}
                activeOpacity={0.88}
                style={styles.contractCard}
                onPress={() => void openInAppBrowser(router, contract.url)}
              >
                <Text style={styles.contractLabel}>{contract.label}</Text>
                <Text style={styles.contractAddress}>
                  {shortenAddress(contract.address)}
                </Text>
                <View style={styles.contractMetaRow}>
                  <Text style={styles.contractBody}>{contract.body}</Text>
                  <MaterialCommunityIcons name="open-in-new" size={14} color={colors.accent} />
                </View>
              </TouchableOpacity>
            ))}
          </View>
          <View style={styles.contractCard}>
            <Text style={styles.contractLabel}>SunSwap V4 Pool ID</Text>
            <Text selectable style={styles.contractAddress}>
              {LIQUIDITY_SUN_V4_POOL_ID}
            </Text>
          </View>
        </View>

        {screenStatusText ? (
          <View style={[styles.statusCard, statusTone]}>
            <Text style={styles.statusText}>{screenStatusText}</Text>
          </View>
        ) : null}

        <View style={styles.historyHead}>
          <View>
            <Text style={styles.historyEyebrow}>{t('LIQUIDITY EXECUTIONS')}</Text>
          </View>

          <TouchableOpacity
            activeOpacity={0.85}
            style={styles.historyAction}
            accessibilityRole="button"
            accessibilityLabel={t('Open controller events')}
            onPress={() => void openInAppBrowser(router, LIQUIDITY_CONTRACT_EVENTS_URL)}
          >
            <MaterialCommunityIcons name="open-in-new" size={18} color={colors.accent} />
          </TouchableOpacity>
        </View>

        {snapshot?.executions.length ? (
          <View style={styles.historyList}>
            {snapshot.executions.map((event) => (
              <TouchableOpacity
                key={`${event.txId}:${event.timestamp}`}
                activeOpacity={0.9}
                style={styles.historyCard}
                onPress={() => void openInAppBrowser(router, event.explorerUrl)}
              >
                <View style={styles.historyTop}>
                  <View>
                    <Text style={styles.historyAmount}>
                      {formatLiquidityTrx(event.totalTrx)} TRX
                    </Text>
                    <Text style={styles.historyTx}>TX · {shortLiquidityTx(event.txId)}</Text>
                  </View>

                  <View style={styles.statusPill}>
                    <Text style={styles.statusPillText}>{t('EXECUTED')}</Text>
                  </View>
                </View>

                <View style={styles.historyMetrics}>
                  <View style={styles.historyMetricCard}>
                    <Text style={styles.historyMetricLabel}>{t('DATE')}</Text>
                    <Text style={styles.historyMetricPrimary}>
                      {formatLiquidityDate(event.timestamp)}
                    </Text>
                    <Text style={styles.historyMetricSecondary}>UTC</Text>
                  </View>

                  <View style={styles.historyMetricCard}>
                    <Text style={styles.historyMetricLabel}>{t('JUSTMONEY')}</Text>
                    <Text style={styles.historyMetricPrimary}>
                      {formatLiquidityTrx(event.justMoneyTrx)}
                    </Text>
                    <Text style={styles.historyMetricSecondary}>TRX</Text>
                  </View>

                  <View style={styles.historyMetricCard}>
                    <Text style={styles.historyMetricLabel}>SunSwap V4</Text>
                    <Text style={styles.historyMetricPrimary}>
                      {formatLiquidityTrx(event.sunIoTrx)}
                    </Text>
                    <Text style={styles.historyMetricSecondary}>TRX</Text>
                  </View>
                </View>
              </TouchableOpacity>
            ))}
          </View>
        ) : (
          <View style={styles.emptyHistoryCard}>
            <Text style={styles.emptyHistoryTitle}>{t('No liquidity executions yet.')}</Text>
            <Text style={styles.emptyHistoryBody}>
              {t('Controller execution events will appear here after the first on-chain trigger.')}
            </Text>
          </View>
        )}

        <View style={styles.historyHead}>
          <View>
            <Text style={styles.historyEyebrow}>{t('MIGRATED TRX')}</Text>
          </View>
        </View>

        {snapshot?.received.length ? (
          <View style={styles.historyList}>
            {snapshot.received.map((event) => (
              <TouchableOpacity
                key={`${event.txId}:${event.timestamp}`}
                activeOpacity={0.9}
                style={styles.historyCard}
                onPress={() => void openInAppBrowser(router, event.explorerUrl)}
              >
                <View style={styles.historyTop}>
                  <View>
                    <Text style={styles.historyAmount}>
                      {formatLiquidityTrx(event.amountTrx)} TRX
                    </Text>
                    <Text style={styles.historyTx}>TX · {shortLiquidityTx(event.txId)}</Text>
                  </View>

                  <View style={[styles.statusPill, styles.statusPillReceived]}>
                    <Text style={[styles.statusPillText, styles.statusPillTextReceived]}>
                      {t('RECEIVED')}
                    </Text>
                  </View>
                </View>

                <View style={styles.historyMetrics}>
                  <View style={styles.historyMetricCard}>
                    <Text style={styles.historyMetricLabel}>{t('DATE')}</Text>
                    <Text style={styles.historyMetricPrimary}>
                      {formatLiquidityDate(event.timestamp)}
                    </Text>
                    <Text style={styles.historyMetricSecondary}>UTC</Text>
                  </View>

                  <View style={styles.historyMetricCard}>
                    <Text style={styles.historyMetricLabel}>{t('AMOUNT')}</Text>
                    <Text style={styles.historyMetricPrimary}>
                      {formatLiquidityTrx(event.amountTrx)}
                    </Text>
                    <Text style={styles.historyMetricSecondary}>TRX</Text>
                  </View>
                </View>
              </TouchableOpacity>
            ))}
          </View>
        ) : (
          <View style={styles.emptyHistoryCard}>
            <Text style={styles.emptyHistoryTitle}>{t('No TRX received events yet.')}</Text>
            <Text style={styles.emptyHistoryBody}>
              {t('Incoming controller deposits from token sales will appear here.')}
            </Text>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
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
  },

  content: {
    paddingHorizontal: layout.screenPaddingX,
    gap: 0,
  },

  infoPanel: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceSoft,
    paddingHorizontal: 18,
    paddingVertical: 18,
    gap: 10,
    marginBottom: 16,
  },

  infoTitle: {
    ...ui.bodyStrong,
  },

  infoText: {
    ...ui.body,
    lineHeight: 25,
  },

  selectionBlock: {
    marginBottom: 16,
  },

  selectionEyebrow: {
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.4,
    marginBottom: 8,
  },

  walletCard: {
    minHeight: 86,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: 'rgba(24,224,58,0.22)',
    backgroundColor: 'rgba(24,224,58,0.06)',
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    position: 'relative',
    overflow: 'hidden',
  },

  heroWatermark: {
    position: 'absolute',
    top: 12,
    right: 20,
    width: 84,
    height: 84,
    opacity: 0.045,
  },

  walletCardText: {
    flex: 1,
    gap: 4,
  },

  walletTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },

  walletName: {
    color: colors.white,
    fontSize: 15,
    lineHeight: 20,
    fontFamily: 'Sora_700Bold',
  },

  activeBadge: {
    color: colors.green,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.4,
  },

  walletBalance: {
    color: colors.textDim,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
  },

  walletAddress: {
    color: colors.textSoft,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
  },

  walletOptionsList: {
    gap: 10,
    marginTop: -6,
    marginBottom: 16,
  },

  walletOptionRow: {
    minHeight: 86,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: 'rgba(255,105,0,0.14)',
    backgroundColor: 'rgba(255,105,0,0.04)',
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },

  walletOptionText: {
    flex: 1,
    gap: 4,
  },

  optionBalance: {
    color: colors.textDim,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
  },

  optionAddress: {
    color: colors.textSoft,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
  },

  emptyWalletCard: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceSoft,
    padding: 18,
    gap: 12,
    overflow: 'hidden',
    position: 'relative',
    marginBottom: 16,
  },

  emptyWalletTitle: {
    ...ui.titleSm,
  },

  emptyWalletBody: {
    ...ui.body,
    lineHeight: 23,
  },

  heroActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 0,
    marginBottom: 16,
  },

  primaryAction: {
    flex: 1,
    minHeight: 54,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
    paddingHorizontal: 18,
  },

  actionDisabled: {
    opacity: 0.55,
  },

  primaryActionLabel: {
    ...ui.buttonLabel,
    textTransform: 'uppercase',
  },

  secondaryAction: {
    width: 54,
    minHeight: 54,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.bg,
  },

  summaryRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 16,
  },

  summaryCard: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceSoft,
    paddingHorizontal: 16,
    paddingVertical: 16,
    gap: 6,
  },

  summaryLabel: {
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.45,
    textTransform: 'uppercase',
  },

  summaryValueSmall: {
    color: colors.white,
    fontSize: 14,
    lineHeight: 19,
    fontFamily: 'Sora_700Bold',
  },

  summaryUnit: {
    color: colors.textSoft,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
  },

  detailGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 16,
  },

  detailCard: {
    width: '48%',
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceSoft,
    paddingHorizontal: 14,
    paddingVertical: 14,
    gap: 6,
  },

  detailLabel: {
    color: colors.textDim,
    fontSize: 10,
    lineHeight: 13,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },

  detailValue: {
    color: colors.white,
    fontSize: 16,
    lineHeight: 20,
    fontFamily: 'Sora_700Bold',
  },

  detailValueSmall: {
    color: colors.white,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: 'Sora_700Bold',
  },

  detailValueAvailable: {
    color: colors.green,
  },

  detailUnit: {
    color: colors.textSoft,
    fontSize: 11,
    lineHeight: 15,
    fontFamily: 'Sora_600SemiBold',
  },

  detailSubvalue: {
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 15,
    fontFamily: 'Sora_600SemiBold',
  },

  contractSection: {
    marginBottom: 16,
  },

  contractHead: {
    marginBottom: 12,
  },

  contractGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },

  contractCard: {
    width: '48%',
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceSoft,
    paddingHorizontal: 14,
    paddingVertical: 14,
    gap: 6,
  },

  contractLabel: {
    color: colors.textDim,
    fontSize: 10,
    lineHeight: 13,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },

  contractAddress: {
    color: colors.white,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: 'Sora_700Bold',
  },

  contractMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },

  contractBody: {
    flex: 1,
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 15,
    fontFamily: 'Sora_600SemiBold',
  },

  statusCard: {
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 16,
  },

  statusDanger: {
    borderColor: withAlpha(colors.red, 0.34),
    backgroundColor: withAlpha(colors.red, 0.08),
  },

  statusNeutral: {
    borderColor: colors.line,
    backgroundColor: colors.surfaceSoft,
  },

  statusText: {
    color: colors.textSoft,
    fontSize: 13,
    lineHeight: 19,
    fontFamily: 'Sora_600SemiBold',
  },

  historyHead: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 12,
  },

  historyEyebrow: {
    ...ui.eyebrow,
  },

  historyAction: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },

  historyList: {
    gap: 12,
    marginBottom: 16,
  },

  historyCard: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceSoft,
    padding: 16,
    gap: 14,
  },

  historyTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },

  historyAmount: {
    color: colors.white,
    fontSize: 16,
    lineHeight: 20,
    fontFamily: 'Sora_700Bold',
  },

  historyTx: {
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 15,
    fontFamily: 'Sora_600SemiBold',
    marginTop: 6,
  },

  historyMetrics: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },

  historyMetricCard: {
    flexGrow: 1,
    flexBasis: '30%',
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    backgroundColor: colors.bg,
    paddingHorizontal: 12,
    paddingVertical: 11,
    gap: 5,
  },

  historyMetricLabel: {
    color: colors.textDim,
    fontSize: 10,
    lineHeight: 13,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.35,
    textTransform: 'uppercase',
  },

  historyMetricPrimary: {
    color: colors.white,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: 'Sora_700Bold',
  },

  historyMetricSecondary: {
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 15,
    fontFamily: 'Sora_600SemiBold',
  },

  statusPill: {
    minHeight: 30,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: withAlpha(colors.green, 0.36),
    backgroundColor: withAlpha(colors.green, 0.08),
  },

  statusPillReceived: {
    borderColor: withAlpha(colors.accent, 0.36),
    backgroundColor: withAlpha(colors.accent, 0.08),
  },

  statusPillText: {
    color: colors.green,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },

  statusPillTextReceived: {
    color: colors.accent,
  },

  emptyHistoryCard: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surfaceSoft,
    padding: 18,
    gap: 10,
    marginBottom: 16,
  },

  emptyHistoryTitle: {
    ...ui.bodyStrong,
  },

  emptyHistoryBody: {
    ...ui.body,
    lineHeight: 23,
  },
});

function withAlpha(color: string, alpha: number) {
  if (color.startsWith('rgb(')) {
    return color.replace('rgb(', 'rgba(').replace(')', `,${alpha})`);
  }

  return color;
}
