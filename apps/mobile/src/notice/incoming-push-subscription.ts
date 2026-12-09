import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import { Platform } from 'react-native';
import { TronWeb } from 'tronweb';
import { FOURTEEN_API_BASE_URL } from '../config/tron';
import { getWalletSecret, type WalletMeta } from '../services/wallet/storage';
import storage from '../privacy/async-storage';
import * as SecureStore from '../privacy/secure-store';
import { isLocalDeletionInProgress } from '../privacy/deletion-barrier';
import { mergeIncomingPushFeed } from './incoming-push-feed';
import { operationCenter } from './operation-center';
import { operationLabels } from '../services/wallet/operation-receipts';

const secureKey = (wallet: string) => 'incoming_push_v1.' + wallet;
const cursorKey = (wallet: string) => 'incoming-push-cursor:v1:' + wallet;
const channelId = 'incoming-transfers';
const serial = new Map<string, Promise<unknown>>();
const available = Platform.OS === 'ios' || Platform.OS === 'android';
export const incomingPushClientEnabled = available && Constants.expoConfig?.extra?.incomingPushEnabled === true;
type Subscription = { secret: string; token?: string; active: boolean; locale?: string; refreshed?: number; outgoing?: boolean };
type Allowed = () => boolean;
let setupForegroundHandler = false;
async function notifications() {
  const sdk = await import('expo-notifications');
  if (!setupForegroundHandler) {
    setupForegroundHandler = true;
    sdk.setNotificationHandler({ handleNotification: async () => ({
      shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false,
    }) });
  }
  return sdk;
}
function exclusive<T>(wallet: string, run: () => Promise<T>) {
  const task = (serial.get(wallet) ?? Promise.resolve()).catch(() => {}).then(run);
  serial.set(wallet, task);
  void task.catch(() => {}).finally(() => { if (serial.get(wallet) === task) serial.delete(wallet); });
  return task;
}

async function api(path: string, data: object, secret: string, method = 'POST', timeoutMs = 9_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(FOURTEEN_API_BASE_URL + '/incoming-push/' + path, {
      method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret },
      body: JSON.stringify(data), signal: controller.signal,
    });
    if (!response.ok) throw new Error('Incoming push request failed');
    return response.status === 204 ? null : await response.json();
  } finally { clearTimeout(timer); }
}
async function read(wallet: string): Promise<Subscription | null> {
  if (!available) return null;
  const raw = await SecureStore.getItemAsync(secureKey(wallet));
  if (!raw) return null;
  const value = JSON.parse(raw) as Subscription;
  if (!/^[a-f0-9]{64}$/.test(value.secret) || typeof value.active !== 'boolean') throw new Error('Invalid local push registration');
  return value;
}

export async function stopIncomingPush(wallet: string, forDeletion = false) {
  return exclusive(wallet, async () => {
    const current = await read(wallet);
    if (!current) return;
    await api('subscription', { wallet }, current.secret, 'DELETE');
    if (!forDeletion) {
      await SecureStore.deleteItemAsync(secureKey(wallet));
      await storage.removeItem(cursorKey(wallet));
    }
  });
}
export const incomingPushSecureKey = secureKey;
export async function registerOutgoingPush(watch: { wallet: string; hash: string; purpose: keyof typeof operationLabels }) {
  if (!incomingPushClientEnabled || isLocalDeletionInProgress()) return;
  const current = await read(watch.wallet);
  if (!current?.active || !current.outgoing || isLocalDeletionInProgress()) return;
  await api('watch-outgoing', watch, current.secret, 'POST', 1100);
}

export async function incomingPushStatus(wallet: string) {
  const current = await read(wallet);
  return current?.active ? current.outgoing ? 'on' : 'incoming-only' : current ? 'pending' : 'off';
}

