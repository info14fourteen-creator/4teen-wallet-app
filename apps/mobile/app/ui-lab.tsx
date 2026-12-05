import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  colors,
  layout,
  radius,
  typography,
} from '../src/theme/tokens';
import { useI18n, useLocaleLayout } from '../src/i18n';
import { ui } from '../src/theme/ui';
import { useNavigationInsets } from '../src/ui/navigation';
import ScreenBrow from '../src/ui/screen-brow';
import { useBottomInset } from '../src/ui/use-bottom-inset';
import { useWalletSession } from '../src/wallet/wallet-session';
import LottieIcon from '../src/ui/lottie-icon';
import { isDirectBuyEnabled, isNativeSwapEnabled, isProtocolOverviewEnabled } from '../src/features/native-swap-access';
import { accessibleWalletSlides, nextWalletSlide, walletLoopPosition, type WalletSlideKind } from '../src/ui/wallet-access-slides';

const AUTO_INTERVAL = 5200;
const UI_LAB_LANGUAGE_GLOBE_SOURCE = require('../assets/icons/ui/ui_lab_language_globe.json');

type Slide = {
  id: WalletSlideKind;
  eyebrowKey: string;
  titleKey: string;
  bodyKey: string;
};

const ALL_SLIDES: Slide[] = [
  {
    id: 'wallet',
    eyebrowKey: 'Wallet',
    titleKey: 'Reliable Wallet for TRON',
    bodyKey:
      'Built for <green>secure</green>, decentralized and self-custody use. Clear control, direct access and no bloated nonsense between you and your assets.',
  },
  {
    id: 'protocol',
    eyebrowKey: 'Ambassador',
    titleKey: 'Ambassador Access Inside',
    bodyKey:
      'Stay connected to ambassador ecosystem flows and keep growth mechanics close to the wallet, not scattered across random tools.',
  },
  {
    id: 'protocol',
    eyebrowKey: 'Airdrop',
    titleKey: 'Structured Airdrop Flow',
    bodyKey:
      'Follow campaign participation and distribution logic without turning everything into a chaotic <red>spam circus</red>.',
  },
  {
    id: 'protocol',
    eyebrowKey: 'Unlock + Liquidity',
    titleKey: 'Watch Unlock and Growth',
    bodyKey:
      'Check unlock timeline and protocol liquidity growth in one clean place with <green>clear visibility</green>.',
  },
  {
    id: 'buy',
    eyebrowKey: 'Direct Buy',
    titleKey: 'Buy 4TEEN Easily',
    bodyKey:
      'Enter the asset through a simpler wallet-native flow and avoid extra friction when you just want to <orange>buy directly</orange>.',
  },
  {
    id: 'swap',
    eyebrowKey: 'Swap',
    titleKey: 'Fast Swap Access',
    bodyKey:
      'Move between supported assets without leaving the wallet shell and without the usual <red>fragmented mess</red>.',
  },
];

const protocolSurfacesEnabled = isProtocolOverviewEnabled();
const slides = accessibleWalletSlides(ALL_SLIDES, {
  protocol: protocolSurfacesEnabled,
  buy: isDirectBuyEnabled(),
  swap: isNativeSwapEnabled(),
});
const loopSlides = slides.length > 1 ? [slides[slides.length - 1], ...slides, slides[0]] : slides;
const loopPageOffset = slides.length > 1 ? 1 : 0;

