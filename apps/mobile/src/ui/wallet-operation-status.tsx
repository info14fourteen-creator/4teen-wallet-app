import { useEffect, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, ActivityIndicator, AppState, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { getLanguageLocaleTag, useI18n } from '../i18n';
import { operationCenter, type OperationCenterItem } from '../notice/operation-center';
import { pendingDebits } from '../services/wallet/pending-debit';
import type { EnergyResalePurpose } from '../services/energy-resale';
import { colors, radius } from '../theme/tokens';
import LottieIcon from './lottie-icon';

const bell = require('../../assets/icons/ui/wallet_notification_bell.json');

const usePendingDebits = () => useSyncExternalStore(pendingDebits.subscribe, pendingDebits.snapshot, pendingDebits.snapshot);
const pendingText = (item: { amount: string; symbol: string }, t: ReturnType<typeof useI18n>['t']) =>
  t('Pending outgoing: {{amount}}', { amount: `${item.amount} ${item.symbol}` });

export function usePendingDebitLabel(wallet: string | undefined, purpose: EnergyResalePurpose) {
  const { t } = useI18n();
  return usePendingDebits().filter(item => item.wallet === wallet && item.purpose === purpose)
    .map(item => pendingText(item, t)).join('\n');
}

export function WalletOperationStatus({ wallet }: { wallet: string }) {
  const { t } = useI18n();
  const pending = usePendingDebits().filter(item => item.wallet === wallet);
  if (!pending.length) return null;
  return (
    <View style={styles.pending} accessibilityLiveRegion="polite">
      {pending.map(item => <Text key={item.key} style={styles.pendingText}>{pendingText(item, t)}</Text>)}
    </View>
  );
}

export function useWalletNotificationPanel(wallet: string | undefined, focused: boolean) {
  const [openedWallet, setOpenedWallet] = useState<string>();
  const [snapshot, setSnapshot] = useState<{ wallet: string; items: OperationCenterItem[] }>();
  const [active, setActive] = useState(() => AppState.currentState === 'active');
  const items = wallet && snapshot?.wallet === wallet ? snapshot.items : null;
  const expanded = Boolean(focused && wallet && wallet === openedWallet);

  useEffect(() => {
    const state = AppState.addEventListener('change', next => setActive(next === 'active'));
    return () => state.remove();
  }, []);
  useEffect(() => { setOpenedWallet(undefined); }, [wallet, focused]);
  useEffect(() => {
    if (!wallet || !focused) return;
    let live = true;
    let revision = 0;
    const refresh = () => {
      const next = ++revision;
      void operationCenter.read(wallet).then(items => {
        if (live && revision === next) setSnapshot({ wallet, items });
      }, () => {
        if (live && revision === next) setSnapshot({ wallet, items: [] });
      });
    };
    const unsubscribe = operationCenter.subscribe(address => { if (address === wallet) refresh(); });
    refresh();
    return () => { live = false; unsubscribe(); };
  }, [wallet, focused]);

  useEffect(() => {
    if (!wallet || !expanded || !active || !items) return;
    const keys = items.filter(item => item.unread).map(item => item.key);
    if (keys.length) void operationCenter.markRead(wallet, keys).catch(() => {});
  }, [wallet, expanded, active, items]);
  return {
    expanded,
    items,
    unread: items?.filter(item => item.unread).length ?? 0,
    animate: active && focused && !expanded,
    toggle: () => setOpenedWallet(previous => previous === wallet ? undefined : wallet),
  };
}

export function WalletNotificationBell({ expanded, unread, animate, onPress }: {
  expanded: boolean; unread: number; animate: boolean; onPress: () => void;
}) {
  const { t } = useI18n();
  const [reduceMotion, setReduceMotion] = useState(true);
  useEffect(() => {
    let live = true;
    const change = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (live) setReduceMotion(value); }).catch(() => {});
    return () => { live = false; change.remove(); };
  }, []);
  const ringing = animate && unread > 0 && !reduceMotion;
  return (
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('Operation notifications')}
      accessibilityState={{ expanded }} accessibilityValue={unread ? { text: String(unread) } : undefined}
      onPress={onPress} style={[styles.bell, expanded && styles.bellExpanded]} activeOpacity={0.8}>
      <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
        <LottieIcon key={ringing ? 'ringing' : 'idle'} source={bell} size={32} loop={ringing} progress={ringing ? undefined : 0} />
        {unread > 0 ? <View style={styles.unreadDot} /> : null}
      </View>
    </TouchableOpacity>
  );
}

export function WalletNotificationPanel({ items }: { items: OperationCenterItem[] | null }) {
  const { t, language } = useI18n();
  const dateLocale = getLanguageLocaleTag(language);
  return (
    <View style={styles.results}>
      <Text accessibilityRole="header" style={styles.title}>{t('Operation notifications')}</Text>
      {items === null ? <ActivityIndicator color={colors.accent} style={styles.loading} /> : null}
      {items?.length === 0 ? <Text style={styles.detail}>{t('No operation notifications yet.')}</Text> : null}
      {items?.map((item, index) => (
        <View key={item.key} style={[styles.result, index === items.length - 1 && styles.lastResult]}>
          <Text style={item.type === 'error' ? styles.error : styles.message}>{item.message}</Text>
          <Text style={styles.detail}>{new Date(item.timestamp).toLocaleString(dateLocale)}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  pending: { gap: 4, borderRadius: radius.sm, backgroundColor: colors.surface, padding: 12 },
  pendingText: { color: colors.lightCool, fontSize: 14, fontWeight: '600' },
  bell: { position: 'absolute', right: 10, bottom: 10, alignItems: 'center', justifyContent: 'center',
    width: 44, height: 44, borderRadius: radius.sm, borderWidth: 1, borderColor: 'transparent' },
  bellExpanded: { borderColor: colors.lineStrong, backgroundColor: colors.surface },
  unreadDot: { position: 'absolute', right: 3, top: 4, width: 7, height: 7, borderRadius: 4, backgroundColor: colors.accent },
  results: { marginTop: 8, borderRadius: radius.sm, backgroundColor: colors.surface, borderWidth: 1,
    borderColor: colors.lineStrong, paddingHorizontal: 14, paddingVertical: 12 },
  title: { color: colors.lightCool, fontSize: 14, fontFamily: 'Sora_600SemiBold' },
  loading: { alignSelf: 'flex-start', marginTop: 8 },
  result: { paddingVertical: 8, borderBottomColor: colors.lineSoft, borderBottomWidth: StyleSheet.hairlineWidth },
  lastResult: { borderBottomWidth: 0, paddingBottom: 0 },
  message: { color: colors.lightCool, fontSize: 14 },
  error: { color: colors.red, fontSize: 14 },
  detail: { color: colors.textDim, fontSize: 12, marginTop: 4 },
});
