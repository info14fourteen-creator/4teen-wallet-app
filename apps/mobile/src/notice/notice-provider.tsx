import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  colors,
  fontFamilies,
  radius,
} from '../theme/tokens';
import {
  NAV_HEADER_TOP_PADDING,
  NAV_HEADER_DROP_OFFSET,
  NAV_HEADER_HEIGHT,
  NAV_HEADER_SIDE_PADDING,
} from '../ui/navigation.constants';
import { createOperationNoticeQueue } from './operation-notice-queue';
import { operationCenter } from './operation-center';

type NoticeType = 'neutral' | 'success' | 'error' | 'update';
type NoticeDismissMode = 'auto' | 'sticky' | 'ack';

type NoticeAction = {
  label: string;
  onPress: () => void;
};

type NoticeOptions = {
  type?: NoticeType;
  message: string;
  duration?: number;
  dismissMode?: NoticeDismissMode;
  actions?: NoticeAction[];
  persistOnRouteChange?: boolean;
};

type InternalNotice = {
  id: number;
  type: NoticeType;
  message: string;
  duration: number;
  dismissMode: NoticeDismissMode;
  actions: NoticeAction[];
};

type NoticeContextValue = {
  showNotice: (options: NoticeOptions) => void;
  showOperationProgress: (message: string) => () => void;
  showOperationResult: (key: string, type: 'success' | 'error', message: string, wallet: string,
    evidence?: { timestamp?: number; allowed?: () => boolean }) => Promise<void>;
  showIncomingTransfer: (key: string, message: string) => void;
  showOperationError: (wallet: string, message: string, summary: string) => void;
  hideNotice: () => void;
  showSuccessNotice: (message: string, duration?: number) => void;
  showErrorNotice: (message: string, duration?: number) => void;
  showNeutralNotice: (message: string, duration?: number) => void;
  showNoticeOnRoute: (pathname: string, options: NoticeOptions) => void;
  onRouteChange: (pathname: string) => void;
  setPresentationBlocked: (reason: string | symbol, blocked: boolean) => void;
  showUpdateNotice: (message: string, duration?: number) => void;
  showStickyNotice: (message: string, type?: NoticeType) => void;
  showAckNotice: (message: string, actions: NoticeAction[], type?: NoticeType) => void;
};

type NoticeBoxSize = {
  width: number;
  height: number;
};

const NoticeContext = createContext<NoticeContextValue | null>(null);

const NOTICE_RADIUS = 14;
const NOTICE_STROKE = 1.5;
const NOTICE_DEDUPE_WINDOW_MS = 2200;
const OPERATION_PROGRESS_MS = 3000;

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const AnimatedRect = Animated.createAnimatedComponent(Rect);

function normalizeNotice(input: NoticeOptions, id: number): InternalNotice {
  return {
    id,
    type: input.type ?? 'neutral',
    message: input.message,
    duration: input.duration && input.duration > 0 ? input.duration : 5000,
    dismissMode: input.dismissMode ?? 'auto',
    actions: Array.isArray(input.actions) ? input.actions : [],
  };
}

function getRoundedRectPerimeter(width: number, height: number, r: number) {
  if (width <= 0 || height <= 0) return 0;

  const clampedRadius = Math.max(0, Math.min(r, width / 2, height / 2));
  return 2 * (width + height - 4 * clampedRadius) + 2 * Math.PI * clampedRadius;
}

function buildNoticeDedupeKey(input: Pick<NoticeOptions, 'type' | 'message' | 'dismissMode' | 'actions'>) {
  const type = input.type ?? 'neutral';
  const dismissMode = input.dismissMode ?? 'auto';
  const message = String(input.message || '').trim();
  const actions = Array.isArray(input.actions)
    ? input.actions.map((action) => action.label).join('|')
    : '';

  return `${type}::${dismissMode}::${message}::${actions}`;
}

