import { Linking } from 'react-native';
import type { Router } from 'expo-router';
import { normalizeBrowserUrl, shouldOpenExternally } from '../features/browser-url';

export async function openInAppBrowser(router: Router, rawUrl: string) {
  const url = normalizeBrowserUrl(rawUrl) ?? 'https://4teen.me';

  if (shouldOpenExternally(url)) {
    await Linking.openURL(url);
    return;
  }

  router.push({
    pathname: '/browser',
    params: { url },
  } as any);
}
