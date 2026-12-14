import { StyleSheet } from 'react-native';
import { colors, radius } from '../theme/tokens';
import { ui } from '../theme/ui';

export const settingsChoiceStyles = StyleSheet.create({
  sectionEyebrow: { ...ui.sectionEyebrow, marginBottom: 10 },
  list: { gap: 12 },
  optionCard: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.surfaceSoft,
  },
  optionCardSelected: { borderColor: colors.lineStrong, backgroundColor: 'rgba(255,105,0,0.08)' },
  optionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  optionText: { flex: 1, gap: 4 },
  optionNative: { ...ui.actionLabel, color: colors.text },
  optionEnglish: { color: colors.textDim, fontSize: 13, lineHeight: 18, fontFamily: 'Sora_600SemiBold' },
  toggleWrap: { alignItems: 'center', justifyContent: 'center' },
});