export default function UiLab() {
  const router = useRouter();
  const { t } = useI18n();
  const locale = useLocaleLayout();
  const { hasWallet } = useWalletSession();
  const navInsets = useNavigationInsets({ topExtra: 14 });
  const { width, height } = useWindowDimensions();
  const scrollRef = useRef<ScrollView>(null);
  const activeIndexRef = useRef(0);
  const touchRef = useRef(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [touching, setTouching] = useState(false);
  const [focused, setFocused] = useState(false);

  const bottomInset = useBottomInset(14);

  const screenTier = useMemo(() => {
    if (height <= 740) return 'compact';
    if (height >= 900) return 'tall';
    return 'regular';
  }, [height]);

  const dynamic = useMemo(() => {
    const horizontalPadding = layout.screenPaddingX;
    const slideWidth = width - horizontalPadding * 2;

    if (screenTier === 'compact') {
      return {
        topGap: 12,
        titleLineHeight: 34,
        titleSize: 29,
        middleGap: 18,
        sliderMinHeight: 220,
        bottomTopPadding: 18,
        bottomBottomPadding: 14,
        slideTitleSize: 24,
        slideTitleLineHeight: 30,
        slideTextLineHeight: 24,
        slideVerticalPadding: 18,
        slideGap: 12,
        horizontalPadding,
        slideWidth,
      };
    }

    if (screenTier === 'tall') {
      return {
        topGap: 16,
        titleLineHeight: 42,
        titleSize: typography.titleLg,
        middleGap: 28,
        sliderMinHeight: 290,
        bottomTopPadding: 28,
        bottomBottomPadding: 22,
        slideTitleSize: typography.titleMd,
        slideTitleLineHeight: 36,
        slideTextLineHeight: 28,
        slideVerticalPadding: 28,
        slideGap: 16,
        horizontalPadding,
        slideWidth,
      };
    }

    return {
      topGap: 14,
      titleLineHeight: 40,
      titleSize: typography.titleLg,
      middleGap: 22,
      sliderMinHeight: 255,
      bottomTopPadding: 22,
      bottomBottomPadding: 18,
      slideTitleSize: typography.titleMd,
      slideTitleLineHeight: 34,
      slideTextLineHeight: 26,
      slideVerticalPadding: 24,
      slideGap: 14,
      horizontalPadding,
      slideWidth,
    };
  }, [width, screenTier]);

  const pageSize = viewportWidth || dynamic.slideWidth;
  const updateActiveSlide = useCallback((index: number) => {
    if (index !== activeIndexRef.current) {
      activeIndexRef.current = index;
      setActiveIndex(index);
    }
  }, []);

  const goToPage = useCallback((page: number, animated = true) => {
    scrollRef.current?.scrollTo({ x: page * pageSize, animated });
  }, [pageSize]);

  const cancelSettle = useCallback(() => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = null;
  }, []);

  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => {
      cancelSettle();
      touchRef.current = false;
      setFocused(false);
      setTouching(false);
    };
  }, [cancelSettle]));

  useEffect(() => {
    const frame = requestAnimationFrame(() => goToPage(activeIndexRef.current + loopPageOffset, false));
    return () => {
      cancelAnimationFrame(frame);
      cancelSettle();
    };
  }, [goToPage, cancelSettle]);

  useEffect(() => {
    if (!focused || touching || !viewportWidth || slides.length < 2) return;
    const timer = setTimeout(() => {
      const next = nextWalletSlide(activeIndexRef.current, slides.length);
      goToPage(next === 0 ? slides.length + 1 : next + loopPageOffset);
    }, AUTO_INTERVAL);
    return () => clearTimeout(timer);
  }, [activeIndex, focused, goToPage, touching, viewportWidth]);

  const updatePosition = (x: number, settled = false) => {
    const { activeIndex: index, resetPage } = walletLoopPosition(x, pageSize, slides.length);
    updateActiveSlide(index);
    cancelSettle();
    if (resetPage === null || touchRef.current) return;
    if (settled) {
      goToPage(resetPage, false);
    } else {
      // A programmatic scroll or a slow drag can finish without momentum.
      settleTimer.current = setTimeout(() => goToPage(resetPage, false), 140);
    }
  };

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    updatePosition(event.nativeEvent.contentOffset.x);
  };

  const startTouch = () => {
    touchRef.current = true;
    cancelSettle();
    setTouching(true);
  };

  const finishTouch = () => {
    touchRef.current = false;
    setTouching(false);
  };

  const endDrag = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    finishTouch();
    updatePosition(event.nativeEvent.contentOffset.x);
  };

  const renderRichText = (value: string) => {
    const nodes: ReactNode[] = [];
    const pattern = /<(green|orange|red)>(.*?)<\/\1>/g;
    let cursor = 0;
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(value))) {
      const [raw, tone, text] = match;
      const start = match.index;

      if (start > cursor) {
        nodes.push(
          <Text key={`plain-${cursor}`} style={[styles.slideText, locale.textStart, { lineHeight: dynamic.slideTextLineHeight }]}>
            {value.slice(cursor, start)}
          </Text>
        );
      }

      const toneStyle =
        tone === 'green' ? styles.green : tone === 'orange' ? styles.orange : styles.red;

      nodes.push(
        <Text key={`${tone}-${start}`} style={[toneStyle, locale.textStart, { lineHeight: dynamic.slideTextLineHeight }]}>
          {text}
        </Text>
      );

      cursor = start + raw.length;
    }

    if (cursor < value.length) {
      nodes.push(
        <Text key={`tail-${cursor}`} style={[styles.slideText, locale.textStart, { lineHeight: dynamic.slideTextLineHeight }]}>
          {value.slice(cursor)}
        </Text>
      );
    }

    return nodes;
  };

  const renderHeroTitle = () => {
    if (!protocolSurfacesEnabled) {
      return t('Reliable Wallet for TRON');
    }

    const title = t('Your access point to the 4TEEN ecosystem and beyond');
    const brand = '4TEEN';
    const brandIndex = title.indexOf(brand);

    if (brandIndex === -1) return title;

    const before = title.slice(0, brandIndex);
    const after = title.slice(brandIndex + brand.length);

    return (
      <>
        {before}
        <Text style={styles.titleAccent}>{brand}</Text>
        {after}
      </>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['left', 'right']}>
      <ScrollView
        style={styles.screen}
        contentContainerStyle={[styles.screenContent, { paddingHorizontal: dynamic.horizontalPadding }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.top, { gap: 0, marginTop: navInsets.top }]}>
          <ScreenBrow
            label={t('WALLET ACCESS')}
            variant={hasWallet ? 'back' : 'linkIcon'}
            labelAccessory={hasWallet ? undefined : null}
            rtl={locale.isRTL}
            rightIcon={
              !hasWallet ? (
                <LottieIcon source={UI_LAB_LANGUAGE_GLOBE_SOURCE} size={22} loop />
              ) : undefined
            }
            onRightPress={!hasWallet ? () => router.push('/language') : undefined}
          />
          <Text
            style={[
              styles.title,
              locale.textStart,
              {
                fontSize: dynamic.titleSize,
                lineHeight: dynamic.titleLineHeight,
              },
            ]}
          >
            {renderHeroTitle()}
          </Text>
        </View>

        <View style={[styles.middle, { gap: dynamic.middleGap }]}>
          <View onLayout={event => setViewportWidth(event.nativeEvent.layout.width)}
            style={[styles.sliderViewport, { minHeight: dynamic.sliderMinHeight }]}>
            <ScrollView
              ref={scrollRef}
              horizontal
              contentOffset={{ x: loopPageOffset * pageSize, y: 0 }}
              style={styles.sliderScroll}
              scrollEnabled={slides.length > 1}
              nestedScrollEnabled
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              bounces={false}
              overScrollMode="never"
              scrollEventThrottle={16}
              onScroll={handleScroll}
              onScrollEndDrag={endDrag}
              onMomentumScrollEnd={event => updatePosition(event.nativeEvent.contentOffset.x, true)}
              onTouchStart={startTouch}
              onTouchEnd={finishTouch}
              onTouchCancel={finishTouch}
              contentContainerStyle={styles.sliderContent}
            >
              {loopSlides.map((slide, page) => (
                <View key={`${slide.titleKey}-${page}`} style={[styles.slidePage, { width: pageSize }]}
                  accessibilityElementsHidden={page !== activeIndex + loopPageOffset}
                  importantForAccessibility={page === activeIndex + loopPageOffset ? 'auto' : 'no-hide-descendants'}>
                  <View style={[styles.slideInner, { gap: dynamic.slideGap, paddingVertical: dynamic.slideVerticalPadding }]}>
                    <Text style={[ui.sectionEyebrow, locale.textStart]}>{t(slide.eyebrowKey)}</Text>

                    <Text
                      style={[
                        styles.slideTitle,
                        locale.textStart,
                        {
                          fontSize: dynamic.slideTitleSize,
                          lineHeight: dynamic.slideTitleLineHeight,
                        },
                      ]}
                    >
                      {t(slide.titleKey)}
                    </Text>

                    <Text style={[styles.slideTextWrap, locale.textStart]}>{renderRichText(t(slide.bodyKey))}</Text>
                  </View>
                </View>
              ))}
            </ScrollView>
          </View>

          {slides.length > 1 && <View style={styles.dots}>
            {slides.map((slide, index) => (
              <TouchableOpacity
                key={slide.titleKey}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel={t(slide.titleKey)}
                accessibilityState={{ selected: index === activeIndex }}
                onPress={() => goToPage(index + loopPageOffset)}
                style={styles.dotButton}
              >
                <View style={[styles.dot, index === activeIndex && styles.dotActive]} />
              </TouchableOpacity>
            ))}
          </View>}
        </View>

        <View
          style={[
            styles.bottom,
            {
              paddingTop: dynamic.bottomTopPadding,
              paddingBottom: bottomInset + dynamic.bottomBottomPadding,
            },
          ]}
        >
          <TouchableOpacity
            activeOpacity={0.9}
            style={styles.primaryButton}
            onPress={() => router.push('/create-wallet')}
          >
            <Text style={ui.buttonLabel}>{t('Create Wallet')}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.9}
            style={styles.secondaryButton}
            onPress={() => router.push('/import-wallet')}
          >
            <Text style={ui.buttonLabel}>{t('Import Wallet')}</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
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

  screenContent: {
    flexGrow: 1,
  },

  top: {
    marginTop: 0,
  },

  title: {
    color: colors.white,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0,
    maxWidth: '96%',
  },

  titleAccent: {
    color: colors.accent,
    fontFamily: 'Sora_700Bold',
  },

  middle: {
    flexGrow: 1,
    flexShrink: 0,
    justifyContent: 'center',
  },

  sliderViewport: {
    justifyContent: 'center',
  },

  sliderScroll: {
    flexGrow: 0,
    flexShrink: 0,
  },

  sliderContent: {
    alignItems: 'center',
  },

  slidePage: {
    justifyContent: 'center',
  },

  slideInner: {
    paddingHorizontal: 2,
  },

  slideTitle: {
    color: colors.white,
    fontFamily: 'Sora_700Bold',
    letterSpacing: 0,
  },

  slideTextWrap: {
    fontSize: typography.body,
    letterSpacing: 0,
  },

  slideText: {
    color: colors.textSoft,
    fontSize: typography.body,
    letterSpacing: 0,
  },

  orange: {
    color: colors.accent,
    fontSize: typography.body,
    letterSpacing: 0,
  },

  green: {
    color: colors.green,
    fontSize: typography.body,
    letterSpacing: 0,
  },

  red: {
    color: colors.red,
    fontSize: typography.body,
    letterSpacing: 0,
  },

  dots: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    flexShrink: 0,
    gap: 2,
  },

  dotButton: {
    width: 20,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },

  dot: {
    width: 7,
    height: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.white,
    opacity: 0.32,
  },

  dotActive: {
    backgroundColor: colors.accent,
    opacity: 1,
  },

  bottom: {
    flexShrink: 0,
    gap: layout.buttonGap,
  },

  primaryButton: {
    minHeight: layout.buttonHeight,
    borderRadius: radius.sm,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },

  secondaryButton: {
    minHeight: layout.buttonHeight,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceSoft,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
});
