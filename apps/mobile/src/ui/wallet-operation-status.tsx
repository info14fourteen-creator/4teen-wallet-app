import { useEffect, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useI18n } from '../i18n';
import { operationCenter, type OperationCenterItem } from '../notice/operation-center';
import { pendingDebits } from '../services/wallet/pending-debit';
import type { EnergyResalePurpose } from '../services/energy-resale';
import { colors, radius } from '../theme/tokens';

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
  const [expanded, setExpanded] = useState(false);
  const [results, setResults] = useState<OperationCenterItem[] | null>(null);

  useEffect(() => {
    if (!expanded) return;
    let live = true;
    let revision = 0;
    const refresh = () => {
      const next = ++revision;
      void operationCenter.read(wallet).then(items => {
        if (live && revision === next) setResults(items);
      }, () => {
        if (live && revision === next) setResults([]);
      });
    };
    const unsubscribe = operationCenter.subscribe(address => { if (address === wallet) refresh(); });
    refresh();
    return () => { live = false; unsubscribe(); };
  }, [expanded, wallet]);

  return (
    <View style={styles.section}>
      {pending.length > 0 ? (
        <View style={styles.pending} accessibilityLiveRegion="polite">
          {pending.map(item => <Text key={item.key} style={styles.pendingText}>{pendingText(item, t)}</Text>)}
        </View>
      ) : null}
      <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded }} style={styles.toggle}
        onPress={() => setExpanded(previous => !previous)}>
        <Text style={styles.toggleText}>{t('Operation notifications')}</Text>
        <Text style={styles.toggleText}>{expanded ? '−' : '+'}</Text>
      </TouchableOpacity>
      {expanded && results ? (
        <View style={styles.results}>
          {results.length === 0 ? <Text style={styles.detail}>{t('No operation notifications yet.')}</Text> : null}
          {results.map(item => (
            <View key={item.key} style={styles.result}>
              <Text style={item.type === 'error' ? styles.error : styles.message}>{item.message}</Text>
              <Text style={styles.detail}>{new Date(item.timestamp).toLocaleString()}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: 10, gap: 6 },
  pending: { gap: 4, borderRadius: radius.sm, backgroundColor: colors.surface, padding: 12 },
  pendingText: { color: colors.lightCool, fontSize: 14, fontWeight: '600' },
  toggle: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 44 },
  toggleText: { color: colors.textSoft, fontSize: 14 },
  results: { borderRadius: radius.sm, backgroundColor: colors.surface, paddingHorizontal: 12, paddingVertical: 8 },
  result: { paddingVertical: 8, borderBottomColor: colors.lineSoft, borderBottomWidth: StyleSheet.hairlineWidth },
  message: { color: colors.lightCool, fontSize: 14 },
  error: { color: colors.red, fontSize: 14 },
  detail: { color: colors.textDim, fontSize: 12, marginTop: 4 },
});
