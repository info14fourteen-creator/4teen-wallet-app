import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useI18n, useLocaleLayout } from '../src/i18n';
import { useNotice } from '../src/notice/notice-provider';
import { listWallets, type WalletMeta } from '../src/services/wallet/storage';
import { incomingPushClientEnabled, incomingPushStatus, startOrRefreshIncomingPush, stopIncomingPush } from '../src/notice/incoming-push-subscription';
import { ProductScreen } from '../src/ui/product-shell';
import { settingsChoiceStyles as choice } from '../src/ui/settings-choice-styles';
import { ToggleOffIcon, ToggleOnIcon } from '../src/ui/ui-icons';
import { colors } from '../src/theme/tokens';

type PushStatus = Awaited<ReturnType<typeof incomingPushStatus>>;
type WalletAlert = { wallet: WalletMeta; status: PushStatus | null };
const isEnabled = (status: PushStatus | null) => status === 'on' || status === 'incoming-only';

export default function IncomingAlertsScreen() {
  const { t, language } = useI18n();
  const locale = useLocaleLayout();
  const notice = useNotice();
  const [rows, setRows] = useState<WalletAlert[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const focus = useRef<{ updated: Map<string, PushStatus | null> } | null>(null);
  const locked = useRef(new Set<string>());

  useFocusEffect(useCallback(() => {
    const session = { updated: new Map<string, PushStatus | null>() };
    focus.current = session;
    setRows(null);
    setLoadFailed(false);
    setBusy(new Set(locked.current));
    void (async () => {
      try {
        const wallets = await listWallets();
        const loaded = await Promise.all(wallets.map(async (wallet): Promise<WalletAlert> => ({
          wallet,
          status: await incomingPushStatus(wallet.address).catch(() => null),
        })));
        if (focus.current === session) {
          setRows(loaded.map(row => session.updated.has(row.wallet.address) ?
            { ...row, status: session.updated.get(row.wallet.address) ?? null } : row));
        }
      } catch {
        if (focus.current === session) setLoadFailed(true);
      }
    })();
    return () => { focus.current = null; };
  }, []));

  async function updateSubscription(wallet: WalletMeta, status: PushStatus | null, enable: boolean) {
    const session = focus.current;
    const address = wallet.address;
    if (!session || status === null || locked.current.has(address) ||
        (enable && (!incomingPushClientEnabled || wallet.kind === 'watch-only'))) return;

    locked.current.add(address);
    setBusy(new Set(locked.current));
    let nextStatus = status;
    try {
      if (!enable) {
        await stopIncomingPush(address);
        nextStatus = 'off';
      } else {
        const registered = await startOrRefreshIncomingPush(wallet, language, true, () =>
          focus.current === session && AppState.currentState !== 'background',
        );
        if (!registered) throw new Error('Push registration did not complete');
        nextStatus = 'on';
      }
    } catch {
      nextStatus = await incomingPushStatus(address).catch(() => status);
      if (focus.current === session) notice.showErrorNotice(t('Could not update incoming alerts.'));
    } finally {
      locked.current.delete(address);
      const currentFocus = focus.current;
      if (currentFocus) {
        currentFocus.updated.set(address, nextStatus);
        setRows(current => current?.map(row => row.wallet.address === address ? { ...row, status: nextStatus } : row) ?? null);
        setBusy(new Set(locked.current));
      }
    }
  }

  return (
    <ProductScreen eyebrow={t('Wallet alerts')} browVariant="back">
      <View style={choice.list}>
        <Text style={[styles.info, locale.textStart]}>{t('Get alerts for incoming transfers and confirmed or failed operations, even when the app is closed.')}</Text>
        {loadFailed ? <Text style={[styles.info, locale.textStart]}>{t('Could not update incoming alerts.')}</Text>
          : rows === null ? <ActivityIndicator color={colors.accent} />
          : !rows.length ? <Text style={[styles.info, locale.textStart]}>{t('No wallets added')}</Text>
          : rows.map(({ wallet, status }) => {
            const checked = isEnabled(status);
            const unavailable = !checked && (!incomingPushClientEnabled || wallet.kind === 'watch-only');
            const saving = busy.has(wallet.address);
            const disabled = unavailable || saving || status === null;
            const upgrade = status === 'incoming-only' && incomingPushClientEnabled && wallet.kind !== 'watch-only';
            const pending = status === 'pending';
            const extraAction = upgrade ? t('Turn on alerts') : pending ? t('Turn off alerts') : null;
            const subtitle = unavailable ? t('Incoming alerts are not available for this wallet.')
              : status === null ? t('Could not update incoming alerts.')
              : upgrade ? t('Incoming transfer alerts') : wallet.address;
            return (
              <View key={wallet.id} style={extraAction ? styles.withAction : undefined}>
                <Pressable
                  accessibilityRole="switch"
                  accessibilityLabel={wallet.name}
                  accessibilityHint={unavailable || status === null ? subtitle : undefined}
                  accessibilityState={{ checked, disabled, busy: saving }}
                  disabled={disabled}
                  style={[choice.optionCard, checked && choice.optionCardSelected]}
                  onPress={() => void updateSubscription(wallet, status, !checked)}
                >
                  <View style={[choice.optionRow, locale.rowBetween]}>
                    <View style={choice.optionText}>
                      <Text style={[choice.optionNative, locale.textStart]} numberOfLines={1}>{wallet.name}</Text>
                      <Text style={[choice.optionEnglish, locale.textStart]} numberOfLines={unavailable || status === null ? undefined : 1} ellipsizeMode="middle">{subtitle}</Text>
                    </View>
                    <View style={choice.toggleWrap}>
                      {saving ? <ActivityIndicator color={colors.accent} style={styles.spinner} />
                        : checked ? <ToggleOnIcon width={64} height={36} /> : <ToggleOffIcon width={64} height={36} />}
                    </View>
                  </View>
                </Pressable>
                {extraAction ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${extraAction}: ${wallet.name}`}
                    disabled={saving}
                    onPress={() => void updateSubscription(wallet, status, upgrade)}
                    style={styles.extraAction}
                  >
                    <Text style={[styles.extraLabel, locale.textStart]}>{extraAction}</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}
      </View>
    </ProductScreen>
  );
}

const styles = StyleSheet.create({
  info: { color: colors.textSoft, fontSize: 14, lineHeight: 21 },
  spinner: { width: 64, height: 36 },
  withAction: { gap: 2 },
  extraAction: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 16 },
  extraLabel: { color: colors.accent, fontSize: 13, fontFamily: 'Sora_600SemiBold' },
});
