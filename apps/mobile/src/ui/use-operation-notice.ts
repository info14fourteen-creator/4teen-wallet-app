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
  return useCallback((txId: string, wallet: string, message: string, destination: '/wallet' | '/liquidity-controller' | '/ambassador-program', background = false) => {
    notice.showOperationResult(txId, 'success', message, wallet);
    if (!background && currentFocus.current) router.replace(destination);
  }, [notice, router]);
}
