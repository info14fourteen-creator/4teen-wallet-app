import { Redirect } from 'expo-router';
import NativeSwapConfirm from './swap-confirm-screen.android';

export default function SwapConfirmScreen() {
  if (process.env.EXPO_PUBLIC_IOS_NATIVE_SWAP_QA === '1') {
    return <NativeSwapConfirm />;
  }
  return <Redirect href="/wallet" />;
}
