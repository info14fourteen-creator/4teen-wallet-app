import { useCallback } from 'react';
import { Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import ScreenBrow from '../../ui/screen-brow';
import { useNavigationInsets } from '../../ui/navigation';
import { useBottomInset } from '../../ui/use-bottom-inset';
import { useNotice } from '../../notice/notice-provider';
import { useI18n } from '../../i18n';
import { colors, layout, radius } from '../../theme/tokens';
import { getSunioSwapDisclosure } from '../../services/swap/disclosure';
import NativeSwapScreen from './swap-screen.android';

const SUNIO_URL = 'https://sun.io/#/home';

export default function SwapScreen() {
  if (process.env.EXPO_PUBLIC_IOS_NATIVE_SWAP_QA === '1') {
    return <NativeSwapScreen />;
  }
  return <ExternalSunioSwapScreen />;
}

function ExternalSunioSwapScreen() {
  const { t } = useI18n();
  const notice = useNotice();
  const navInsets = useNavigationInsets({ topExtra: 14 });
  const bottomInset = useBottomInset();
  const disclosure = getSunioSwapDisclosure();

  const openSunio = useCallback(async () => {
    try {
      await Linking.openURL(SUNIO_URL);
    } catch {
      notice.showErrorNotice(t('Failed to open website.'), 3200);
    }
  }, [notice, t]);

  return (
    <SafeAreaView style={styles.safe} edges={['left', 'right']}>
      <ScrollView contentContainerStyle={[styles.content, {
        paddingTop: navInsets.top,
        paddingBottom: bottomInset + 22,
      }]}>
        <ScreenBrow label={t('SWAP')} variant="back" />
        <View style={styles.hero}>
          <Text style={styles.eyebrow}>{t('THIRD-PARTY PROTOCOL')}</Text>
          <Text style={styles.title}>{t('Swap via SUN.io')}</Text>
          <Text style={styles.body}>{t(disclosure.providerRoleKey)}</Text>
          <Text style={styles.body}>{t(disclosure.custodyKey)}</Text>
          <Text style={styles.body}>{t(disclosure.signatureKey)}</Text>
        </View>
        <TouchableOpacity style={styles.button} onPress={() => void openSunio()} activeOpacity={0.85}>
          <Text style={styles.buttonText}>{t('Open in browser')} · SUN.io ↗</Text>
        </TouchableOpacity>
        <Text style={styles.domain}>{SUNIO_URL}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  content: { flexGrow: 1, paddingHorizontal: layout.screenPaddingX, gap: 18 },
  hero: {
    marginTop: 10, padding: 22, gap: 14, borderRadius: radius.lg,
    borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface,
  },
  eyebrow: { color: colors.accent, fontSize: 11, fontFamily: 'Sora_700Bold' },
  title: { color: colors.white, fontSize: 28, lineHeight: 35, fontFamily: 'Sora_700Bold' },
  body: { color: colors.textSoft, fontSize: 14, lineHeight: 21 },
  button: {
    minHeight: 58, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16,
    borderRadius: radius.md, backgroundColor: colors.accent,
  },
  buttonText: { color: colors.bg, fontSize: 16, fontFamily: 'Sora_700Bold', textAlign: 'center' },
  domain: { color: colors.textDim, fontSize: 11, textAlign: 'center' },
});
