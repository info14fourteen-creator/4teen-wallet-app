import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useI18n, useLocaleLayout } from '../src/i18n';
import { useNotice } from '../src/notice/notice-provider';
import { getLauncherIconState, launcherIconChoices, setLauncherIcon, type LauncherIconId, type LauncherIconState } from '../src/settings/launcher-icon';
import { colors, radius } from '../src/theme/tokens';
import { ui } from '../src/theme/ui';
import { ProductScreen } from '../src/ui/product-shell';

export default function AppIconScreen() {
  const { t } = useI18n();
  const locale = useLocaleLayout();
  const notice = useNotice();
  const { width } = useWindowDimensions();
  const previewSize = Math.round(Math.min(88, Math.max(42, (width - 64) * 0.22)));
  const [state, setState] = useState<LauncherIconState | null>(null);
  const [busy, setBusy] = useState<LauncherIconId | null>(null);
  const inFlight = useRef(false);
  const focused = useRef(false);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    let active = true;
    const refresh = async () => {
      if (inFlight.current) return;
      const current = await getLauncherIconState().catch(() => ({ available: false, current: 'black' } as const));
      if (active && !inFlight.current) setState(current);
    };
    void refresh();
    const subscription = AppState.addEventListener('change', next => { if (next === 'active') void refresh(); });
    return () => { active = false; focused.current = false; subscription.remove(); };
  }, []));

  const choose = async (id: LauncherIconId) => {
    if (!state?.available || id === state.current || inFlight.current) return;
    inFlight.current = true;
    setBusy(id);
    try {
      await setLauncherIcon(id);
      const updated = await getLauncherIconState();
      if (!updated.available || updated.current !== id) throw new Error('App icon did not change');
      if (focused.current) {
        setState(updated);
        notice.showSuccessNotice(t('App icon changed.'));
      }
    } catch {
      if (focused.current) notice.showErrorNotice(t('Unable to change the app icon.'));
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  return (
    <ProductScreen eyebrow={t('App icon').toLocaleUpperCase()}>
      <Text style={[styles.hint, locale.textStart]}>{t('Choose the icon shown on your home screen.')}</Text>
      {!state ? <ActivityIndicator color={colors.accent} /> : null}
      {state && !state.available ? (
        <Text style={[styles.unavailable, locale.textStart]}>{t('App icon selection is unavailable on this device.')}</Text>
      ) : null}
      <View style={[styles.grid, locale.row]} accessibilityRole="radiogroup">
        {launcherIconChoices.map(({ id, label, image }) => {
          const selected = id === state?.current;
          const disabled = !state?.available || busy !== null;
          return (
            <Pressable key={id}
              accessibilityRole="radio"
              accessibilityLabel={t(label)}
              accessibilityHint={selected ? t('Current app icon') : undefined}
              accessibilityState={{ checked: selected, disabled, busy: busy === id }}
              disabled={disabled}
              onPress={() => void choose(id)}
              style={({ pressed }) => [styles.option, selected && styles.selected, pressed && styles.pressed]}
            >
              <View style={[styles.previewFrame, { width: previewSize, height: previewSize }]}>
                <Image source={image} style={styles.icon} resizeMode="cover" />
              </View>
              {selected || busy === id ? (
                <View style={styles.badge}>
                  {busy === id ? <ActivityIndicator size="small" color={colors.white} /> :
                    <MaterialCommunityIcons name="check" size={15} color={colors.white} />}
                </View>
              ) : null}
              <Text style={[ui.actionLabel, styles.optionText]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.72}>{t(label)}</Text>
            </Pressable>
          );
        })}
      </View>
    </ProductScreen>
  );
}

const styles = StyleSheet.create({
  hint: { color: colors.textSoft, marginBottom: 18, lineHeight: 21 },
  unavailable: { color: colors.textDim, marginBottom: 14 },
  grid: { flexWrap: 'wrap', rowGap: 10, justifyContent: 'space-between' },
  option: {
    position: 'relative', width: '31.5%', paddingVertical: 12, paddingHorizontal: 7, alignItems: 'center',
    borderWidth: 1, borderColor: colors.lineSoft, borderRadius: radius.md, backgroundColor: colors.surfaceSoft,
  },
  selected: { borderColor: colors.accent },
  pressed: { opacity: 0.8 },
  previewFrame: { position: 'relative', overflow: 'hidden', borderRadius: radius.md },
  icon: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
  badge: {
    position: 'absolute', end: 7, top: 7, width: 23, height: 23, borderRadius: 12,
    alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent,
  },
  optionText: { width: '100%', marginTop: 9, textAlign: 'center', fontSize: 12 },
});
