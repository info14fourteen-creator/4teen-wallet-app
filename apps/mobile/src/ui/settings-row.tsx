import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import ExpandChevron from './expand-chevron';
import { useLocaleLayout } from '../i18n';
import { colors, radius } from '../theme/tokens';
import { ui } from '../theme/ui';

type SettingsRowProps = {
  label: string;
  value?: string;
  hint?: string;
  onPress: () => void;
  icon?: ReactNode;
  expanded?: boolean;
  onPressIn?: () => void;
  onPressOut?: () => void;
  disabled?: boolean;
  accessory?: ReactNode;
  underlay?: ReactNode;
  wrapHint?: boolean;
};

export default function SettingsRow({
  label,
  value,
  hint,
  onPress,
  icon,
  expanded = false,
  onPressIn,
  onPressOut,
  disabled,
  accessory,
  underlay,
  wrapHint = false,
}: SettingsRowProps) {
  const locale = useLocaleLayout();
  const hasMeta = Boolean(value || hint);

  return (
    <Pressable
      accessibilityRole="button"
      style={({ pressed }) => [styles.row, locale.rowBetween, hasMeta && styles.rowExpanded, pressed && styles.pressed]}
      onPress={onPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      disabled={disabled}
    >
      {underlay}
      <View style={[styles.itemLeft, locale.row]}>
        {icon ? <View style={styles.iconWrap}>{icon}</View> : null}

        <View style={styles.rowText}>
          <Text
            style={[ui.actionLabel, locale.textStart]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.72}
          >
            {label}
          </Text>
          {value ? (
            <Text
              style={[styles.value, locale.textStart]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.72}
            >
              {value}
            </Text>
          ) : null}
          {hint ? (
            <Text
              style={[styles.hint, locale.textStart]}
              numberOfLines={wrapHint ? undefined : 2}
              adjustsFontSizeToFit={!wrapHint}
              minimumFontScale={0.76}
            >
              {hint}
            </Text>
          ) : null}
        </View>
      </View>

      {accessory ?? <ExpandChevron open={expanded} rtl={locale.isRTL} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 56,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.surfaceSoft,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    overflow: 'hidden',
  },

  pressed: { opacity: 0.9 },

  rowExpanded: {
    minHeight: 86,
    paddingVertical: 14,
    alignItems: 'center',
  },

  itemLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },

  iconWrap: {
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },

  rowText: {
    flex: 1,
  },

  value: {
    color: colors.textSoft,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: 'Sora_600SemiBold',
    marginTop: 4,
  },

  hint: {
    color: colors.textDim,
    fontSize: 12,
    lineHeight: 18,
    fontFamily: 'Sora_600SemiBold',
    marginTop: 6,
  },
});
