import { useEffect, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useI18n } from '../i18n';
import { acceptSwapDisclosure, hasAcceptedSwapDisclosure } from '../services/swap/disclosure-consent';
import { colors, layout, radius } from '../theme/tokens';
import SunioDisclosureCard from './sunio-disclosure-card';

export function useSunioDisclosure() {
  const [accepted, setAccepted] = useState(false);
  const [visible, setVisible] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let mounted = true;
    void hasAcceptedSwapDisclosure().then((value) => {
      if (!mounted) return;
      setAccepted(value);
      setVisible(!value);
      setReady(true);
    }).catch(() => {
      if (mounted) { setVisible(true); setReady(true); }
    });
    return () => { mounted = false; };
  }, []);

  const accept = async () => {
    await acceptSwapDisclosure();
    setAccepted(true);
    setVisible(false);
  };

  return { accepted, visible, ready, open: () => setVisible(true), close: () => setVisible(false), accept };
}

export default function SunioDisclosureModal({ visible, onClose, onAccept }: {
  visible: boolean;
  onClose: () => void;
  onAccept: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const handleAccept = async () => {
    if (saving) return;
    setSaving(true);
    setError(false);
    try { await onAccept(); } catch { setError(true); } finally { setSaving(false); }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <SafeAreaView style={styles.backdrop} edges={['top', 'bottom']}>
        <View style={styles.sheet}>
          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <Text style={styles.heading}>{t('Swap via SUN.io')}</Text>
            <Text style={styles.lead}>{t('4TEEN displays SUN.io routes and lets you review and sign a transaction yourself. 4TEEN is not the exchange counterparty or custodian.')}</Text>
            <SunioDisclosureCard />
            {error ? <Text style={styles.error}>{t('Could not save your choice. Please try again.')}</Text> : null}
            <TouchableOpacity accessibilityRole="button" style={styles.accept} disabled={saving} onPress={() => void handleAccept()}>
              <Text style={styles.acceptText}>{t('I have read and agree')}</Text>
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" style={styles.later} onPress={onClose}>
              <Text style={styles.laterText}>{t('Close')}</Text>
            </TouchableOpacity>
          </ScrollView>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.78)', justifyContent: 'center', paddingHorizontal: layout.screenPaddingX },
  sheet: { maxHeight: '88%', borderRadius: radius.lg, backgroundColor: colors.surface, borderColor: colors.lineStrong, borderWidth: 1, overflow: 'hidden' },
  content: { padding: 18, paddingBottom: 24, gap: 12 },
  heading: { color: colors.white, fontSize: 22, fontFamily: 'Sora_700Bold' },
  lead: { color: colors.textSoft, fontSize: 14, lineHeight: 21 },
  error: { color: colors.accent, fontSize: 12 },
  accept: { minHeight: 52, borderRadius: radius.md, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  acceptText: { textTransform: 'uppercase', color: colors.bg, fontFamily: 'Sora_700Bold', fontSize: 14, textAlign: 'center' },
  later: { minHeight: 42, alignItems: 'center', justifyContent: 'center' },
  laterText: { textTransform: 'uppercase', color: colors.textSoft, fontSize: 13 },
});