export async function startOrRefreshIncomingPush(wallet: WalletMeta, locale: string, explicit: boolean, allowed: Allowed, force = false) {
  return exclusive(wallet.address, async () => {
    if (!incomingPushClientEnabled || wallet.kind === 'watch-only' || isLocalDeletionInProgress() || !allowed()) return false;
    const current = await read(wallet.address);
    if (!explicit && !current?.active) return false;
    const sdk = await notifications();
    if (Platform.OS === 'android') await sdk.setNotificationChannelAsync(channelId, {
      name: '4TEEN', importance: sdk.AndroidImportance.DEFAULT,
    });
    let permission = await sdk.getPermissionsAsync();
    if (explicit && !permission.granted) {
      permission = await sdk.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true } });
    }
    if (!permission.granted) {
      if (current && allowed() && !isLocalDeletionInProgress()) {
        await api('subscription', { wallet: wallet.address }, current.secret, 'DELETE');
        await SecureStore.deleteItemAsync(secureKey(wallet.address));
        await storage.removeItem(cursorKey(wallet.address));
      }
      return false;
    }
    if (!allowed() || isLocalDeletionInProgress()) return false;
    if (!force && !explicit && current?.token && current.locale === locale && current.refreshed &&
        Date.now() - current.refreshed < 24 * 60 * 60_000) return true;
    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    if (typeof projectId !== 'string' || !projectId) throw new Error('Missing Expo project');
    const token = (await sdk.getExpoPushTokenAsync({ projectId })).data;
    if (!allowed() || isLocalDeletionInProgress()) return false;
    if (!explicit && current?.token === token && current.locale === locale && current.refreshed &&
        Date.now() - current.refreshed < 24 * 60 * 60_000) return true;
    const secret = current?.secret ?? Array.from(await Crypto.getRandomBytesAsync(32), b => b.toString(16).padStart(2, '0')).join('');
    const outgoing = explicit || current?.outgoing === true;
    const input = { wallet: wallet.address, token, locale, ...(outgoing ? { outgoing: true } : {}) };
    if (!current) {
      // Persist the revocation handle before any request may create a subscription.
      await SecureStore.setItemAsync(secureKey(wallet.address), JSON.stringify({ secret, active: false }));
    }
    if (!allowed() || isLocalDeletionInProgress()) return false;
    const challenge = await api('challenge', input, secret);
    const local = await getWalletSecret(wallet.id);
    const key = local?.privateKey || (local?.mnemonic ? TronWeb.fromMnemonic(local.mnemonic.trim(), "m/44'/195'/0'/0/0").privateKey : null);
    if (!key || TronWeb.address.fromPrivateKey(key) !== wallet.address ||
        typeof challenge?.id !== 'string' || typeof challenge?.message !== 'string' ||
        !challenge.message.startsWith((outgoing ? '4TEEN Wallet incoming and outgoing notifications' : '4TEEN Wallet incoming notifications') +
          '\nRegister this device only. No transaction or payment.\n' + wallet.address + '\n' + challenge.id + '\n')) {
      throw new Error('Invalid push proof challenge');
    }
    const fields = [wallet.address, token, secret, locale];
    const binding = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,
      JSON.stringify(outgoing ? [...fields, 'outgoing'] : fields));
    if (challenge.message.split('\n')[4] !== binding || !allowed() || isLocalDeletionInProgress()) return false;
    const tron = new TronWeb({ fullHost: FOURTEEN_API_BASE_URL + '/trongrid' });
    const proof = await tron.trx.signMessageV2(challenge.message, key);
    if (!allowed() || isLocalDeletionInProgress()) return false;
    const result = await api('register', { ...input, challengeId: challenge.id, proof }, secret);
    if (result?.ok !== true) throw new Error('Push registration was not accepted');
    await SecureStore.setItemAsync(secureKey(wallet.address), JSON.stringify({ secret, token, active: true, outgoing, locale, refreshed: Date.now() }));
    return true;
  });
}

export async function syncIncomingPushFeed(wallet: string, t: (key: string, params?: Record<string, string>) => string, allowed: Allowed) {
  const current = await read(wallet);
  if (!current?.active || !allowed()) return false;
  let after = (await storage.getItem(cursorKey(wallet))) ?? '0';
  let inserted = false;
  for (let page = 0; page < 4 && allowed(); page++) {
    const feed = await api('feed', { wallet, after, operationResults: true }, current.secret);
    if (await mergeIncomingPushFeed(feed?.events, after, event => {
      const type = 'purpose' in event ? event.type : 'success';
      const message = 'purpose' in event
        ? t(type === 'success' ? '{{operation}} confirmed on TRON.' : '{{operation}} failed on TRON.',
          { operation: t(operationLabels[event.purpose]) })
        : t('Received {{amount}}', { amount: event.amount + ' ' + event.symbol });
      return operationCenter.record(wallet, { key: event.key, type, timestamp: event.timestamp, message }, allowed);
    }, async sequence => {
      await storage.setItem(cursorKey(wallet), sequence);
      after = sequence;
    }, allowed)) inserted = true;
    if (feed.events.length < 50) break;
  }
  return inserted;
}
