import { useCallback, useEffect, useRef } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { useRouter } from 'expo-router';
import { useNotice } from '../notice/notice-provider';

export function useOperationNotice() {
  const focused = useIsFocused();
  const currentFocus = useRef(focused);
  currentFocus.current = focused;
  useEffect(() => () => { currentFocus.current = false; }, []);
  const router = useRouter();
  const notice = useNotice();
  return useCallback((message: string, destination: '/wallet' | '/liquidity-controller' | '/ambassador-program') => {
    if (!currentFocus.current) {
      notice.showSuccessNotice(message, 4500);
      return;
    }
    notice.showNoticeOnRoute(destination, { type: 'success', message, duration: 4500 });
    router.replace(destination);
  }, [notice, router]);
}