export function NoticeProvider({ children }: { children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  const [notice, setNotice] = useState<InternalNotice | null>(null);
  const [boxSize, setBoxSize] = useState<NoticeBoxSize>({ width: 0, height: 0 });

  const nextIdRef = useRef(1);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const animatedNoticeIdRef = useRef<number | null>(null);
  const recentNoticeKeysRef = useRef<Map<string, number>>(new Map());
  const routeNotice = useRef<{ pathname: string; options: NoticeOptions } | null>(null);
  const operationQueue = useRef(createOperationNoticeQueue<NoticeOptions>());
  const progressNotices = useRef(new Map<symbol, { message: string; shown: boolean }>());
  const presentedProgress = useRef<symbol | null>(null);
  const restoreProgress = useRef<(except?: symbol | null) => void>(() => {});
  const displayedNotice = useRef<InternalNotice | null>(null);
  const advanceResult = useRef<(key: string) => void>(() => {});
  const noticeRevision = useRef(0);

  const opacity = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(-10)).current;
  const borderProgress = useRef(new Animated.Value(1)).current;

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const resetBorderProgress = useCallback(() => {
    borderProgress.stopAnimation();
    borderProgress.setValue(1);
  }, [borderProgress]);

  const stopBorderProgress = useCallback(() => {
    borderProgress.stopAnimation();
    borderProgress.setValue(0);
  }, [borderProgress]);

  const animateIn = useCallback(() => {
    opacity.setValue(0);
    translateY.setValue(-10);

    Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: 180,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }),
      Animated.timing(translateY, {
        toValue: 0,
        duration: 180,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();
  }, [opacity, translateY]);

  const animateOut = useCallback((onDone?: () => void) => {
    Animated.parallel([
      Animated.timing(opacity, {
        toValue: 0,
        duration: 160,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }),
      Animated.timing(translateY, {
        toValue: -10,
        duration: 160,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }),
    ]).start(() => onDone?.());
  }, [opacity, translateY]);

  const clearPresentation = useCallback(() => {
    animatedNoticeIdRef.current = null;
    displayedNotice.current = null;
    presentedProgress.current = null;
    setNotice(null);
    setBoxSize({ width: 0, height: 0 });
  }, []);

  const dismissNotice = useCallback(() => {
    if (!displayedNotice.current) return;
    const resultKey = operationQueue.current.active;
    const progressKey = presentedProgress.current;
    const revision = ++noticeRevision.current;
    clearHideTimer();
    stopBorderProgress();

    animateOut(() => {
      if (revision !== noticeRevision.current) return;
      clearPresentation();
      if (resultKey) advanceResult.current(resultKey);
      else restoreProgress.current(progressKey);
    });
  }, [animateOut, clearHideTimer, clearPresentation, stopBorderProgress]);

  // Screens clear their own chrome when leaving or rebuilding a review. Only
  // the banner's Close action or timeout may consume a queued result.
  const hideNotice = useCallback(() => {
    if (!operationQueue.current.active && !presentedProgress.current) dismissNotice();
  }, [dismissNotice]);

  const showNotice = useCallback((input: NoticeOptions, resultKey?: string, progressKey?: symbol) => {
    if (!resultKey && !progressKey && (input.type ?? 'neutral') === 'neutral') {
      for (const progress of progressNotices.current.values()) {
        if (progress.message !== input.message) continue;
        if (!displayedNotice.current && !operationQueue.current.active && !operationQueue.current.paused) {
          progress.shown = false;
          restoreProgress.current();
        }
        return;
      }
    }
    if (!resultKey && (input.persistOnRouteChange || operationQueue.current.active || operationQueue.current.paused)) {
      if (input.persistOnRouteChange || input.type === 'error') {
        const item = operationQueue.current.enqueue(`local:${buildNoticeDedupeKey(input)}`, input, false);
        if (item) showNotice(item.value, item.key);
      }
      return;
    }
    const dedupeKey = buildNoticeDedupeKey(input);
    const now = Date.now();

    for (const [key, seenAt] of recentNoticeKeysRef.current.entries()) {
      if (now - seenAt > NOTICE_DEDUPE_WINDOW_MS) {
        recentNoticeKeysRef.current.delete(key);
      }
    }

    const current = displayedNotice.current;
    if (!resultKey && !progressKey && !input.actions?.length) {
      const lastSeenAt = recentNoticeKeysRef.current.get(dedupeKey);
      if ((current && buildNoticeDedupeKey(current) === dedupeKey) ||
          (lastSeenAt !== undefined && now - lastSeenAt < NOTICE_DEDUPE_WINDOW_MS)) return;
      recentNoticeKeysRef.current.set(dedupeKey, now);
    }
    noticeRevision.current += 1;

    clearHideTimer();
    stopBorderProgress();
    opacity.stopAnimation();
    translateY.stopAnimation();
    animatedNoticeIdRef.current = null;

    const prepared = normalizeNotice(input, nextIdRef.current++);
    displayedNotice.current = prepared;
    presentedProgress.current = progressKey ?? null;
    setBoxSize({ width: 0, height: 0 });
    setNotice(prepared);
  }, [clearHideTimer, opacity, stopBorderProgress, translateY]);

  restoreProgress.current = except => {
    if (operationQueue.current.active || operationQueue.current.paused || displayedNotice.current) return;
    for (const [key, progress] of progressNotices.current) {
      if (key === except || progress.shown) continue;
      progress.shown = true;
      showNotice({ message: progress.message, type: 'neutral', duration: OPERATION_PROGRESS_MS }, undefined, key);
      break;
    }
  };

  const showOperationProgress = useCallback((message: string) => {
    const key = Symbol();
    progressNotices.current.set(key, { message, shown: false });
    restoreProgress.current();
    return () => {
      progressNotices.current.delete(key);
      if (presentedProgress.current === key) dismissNotice();
    };
  }, [dismissNotice]);

  advanceResult.current = key => {
    const next = operationQueue.current.finish(key);
    if (next) showNotice(next.value, next.key);
    else restoreProgress.current();
  };
  const showOperationError = useCallback((_wallet: string, message: string, _summary: string) => {
    // A quote, timeout or retry prompt is not a terminal receipt.
    showNotice({ type: 'error', message, duration: 4500, persistOnRouteChange: true });
  }, [showNotice]);

  const showOperationResult = useCallback<NoticeContextValue['showOperationResult']>((key, type, message, wallet, evidence) => {
    const resultKey = /^[a-f0-9]{64}$/i.test(key) ? key.toLowerCase() : key;
    const allowed = evidence?.allowed ?? (() => true);
    const showFailure = () => {
      if (type !== 'error' || !allowed()) return;
      const item = operationQueue.current.enqueue(resultKey, { type, message, duration: 5000, persistOnRouteChange: true });
      if (item) showNotice(item.value, item.key);
    };
    if (!wallet) {
      showFailure();
      return Promise.resolve();
    }
    const written = operationCenter.record(wallet, { key: resultKey, type, message,
      timestamp: evidence?.timestamp ?? Date.now() }, allowed).then(inserted => { if (inserted) showFailure(); });
    // Screen callers may ignore the promise; observers await it before
    // checkpointing the journal, so a storage failure can be retried.
    void written.catch(() => {});
    return written;
  }, [showNotice]);

  const showIncomingTransfer = useCallback((key: string, message: string) => {
    const item = operationQueue.current.enqueue(key, { type: 'success', message, duration: 4500, persistOnRouteChange: true });
    if (item) showNotice(item.value, item.key);
  }, [showNotice]);

  const showNoticeOnRoute = useCallback((pathname: string, options: NoticeOptions) => {
    routeNotice.current = { pathname, options };
  }, []);

  const setPresentationBlocked = useCallback((reason: string | symbol, blocked: boolean) => {
    if (blocked) {
      const wasPaused = operationQueue.current.paused;
      operationQueue.current.pause(reason);
      if (wasPaused) return;
      ++noticeRevision.current;
      clearHideTimer();
      stopBorderProgress();
      opacity.stopAnimation();
      translateY.stopAnimation();
      clearPresentation();
      return;
    }
    const result = operationQueue.current.resume(reason);
    if (result) showNotice(result.value, result.key);
    else restoreProgress.current();
  }, [clearHideTimer, clearPresentation, opacity, showNotice, stopBorderProgress, translateY]);

  const onRouteChange = useCallback((pathname: string) => {
    const queued = routeNotice.current;
    routeNotice.current = null;
    setPresentationBlocked('route-lock', pathname === '/unlock');
    if (operationQueue.current.paused || operationQueue.current.active) return;
    if (presentedProgress.current) return;
    if (queued?.pathname === pathname) showNotice(queued.options);
    else hideNotice();
  }, [hideNotice, setPresentationBlocked, showNotice]);

  const borderPerimeter = useMemo(
    () => getRoundedRectPerimeter(boxSize.width, boxSize.height, NOTICE_RADIUS),
    [boxSize.height, boxSize.width]
  );

  const isAutoNotice = notice?.dismissMode === 'auto';

  useEffect(() => {
    if (!notice) return;
    if (animatedNoticeIdRef.current !== notice.id) {
      animateIn();
      animatedNoticeIdRef.current = notice.id;
    }
    clearHideTimer();
    if (notice.dismissMode !== 'auto') {
      stopBorderProgress();
      return;
    }
    resetBorderProgress();
    Animated.timing(borderProgress, {
      toValue: 0,
      duration: notice.duration,
      easing: Easing.linear,
      useNativeDriver: false,
    }).start();

    hideTimerRef.current = setTimeout(() => {
      if (displayedNotice.current?.id === notice.id) dismissNotice();
    }, notice.duration);

    return () => {
      clearHideTimer();
      borderProgress.stopAnimation();
    };
  }, [
    animateIn,
    borderProgress,
    clearHideTimer,
    dismissNotice,
    notice,
    resetBorderProgress,
    stopBorderProgress,
  ]);

  const value = useMemo<NoticeContextValue>(() => ({
    showNotice,
    showOperationProgress,
    showOperationResult,
    showIncomingTransfer,
    showOperationError,
    hideNotice,
    showNoticeOnRoute,
    onRouteChange,
    setPresentationBlocked,
    showSuccessNotice: (message, duration = 5000) =>
      showNotice({ type: 'success', message, duration, dismissMode: 'auto' }),
    showErrorNotice: (message, duration = 5000) =>
      showNotice({ type: 'error', message, duration, dismissMode: 'auto' }),
    showNeutralNotice: (message, duration = 5000) =>
      showNotice({ type: 'neutral', message, duration, dismissMode: 'auto' }),
    showUpdateNotice: (message, duration = 5000) =>
      showNotice({ type: 'update', message, duration, dismissMode: 'auto' }),
    showStickyNotice: (message, type = 'neutral') =>
      showNotice({ type, message, dismissMode: 'sticky' }),
    showAckNotice: (message, actions, type = 'neutral') =>
      showNotice({ type, message, dismissMode: 'ack', actions }),
  }), [hideNotice, onRouteChange, setPresentationBlocked, showNotice, showNoticeOnRoute, showOperationError, showOperationProgress, showOperationResult, showIncomingTransfer]);

  const borderGlowColor =
    notice?.type === 'success'
      ? colors.green
      : notice?.type === 'error'
        ? colors.red
        : notice?.type === 'update'
          ? colors.accent
          : colors.lightCool;

  const messageColor =
    notice?.type === 'success'
      ? colors.green
      : notice?.type === 'error'
        ? colors.red
        : notice?.type === 'update'
          ? colors.accent
          : colors.lightCool;

  const actions = notice?.actions ?? [];
  const animatedVisibleBorder = borderProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.001, borderPerimeter],
  });

  return (
    <NoticeContext.Provider value={value}>
      {children}

      {notice ? (
        <View
          pointerEvents="box-none"
          style={[
            styles.layer,
            {
              top:
                Math.max(insets.top, NAV_HEADER_TOP_PADDING) +
                NAV_HEADER_DROP_OFFSET +
                NAV_HEADER_HEIGHT + 8,
              left: Math.max(insets.left, NAV_HEADER_SIDE_PADDING),
              right: Math.max(insets.right, NAV_HEADER_SIDE_PADDING),
            },
          ]}
        >
          <AnimatedPressable
            key={notice.id}
            onLayout={(event) => {
              if (displayedNotice.current?.id !== notice.id) return;
              const { width, height } = event.nativeEvent.layout;
              if (width !== boxSize.width || height !== boxSize.height) {
                setBoxSize({ width, height });
              }
            }}
            style={[
              styles.notice,
              {
                opacity,
                transform: [{ translateY }],
              },
            ]}
          >
            {isAutoNotice && borderPerimeter > 0 ? (
              <View pointerEvents="none" style={styles.borderOverlay}>
                <Svg width={boxSize.width} height={boxSize.height}>
                  <Rect
                    x={NOTICE_STROKE / 2}
                    y={NOTICE_STROKE / 2}
                    width={Math.max(boxSize.width - NOTICE_STROKE, 0)}
                    height={Math.max(boxSize.height - NOTICE_STROKE, 0)}
                    rx={NOTICE_RADIUS}
                    ry={NOTICE_RADIUS}
                    stroke="rgba(255,255,255,0.10)"
                    strokeWidth={NOTICE_STROKE}
                    fill="none"
                  />
                  <AnimatedRect
                    x={NOTICE_STROKE / 2}
                    y={NOTICE_STROKE / 2}
                    width={Math.max(boxSize.width - NOTICE_STROKE, 0)}
                    height={Math.max(boxSize.height - NOTICE_STROKE, 0)}
                    rx={NOTICE_RADIUS}
                    ry={NOTICE_RADIUS}
                    stroke={borderGlowColor}
                    strokeWidth={NOTICE_STROKE}
                    fill="none"
                    strokeLinecap="butt"
                    strokeDasharray={[animatedVisibleBorder, borderPerimeter]}
                    strokeDashoffset={0}
                  />
                </Svg>
              </View>
            ) : null}

            <TouchableOpacity
              activeOpacity={0.85}
              style={styles.closeButton}
              onPress={dismissNotice}
            >
              <Ionicons name="close" size={14} color={colors.white} />
            </TouchableOpacity>

            <View style={styles.content}>
              <View style={styles.textWrap}>
                <Text
                  accessibilityLiveRegion="polite"
                  style={[styles.message, { color: messageColor }]}
                >
                  {notice.message}
                </Text>

                {actions.length > 0 ? (
                  <View style={styles.actionsWrap}>
                    {actions.map((action) => (
                      <TouchableOpacity
                        key={action.label}
                        activeOpacity={0.85}
                        style={styles.actionButton}
                        onPress={() => {
                          dismissNotice();
                          action.onPress();
                        }}
                      >
                        <Text style={styles.actionButtonText}>{action.label}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                ) : null}
              </View>
            </View>
          </AnimatedPressable>
        </View>
      ) : null}
    </NoticeContext.Provider>
  );
}

export function useNotice() {
  const context = useContext(NoticeContext);

  if (!context) {
    throw new Error('useNotice must be used inside NoticeProvider');
  }

  return context;
}

// A visible full-screen loading layout owns the surface above the review.
// Each mounted blocker has its own key so a blur/unmount cannot unlock another.
export function useNoticePresentationBlock(blocked: boolean) {
  const setPresentationBlocked = useContext(NoticeContext)?.setPresentationBlocked;
  useLayoutEffect(() => {
    if (!blocked || !setPresentationBlocked) return;
    const reason = Symbol();
    setPresentationBlocked(reason, true);
    return () => setPresentationBlocked(reason, false);
  }, [blocked, setPresentationBlocked]);
}

const styles = StyleSheet.create({
  layer: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 2147483000,
    pointerEvents: 'box-none',
  },

  notice: {
    width: '100%',
    maxWidth: 420,
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderRadius: NOTICE_RADIUS,
    backgroundColor: 'rgba(26,26,26,0.98)',
    shadowColor: '#000',
    shadowOpacity: 0.42,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 10 },
    elevation: 18,
  },

  borderOverlay: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: NOTICE_RADIUS,
  },

  content: {
    alignItems: 'center',
    justifyContent: 'center',
    marginHorizontal: 28,
  },

  textWrap: {
    width: '100%',
    alignItems: 'center',
    gap: 12,
  },

  message: {
    fontFamily: fontFamilies.displaySemi,
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
  },

  closeButton: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 34,
    height: 34,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    borderRadius: 999,
    backgroundColor: 'rgb(0,0,0)',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.32,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 12,
    zIndex: 2,
  },

  actionsWrap: {
    width: '100%',
    gap: 8,
  },

  actionButton: {
    minHeight: 42,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: 'rgba(255,105,0,0.16)',
    backgroundColor: 'rgba(255,105,0,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },

  actionButtonText: {
    textTransform: 'uppercase',
    color: colors.accent,
    fontSize: 14,
    lineHeight: 18,
    fontFamily: fontFamilies.displaySemi,
  },
});
