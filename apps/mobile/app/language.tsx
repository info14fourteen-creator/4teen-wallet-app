import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { useNotice } from '../src/notice/notice-provider';
import {
  getCachedLanguage,
  getLanguage,
  getLanguageOptions,
  getLanguageLabel,
  useI18n,
  useLocaleLayout,
  type AppLanguageCode,
} from '../src/i18n';
import { ProductScreen } from '../src/ui/product-shell';
import { settingsChoiceStyles as styles } from '../src/ui/settings-choice-styles';
import { ToggleOffIcon, ToggleOnIcon } from '../src/ui/ui-icons';
import { useWalletSession } from '../src/wallet/wallet-session';

export default function LanguageScreen() {
  const router = useRouter();
  const notice = useNotice();
  const { setLanguage, t } = useI18n();
  const locale = useLocaleLayout();
  const { hasWallet } = useWalletSession();
  const [selectedLanguage, setSelectedLanguage] = useState<AppLanguageCode>(getCachedLanguage());
  const [saving, setSaving] = useState(false);
  const [infoExpanded, setInfoExpanded] = useState(false);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;

      const load = async () => {
        const nextLanguage = await getLanguage();
        if (!cancelled) {
          setSelectedLanguage(nextLanguage);
        }
      };

      void load();
      return () => {
        cancelled = true;
      };
    }, [])
  );

  const handleSelect = useCallback(
    async (nextLanguage: AppLanguageCode) => {
      if (saving || nextLanguage === selectedLanguage) return;

      try {
        setSaving(true);
        await setLanguage(nextLanguage);
        setSelectedLanguage(nextLanguage);
        notice.showSuccessNotice(
          t('App language set to {{language}}.', { language: getLanguageLabel(nextLanguage) }),
          2200
        );
      } catch (error) {
        console.warn(error);
        notice.showErrorNotice(t('Language update failed.'), 2200);
      } finally {
        setSaving(false);
      }
    },
    [notice, saving, selectedLanguage, setLanguage, t]
  );

  return (
    <ProductScreen
      eyebrow={t('LANGUAGE')}
      browVariant="back"
      onBackPress={!hasWallet ? () => router.replace('/wallet-access') : undefined}
      headerInfo={{
        title: t('Choose app language'),
        text: t(
          'This switches the wallet interface language. Balances, token amounts, market data, and on-chain state stay the same.'
        ),
        expanded: infoExpanded,
        onToggle: () => setInfoExpanded((value) => !value),
      }}
    >
      <Text style={[styles.sectionEyebrow, locale.textStart]}>{t('AVAILABLE LANGUAGES')}</Text>

      <View style={styles.list}>
        {getLanguageOptions().map((option) => {
          const selected = option.code === selectedLanguage;

          return (
            <Pressable
              key={option.code}
              style={[styles.optionCard, selected && styles.optionCardSelected]}
              onPress={() => void handleSelect(option.code)}
              disabled={saving}
            >
              <View style={[styles.optionRow, locale.rowBetween]}>
                <View style={styles.optionText}>
                  <Text
                    style={[styles.optionNative, locale.textStart]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.72}
                  >
                    {option.nativeName}
                  </Text>
                  <Text
                    style={[styles.optionEnglish, locale.textStart]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.72}
                  >
                    {t(option.englishName)}
                  </Text>
                </View>

                <View style={styles.toggleWrap}>
                  {selected ? (
                    <ToggleOnIcon width={64} height={36} />
                  ) : (
                    <ToggleOffIcon width={64} height={36} />
                  )}
                </View>
              </View>
            </Pressable>
          );
        })}
      </View>
    </ProductScreen>
  );
}
