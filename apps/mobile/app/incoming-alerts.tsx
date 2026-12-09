import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useI18n } from '../src/i18n';
import { useNotice } from '../src/notice/notice-provider';
import { getActiveWallet, type WalletMeta } from '../src/services/wallet/storage';
import { incomingPushClientEnabled, incomingPushStatus, startOrRefreshIncomingPush, stopIncomingPush } from '../src/notice/incoming-push-subscription';
import { ProductScreen } from '../src/ui/product-shell';
import SettingsRow from '../src/ui/settings-row';
import { colors } from '../src/theme/tokens';

export default function IncomingAlertsScreen() {
  const { t, language } = useI18n();
  const notice = useNotice();
  const [wallet, setWallet] = useState<WalletMeta | null>(null);
  const [status, setStatus] = useState<Awaited<ReturnType<typeof incomingPushStatus>>>('off');
  const [busy, setBusy] = useState(false);
  const focused = useRef(false);
  const locked = useRef(false);
  useEffect(() => () => { focused.current = false; }, []);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    void getActiveWallet().then(async selected => {
      const state = selected ? await incomingPushStatus(selected.address) : 'off';
      if (focused.current) { setWallet(selected); setStatus(state); }
    }).catch(() => {});
    return () => { focused.current = false; };
  }, []));
  const canEnable = incomingPushClientEnabled && wallet && wallet.kind !== 'watch-only';
  return (
    <ProductScreen eyebrow={t('Wallet alerts')} browVariant="back">
      <View style={styles.content}>
        {wallet ? <Text style={styles.wallet}>{wallet.name}</Text> : null}
        <Text style={styles.info}>{t('Get alerts for incoming transfers and confirmed or failed operations, even when the app is closed.')}</Text>
        {wallet && (canEnable || status !== 'off') ? (
          <>
            {status !== 'off' ? (
              <SettingsRow label={t('Turn off alerts')} disabled={busy} onPress={() => {
                if (locked.current) return;
                locked.current = true;
                setBusy(true);
                void stopIncomingPush(wallet.address).then(() => setStatus('off'))
                  .catch(() => notice.showErrorNotice(t('Could not update incoming alerts.')))
                  .finally(() => { locked.current = false; setBusy(false); });
              }} />
            ) : null}
            {status === 'off' || status === 'incoming-only' ? (
              <SettingsRow label={t('Turn on alerts')} disabled={busy} onPress={() => {
                if (locked.current) return;
                locked.current = true;
                setBusy(true);
                void startOrRefreshIncomingPush(wallet, language, true, () => focused.current && AppState.currentState !== 'background')
                  .then(on => { if (!on) notice.showErrorNotice(t('Could not update incoming alerts.')); })
                  .catch(() => notice.showErrorNotice(t('Could not update incoming alerts.')))
                  .finally(() => {
                    void incomingPushStatus(wallet.address).then(setStatus).catch(() => {});
                    locked.current = false; setBusy(false);
                  });
              }} />
            ) : null}
          </>
        ) : <Text style={styles.info}>{t('Incoming alerts are not available for this wallet.')}</Text>}
      </View>
    </ProductScreen>
  );
}
const styles = StyleSheet.create({
  content: { gap: 14 },
  wallet: { color: colors.white, fontSize: 18, fontFamily: 'Sora_700Bold' },
  info: { color: colors.textSoft, fontSize: 14, lineHeight: 21 },
});
