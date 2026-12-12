import { useCallback, useRef, useState } from 'react';
import { AppState, ScrollView, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { useI18n, useLocaleLayout } from '../src/i18n';
import NumericKeypad from '../src/ui/numeric-keypad';
import { colors, layout, radius } from '../src/theme/tokens';
import { ui } from '../src/theme/ui';
import { clearPasscodeDraft, confirmPasscodeDraft, passcodeReturnPath } from '../src/security/local-auth';
import { BackspaceIcon } from '../src/ui/ui-icons';
import { useNotice } from '../src/notice/notice-provider';
import ScreenBrow from '../src/ui/screen-brow';
import { getPasscodeContentInsets, getPasscodeLayoutMode } from '../src/ui/passcode-layout';

export default function ConfirmPasscodeScreen() {
  const router = useRouter();
  const { t } = useI18n();
  const locale = useLocaleLayout();
  const params = useLocalSearchParams<{ next?: string; flow?: string }>();
  const isChangeFlow = params.flow === 'change-passcode';
  const nextPath = isChangeFlow ? '/authentication-method' : passcodeReturnPath(params.next);
  const notice = useNotice();
  const safeAreaInsets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const layoutMode = getPasscodeLayoutMode(width, height);
  const compact = layoutMode === 'compact';
  const contentInsets = getPasscodeContentInsets(
    safeAreaInsets.top,
    safeAreaInsets.bottom,
    layoutMode
  );

  const [digits, setDigits] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const entry = useRef('');
  const busy = useRef(false);
  const live = useRef<object | null>(null);
  const canContinue = digits.length === 6 && !submitting;

  useFocusEffect(useCallback(() => {
    const reset = () => {
      live.current = null;
      entry.current = '';
      busy.current = false;
      setSubmitting(false);
      setDigits('');
      setError('');
    };
    reset();
    if (AppState.currentState === 'active') live.current = {};
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') live.current ??= {};
      else reset();
    });
    return () => {
      subscription.remove();
      live.current = null;
      entry.current = '';
      clearPasscodeDraft();
    };
  }, []));

  const handleDigitPress = (digit: string) => {
    if (!live.current || busy.current || entry.current.length >= 6) return;
    setError('');
    entry.current += digit;
    setDigits(entry.current);
  };

  const handleBackspace = () => {
    if (!live.current || busy.current) return;
    setError('');
    entry.current = entry.current.slice(0, -1);
    setDigits(entry.current);
  };

  const handleCancel = () => {
    if (!live.current || busy.current) return;
    clearPasscodeDraft();
    router.replace(nextPath as any);
  };

  const handleContinue = async () => {
    const visit = live.current;
    const pin = entry.current;
    if (!visit || AppState.currentState !== 'active' || pin.length !== 6 || busy.current) return;
    const isCurrent = () => live.current === visit && AppState.currentState === 'active';
    busy.current = true;
    setSubmitting(true);
    try {
      const result = await confirmPasscodeDraft(pin);
      if (!isCurrent()) return;
      if (result === 'mismatch' || result === 'restart') {
        setError(t(result === 'mismatch' ? 'Passcodes do not match.' : 'Passcode draft is missing. Start again.'));
        return;
      }
      if (result === 'changed') {
        notice.showSuccessNotice(t('Passcode updated.'), 2200);
        router.replace('/authentication-method');
        return;
      }
      router.replace({
        pathname: '/enable-biometrics',
        params: { next: nextPath, flow: 'enable-biometrics' },
      });
    } catch {
      if (isCurrent()) setError(t('Failed to verify passcode.'));
    } finally {
      if (isCurrent()) {
        busy.current = false;
        entry.current = '';
        setSubmitting(false);
        setDigits('');
      }
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['left', 'right']}>
      <Stack.Screen options={{ gestureEnabled: false, fullScreenGestureEnabled: false }} />
      <View style={styles.screen}>
        <ScrollView
          style={styles.scroller}
          bounces={false}
          contentContainerStyle={[
            styles.content,
            compact && styles.contentCompact,
            { paddingTop: contentInsets.contentPaddingTop },
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <ScreenBrow label={isChangeFlow ? t('CHANGE PASSCODE') : t('CONFIRM PASSCODE')} rtl={locale.isRTL} />
          <Text style={[styles.title, compact && styles.titleCompact, locale.textStart]}>
            {isChangeFlow ? t('Confirm your new passcode') : t('Confirm your passcode')}
          </Text>

          <Text style={[styles.lead, compact && styles.leadCompact, locale.textStart]}>
            {isChangeFlow
              ? t('Enter the same new 6 digits again. If they do not match, the confirm step resets.')
              : t('Enter the same 6 digits again. If they do not match, we reset the confirm step.')}
          </Text>

          <View style={[styles.card, compact && styles.cardCompact]}>
            <View style={styles.cardHeaderRow}>
              <Text style={[ui.sectionEyebrow, locale.textStart]}>{t('Confirm')}</Text>
              <Text style={[styles.cardHeaderErrorText, locale.textStart]} numberOfLines={1}>
                {error || ' '}
              </Text>
            </View>

            <View style={styles.dotsRow}>
              {Array.from({ length: 6 }, (_, index) => (
                <View
                  key={index}
                  style={[styles.dot, digits.length > index && styles.dotFilled]}
                />
              ))}
            </View>
          </View>

          <NumericKeypad
            compact={compact}
            onDigitPress={handleDigitPress}
            onBackspacePress={digits.length === 0 ? handleCancel : handleBackspace}
            backspaceIcon={
              digits.length === 0 ? (
                <Text style={styles.cancelKeyText}>{t('CANCEL')}</Text>
              ) : (
                <BackspaceIcon width={22} height={22} />
              )
            }
          />

        </ScrollView>

        <View style={[styles.actionWrap, { paddingBottom: contentInsets.actionPaddingBottom }]}>
          <TouchableOpacity
            activeOpacity={0.9}
            style={[styles.primaryButton, !canContinue && styles.primaryButtonDisabled]}
            disabled={!canContinue}
            onPress={handleContinue}
          >
            <Text style={[ui.buttonLabel, !canContinue && styles.primaryButtonTextDisabled]}>
              {t('Save Passcode')}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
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
    paddingHorizontal: layout.screenPaddingX,
  },

  scroller: {
    flex: 1,
  },

  content: {
    flexGrow: 1,
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
    paddingBottom: 12,
  },

  contentCompact: {
    maxWidth: 920,
  },

  title: {
    marginTop: 0,
    color: colors.white,
    fontSize: 34,
    lineHeight: 40,
    fontFamily: 'Sora_700Bold',
    maxWidth: '96%',
    minHeight: 80,
  },

  titleAccent: {
    color: colors.accent,
    fontFamily: 'Sora_700Bold',
  },

  titleCompact: {
    fontSize: 28,
    lineHeight: 34,
    minHeight: 0,
  },

  lead: {
    ...ui.lead,
    marginTop: 14,
    marginBottom: 22,
    minHeight: 56,
  },

  leadCompact: {
    marginTop: 8,
    marginBottom: 12,
    minHeight: 0,
  },

  card: {
    backgroundColor: colors.surfaceSoft,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    borderRadius: radius.md,
    padding: 16,
    marginBottom: 20,
  },

  cardCompact: {
    paddingVertical: 12,
    marginBottom: 12,
  },

  cardHeaderRow: {
    minHeight: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },

  cardHeaderErrorText: {
    flex: 1,
    color: colors.red,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_600SemiBold',
    textAlign: 'right',
  },

  dotsRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 14,
    marginTop: 18,
    marginBottom: 6,
  },

  dot: {
    width: 14,
    height: 14,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.bg,
  },

  dotFilled: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },

  primaryButton: {
    minHeight: layout.buttonHeight,
    borderRadius: radius.sm,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    marginTop: 4,
  },

  actionWrap: {
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
    paddingTop: 4,
  },

  primaryButtonDisabled: {
    backgroundColor: 'rgba(255,255,255,0.08)',
  },

  primaryButtonTextDisabled: {
    color: colors.textDim,
  },

  cancelKeyText: {
    color: colors.textSoft,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0.8,
  },
});
