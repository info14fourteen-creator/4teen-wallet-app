import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Linking,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { WebView } from 'react-native-webview';

import { useI18n } from '../src/i18n';
import {
  canOpenInEmbeddedBrowser,
  getBrowserAddressLabel,
  isTronScanUrl,
  normalizeBrowserUrl,
  shouldOpenExternally,
} from '../src/features/browser-url';
import { colors, radius } from '../src/theme/tokens';
import { useNotice } from '../src/notice/notice-provider';

import {
  BrowserBackIcon,
  BrowserCloseIcon,
  BrowserForwardIcon,
  BrowserRefreshIcon,
  BrowserShareIcon,
} from '../src/ui/ui-icons';

function getReadableTitle(title: string) {
  const trimmed = title.trim();
  return trimmed || ' ';
}

export default function BrowserScreen() {
  const router = useRouter();
  const { t } = useI18n();
  const notice = useNotice();
  const params = useLocalSearchParams<{ url?: string | string[] }>();
  const webViewRef = useRef<WebView>(null);
  const inputRef = useRef<TextInput>(null);

  const initialUrl = useMemo(() => normalizeBrowserUrl(params.url), [params.url]);

  const [currentUrl, setCurrentUrl] = useState(initialUrl);
  const [draftUrl, setDraftUrl] = useState(initialUrl ?? '');
  const [pageTitle, setPageTitle] = useState('');
  const [loading, setLoading] = useState(Boolean(initialUrl));
  const [hasLoadedOnce, setHasLoadedOnce] = useState(!initialUrl);
  const [loadProgress, setLoadProgress] = useState(0.08);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [editingUrl, setEditingUrl] = useState(false);
  const externalExplorer = currentUrl !== null && isTronScanUrl(currentUrl);

  const domainLabel = useMemo(() => getBrowserAddressLabel(currentUrl, t('Browser')), [currentUrl, t]);
  const titleLabel = useMemo(
    () => (currentUrl ? getReadableTitle(pageTitle) : t('Enter URL')),
    [currentUrl, pageTitle, t]
  );

  const closeScreen = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/wallet');
  }, [router]);

  const handleBackPress = useCallback(() => {
    if (canGoBack) {
      webViewRef.current?.goBack();
      return;
    }

    closeScreen();
  }, [canGoBack, closeScreen]);

  const handleShare = useCallback(async () => {
    if (!currentUrl) return;
    try {
      await Clipboard.setStringAsync(currentUrl);
      await Share.share({
        message: currentUrl,
        url: currentUrl,
      });
    } catch (error) {
      console.warn('Failed to share link:', error);
    }
  }, [currentUrl]);

  const openExplorer = useCallback((url: string) => {
    void Linking.openURL(url).catch(() => notice.showErrorNotice(t('Failed to open Tronscan.')));
  }, [notice, t]);

  const submitUrl = useCallback(() => {
    const normalized = normalizeBrowserUrl(draftUrl);

    Keyboard.dismiss();
    setEditingUrl(false);
    if (normalized && isTronScanUrl(normalized)) {
      setDraftUrl(currentUrl ?? '');
      openExplorer(normalized);
      return;
    }
    setLoading(Boolean(normalized));
    setHasLoadedOnce(!normalized);
    setLoadProgress(normalized ? 0.08 : 1);
    setCurrentUrl(normalized);
    setDraftUrl(normalized ?? '');
  }, [currentUrl, draftUrl, openExplorer]);

  const cancelEditing = useCallback(() => {
    Keyboard.dismiss();
    setDraftUrl(currentUrl ?? '');
    setEditingUrl(false);
  }, [currentUrl]);

  const handleStartEditing = useCallback(() => {
    if (editingUrl) return;

    setDraftUrl(currentUrl ?? '');
    setEditingUrl(true);

    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }, [currentUrl, editingUrl]);

  const handleShouldStartLoadWithRequest = useCallback((request: any) => {
    const nextUrl = request?.url;

    if (!nextUrl || typeof nextUrl !== 'string') {
      return false;
    }

    if (isTronScanUrl(nextUrl)) {
      if (request.isTopFrame !== false) openExplorer(nextUrl);
      return false;
    }

    if (shouldOpenExternally(nextUrl)) {
      void Linking.openURL(nextUrl).catch((error) => {
        console.warn('Failed to open external deep link:', error);
      });
      return false;
    }

    if (canOpenInEmbeddedBrowser(nextUrl)) {
      return true;
    }

    void Linking.openURL(nextUrl).catch((error) => {
      console.warn('Failed to open unsupported scheme:', error);
    });

    return false;
  }, [openExplorer]);

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.screen}>
        <View style={styles.header}>
          <View style={styles.headerTopRow}>
            <TouchableOpacity
              activeOpacity={0.85}
              style={styles.headerIconButton}
              onPress={closeScreen}
            >
              <BrowserCloseIcon width={20} height={20} />
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.9}
              style={[styles.addressCard, editingUrl && styles.addressCardEditing]}
              onPress={handleStartEditing}
            >
              {editingUrl ? (
                <TextInput
                  ref={inputRef}
                  value={draftUrl}
                  onChangeText={setDraftUrl}
                  onSubmitEditing={submitUrl}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  returnKeyType="go"
                  blurOnSubmit
                  placeholder={t('Enter URL')}
                  placeholderTextColor={colors.textDim}
                  style={styles.addressInput}
                />
              ) : (
                <View style={styles.addressReadOnly}>
                  <Text style={styles.domainText} numberOfLines={1}>
                    {domainLabel}
                  </Text>
                  <Text style={styles.titleText} numberOfLines={1}>
                    {titleLabel}
                  </Text>
                </View>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.85}
              style={[styles.headerIconButton, (!currentUrl || externalExplorer) && styles.headerIconButtonDisabled]}
              disabled={!currentUrl || externalExplorer}
              onPress={() => {
                if (!currentUrl) return;
                setLoading(true);
                setHasLoadedOnce(false);
                setLoadProgress(0.08);
                webViewRef.current?.reload();
              }}
            >
              <BrowserRefreshIcon width={20} height={20} />
            </TouchableOpacity>
          </View>

          {editingUrl ? (
            <View style={styles.editActionsWrap}>
              <View style={styles.editActionsRow}>
                <TouchableOpacity
                  activeOpacity={0.9}
                  style={[styles.editActionButton, styles.editCancelButton]}
                  onPress={cancelEditing}
                >
                  <Text style={styles.editCancelText}>{t('Cancel')}</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  activeOpacity={0.9}
                  style={[styles.editActionButton, styles.editGoButton]}
                  onPress={submitUrl}
                >
                  <Text style={styles.editGoText}>{t('Go')}</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : null}

          <View style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${Math.max(8, Math.min(loadProgress * 100, 100))}%`,
                  opacity: loading && !externalExplorer ? 1 : 0,
                },
              ]}
            />
          </View>
        </View>

        <View style={styles.webviewWrap}>
          {externalExplorer ? (
            <View style={styles.explorerFallback}>
              <TouchableOpacity
                accessibilityRole="link"
                style={styles.editActionButton}
                onPress={() => openExplorer(currentUrl)}
              >
                <Text style={styles.editGoText}>{t('Open in browser')} ↗</Text>
              </TouchableOpacity>
            </View>
          ) : currentUrl ? (
            <WebView
              ref={webViewRef}
              source={{ uri: currentUrl }}
              style={[styles.webview, !hasLoadedOnce && styles.webviewHidden]}
              containerStyle={styles.webviewContainer}
              onLoadStart={() => {
                setLoading(true);
                setHasLoadedOnce(false);
                setLoadProgress(0.12);
              }}
              onLoadProgress={({ nativeEvent }) => {
                const progress =
                  typeof nativeEvent.progress === 'number' ? nativeEvent.progress : 0.12;
                setLoadProgress(progress);
              }}
              onLoadEnd={() => {
                setLoading(false);
                setHasLoadedOnce(true);
                setLoadProgress(1);
              }}
              onNavigationStateChange={(state) => {
                setCurrentUrl(state.url);
                setDraftUrl(state.url);
                setPageTitle(state.title || '');
                setCanGoBack(state.canGoBack);
                setCanGoForward(state.canGoForward);
              }}
              onShouldStartLoadWithRequest={handleShouldStartLoadWithRequest}
              sharedCookiesEnabled
              javaScriptEnabled
              domStorageEnabled
              allowsBackForwardNavigationGestures
              setSupportMultipleWindows={false}
              startInLoadingState={false}
            />
          ) : (
            <TouchableOpacity
              activeOpacity={1}
              style={styles.browserHome}
              onPress={handleStartEditing}
            />
          )}

          {!hasLoadedOnce && !externalExplorer ? (
            <View style={styles.fullscreenLoader}>
              <ActivityIndicator color={colors.accent} size="small" />
            </View>
          ) : null}
        </View>

        <View style={styles.bottomBar}>
          <View style={styles.bottomLeftGroup}>
            <TouchableOpacity
              activeOpacity={0.85}
              style={styles.bottomAction}
              onPress={handleBackPress}
            >
              <BrowserBackIcon width={20} height={20} />
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.85}
              style={[styles.bottomAction, !canGoForward && styles.bottomActionDisabled]}
              onPress={() => webViewRef.current?.goForward()}
              disabled={!canGoForward}
            >
              <BrowserForwardIcon width={20} height={20} />
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            activeOpacity={0.85}
            style={styles.bottomAction}
            onPress={() => void handleShare()}
          >
            <BrowserShareIcon width={20} height={20} />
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
  },
  explorerFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },

  header: {
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 8,
    backgroundColor: colors.bg,
  },

  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },

  headerIconButton: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },

  headerIconButtonDisabled: {
    opacity: 0.35,
  },

  addressCard: {
    flex: 1,
    minHeight: 46,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceSoft,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
    elevation: 3,
  },

  addressCardEditing: {
    backgroundColor: 'rgba(255,105,0,0.09)',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.16,
    shadowRadius: 10,
    elevation: 4,
  },

  addressReadOnly: {
    gap: 2,
  },

  domainText: {
    color: colors.white,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_700Bold',
  },

  titleText: {
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: 'Sora_600SemiBold',
  },

  addressInput: {
    color: colors.white,
    fontSize: 13,
    lineHeight: 18,
    paddingVertical: 0,
    fontFamily: 'Sora_600SemiBold',
  },

  editActionsWrap: {
    alignItems: 'center',
    marginTop: 10,
  },

  editActionsRow: {
    width: '100%',
    maxWidth: 420,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },

  editActionButton: {
    flex: 1,
    minHeight: 38,
    paddingHorizontal: 14,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },

  editCancelButton: {
    borderColor: colors.lineSoft,
    backgroundColor: colors.surfaceSoft,
  },

  editGoButton: {
    borderColor: colors.accent,
    backgroundColor: 'rgba(255,105,0,0.12)',
  },

  editCancelText: {
    textTransform: 'uppercase',
    color: colors.textDim,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_700Bold',
  },

  editGoText: {
    textTransform: 'uppercase',
    color: colors.accent,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'Sora_700Bold',
  },

  progressTrack: {
    height: 2,
    marginTop: 10,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.06)',
    overflow: 'hidden',
  },

  progressFill: {
    height: '100%',
    borderRadius: 999,
    backgroundColor: colors.accent,
  },

  webviewWrap: {
    flex: 1,
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: '#000000',
  },

  webviewContainer: {
    flex: 1,
    backgroundColor: '#000000',
  },

  webview: {
    flex: 1,
    backgroundColor: '#000000',
  },

  browserHome: {
    flex: 1,
    backgroundColor: '#000000',
  },

  webviewHidden: {
    opacity: 0,
  },

  fullscreenLoader: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000000',
    alignItems: 'center',
    justifyContent: 'center',
  },

  bottomBar: {
    minHeight: 74,
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 14,
    borderTopWidth: 1,
    borderTopColor: colors.lineSoft,
    backgroundColor: colors.bg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },

  bottomLeftGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },

  bottomAction: {
    width: 58,
    height: 48,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent',
  },

  bottomActionDisabled: {
    opacity: 0.4,
  },
});
