import { useCallback, useEffect, useRef, useState } from 'react';
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, ScrollView } from 'react-native';

const FIELD_GAP = 12;

/** The custom keypad is a sibling of the scroll view, not the system IME. */
export function useAmountKeypadLayout(visible: boolean) {
  const scrollView = useRef<ScrollView | null>(null);
  const scrollY = useRef(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [sectionY, setSectionY] = useState<number>();
  const [field, setField] = useState<{ y: number; height: number }>();

  // KeyboardAwareScrollView's innerRef is the native ScrollView at runtime.
  const innerRef = useCallback((view: unknown) => { scrollView.current = view as ScrollView | null; }, []);
  const onViewportLayout = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    setViewportHeight(nativeEvent.layout.height);
  }, []);
  const onScroll = useCallback(({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollY.current = nativeEvent.contentOffset.y;
  }, []);
  const onAmountSectionLayout = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    setSectionY(nativeEvent.layout.y);
  }, []);
  const onAmountFieldLayout = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    const { y, height } = nativeEvent.layout;
    setField(previous => previous?.y === y && previous.height === height ? previous : { y, height });
  }, []);

  useEffect(() => {
    if (!visible || sectionY === undefined || !field?.height || !viewportHeight) return;
    // Layout also fires when Android finishes hiding its system IME or a
    // picker closes. Recompute against the new viewport, not a fixed timer.
    const frame = requestAnimationFrame(() => {
      const top = sectionY + field.y;
      const bottom = top + field.height;
      const offset = Math.max(0, scrollY.current);
      const gap = Math.min(FIELD_GAP, Math.max(0, (viewportHeight - field.height) / 2));
      const target = top < offset + gap || field.height > viewportHeight
        ? Math.max(0, top - gap)
        : bottom > offset + viewportHeight - gap ? bottom - viewportHeight + gap : offset;
      if (Math.abs(target - offset) >= 1) scrollView.current?.scrollTo({ y: target, animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [field, sectionY, viewportHeight, visible]);

  return {
    onAmountSectionLayout,
    onAmountFieldLayout,
    scrollProps: {
      innerRef, onLayout: onViewportLayout, onScroll, scrollEventThrottle: 16,
      // A pending keyboardDidHide must not undo the amount scroll.
      enableResetScrollToCoords: false,
    },
  };
}
