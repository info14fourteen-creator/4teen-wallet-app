import AsyncStorage from '@react-native-async-storage/async-storage';

export const SWAP_DISCLOSURE_CONSENT_KEY = 'swap.sunio.disclosure.v1';

export async function hasAcceptedSwapDisclosure(): Promise<boolean> {
  return (await AsyncStorage.getItem(SWAP_DISCLOSURE_CONSENT_KEY)) === 'accepted';
}

export async function acceptSwapDisclosure(): Promise<void> {
  await AsyncStorage.setItem(SWAP_DISCLOSURE_CONSENT_KEY, 'accepted');
}
