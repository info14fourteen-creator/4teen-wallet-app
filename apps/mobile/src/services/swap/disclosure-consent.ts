import AsyncStorage from '../../privacy/async-storage';

export const SWAP_DISCLOSURE_CONSENT_KEY = 'swap.sunio.disclosure.universal-v1';

export async function hasAcceptedSwapDisclosure(): Promise<boolean> {
  return (await AsyncStorage.getItem(SWAP_DISCLOSURE_CONSENT_KEY)) === 'accepted';
}

export async function acceptSwapDisclosure(): Promise<void> {
  await AsyncStorage.setItem(SWAP_DISCLOSURE_CONSENT_KEY, 'accepted');
}
