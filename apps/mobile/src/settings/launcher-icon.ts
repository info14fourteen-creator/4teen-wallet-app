import { requireOptionalNativeModule } from 'expo';
import type { ImageSourcePropType } from 'react-native';
import catalog from '../../assets/launcher-icons/catalog.json';

const previews = {
  black: require('../../assets/launcher-icons/previews/black.png'),
  graphite: require('../../assets/launcher-icons/previews/graphite.png'),
  petrol: require('../../assets/launcher-icons/previews/petrol.png'),
  indigo: require('../../assets/launcher-icons/previews/indigo.png'),
  plum: require('../../assets/launcher-icons/previews/plum.png'),
  porcelain: require('../../assets/launcher-icons/previews/porcelain.png'),
  champagne: require('../../assets/launcher-icons/previews/champagne.png'),
  glacier: require('../../assets/launcher-icons/previews/glacier.png'),
  sage: require('../../assets/launcher-icons/previews/sage.png'),
  lilac: require('../../assets/launcher-icons/previews/lilac.png'),
} satisfies Record<string, ImageSourcePropType>;
type Variant = keyof typeof previews;
export type LauncherIconId = 'classic' | Variant;

export const launcherIconChoices: { id: LauncherIconId; label: string; image: ImageSourcePropType }[] = [
  { id: 'classic', label: 'Classic', image: require('../../assets/images/icon.png') },
  ...(catalog as Variant[]).map(id => ({ id, label: id, image: previews[id] })),
];

const native = requireOptionalNativeModule<{
  getState(): Promise<{ available: boolean; current: string }>;
  setIcon(id: string): Promise<void>;
}>('FourteenLauncherIcon');

export type LauncherIconState = { available: boolean; current: LauncherIconId };
const unavailable: LauncherIconState = { available: false, current: 'classic' };

export async function getLauncherIconState(): Promise<LauncherIconState> {
  if (!native) return unavailable;
  const state = await native.getState();
  const choice = launcherIconChoices.find(item => item.id === state.current);
  return { available: state.available === true, current: choice?.id ?? 'classic' };
}

export async function setLauncherIcon(id: LauncherIconId) {
  if (!native || !launcherIconChoices.some(item => item.id === id)) throw new Error('Unavailable launcher icon');
  await native.setIcon(id);
}
