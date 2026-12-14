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
const pulls = new Map<string, { task: Promise<boolean>; controller: AbortController; allowed: Allowed }>();
const stops = new Map<string, Promise<void>>();
const revoking = new Set<string>();
const checkedTokenVersion = new Map<string, number>();
const registrationAgeMs = 24 * 60 * 60_000;
const tokenCacheMs = 60_000;
const available = Platform.OS === 'ios' || Platform.OS === 'android';
export const incomingPushClientEnabled = available && Constants.expoConfig?.extra?.incomingPushEnabled === true;
type Subscription = { secret: string; token?: string; active: boolean; locale?: string; refreshed?: number; outgoing?: boolean };
type Allowed = () => boolean;
const isRevoking = (wallet: string) => stops.has(wallet) || revoking.has(wallet);
let setupForegroundHandler = false;
let tokenVersion = 0;
type DeviceToken = { token: string; version: number; checkedAt: number };
let deviceToken: DeviceToken | undefined;
let tokenLookup: Promise<DeviceToken | null> | undefined;
let latestNativeToken: string | undefined;

export function invalidateIncomingPushDeviceToken(native?: { data: unknown }) {
  const value = native?.data;
  if (typeof value !== 'string' || !value || latestNativeToken === value) return false;
  latestNativeToken = value;
  tokenVersion++;
  deviceToken = undefined;
  return true;
}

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

async function getDeviceToken(sdk: Awaited<ReturnType<typeof notifications>>) {
  if (deviceToken?.version === tokenVersion && Date.now() - deviceToken.checkedAt < tokenCacheMs) return deviceToken;
  if (!tokenLookup) {
    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    if (typeof projectId !== 'string' || !projectId) throw new Error('Missing Expo project');
    const startedAt = tokenVersion;
    const pending = (async () => {
      // Both APNs and FCM can emit a native-token callback as part of this
      // read. Capture the version AFTER the read and exchange that exact token;
      // only a genuinely different native token should invalidate the result.
      const native = await sdk.getDevicePushTokenAsync();
      if (typeof native.data !== 'string' || !native.data ||
          (startedAt !== tokenVersion && latestNativeToken !== native.data)) return null;
      invalidateIncomingPushDeviceToken(native);
      const version = tokenVersion;
      const { data: token } = await sdk.getExpoPushTokenAsync({ projectId, devicePushToken: native });
      const result = { token, version, checkedAt: Date.now() };
      if (version === tokenVersion) deviceToken = result;
      return result;
    })();
    tokenLookup = pending;
    void pending.finally(() => { if (tokenLookup === pending) tokenLookup = undefined; }).catch(() => {});
  }
  // Expo's native token lookup has no cancel API. Bound how long a caller
  // waits, but don't start overlapping native lookups after a timeout.
  const result = await withDeadline(() => tokenLookup!, 9_000);
  return result?.version === tokenVersion ? result : null;
}

function exclusive<T>(wallet: string, run: () => Promise<T>) {
  const task = (serial.get(wallet) ?? Promise.resolve()).catch(() => {}).then(run);
  serial.set(wallet, task);
  void task.catch(() => {}).finally(() => { if (serial.get(wallet) === task) serial.delete(wallet); });
  return task;
}

async function withDeadline<T>(run: (signal: AbortSignal) => Promise<T>, timeoutMs: number, owner?: AbortSignal) {
  if (owner?.aborted) throw new Error('Incoming push request interrupted');
  const controller = new AbortController();
  const abort = () => controller.abort();
  owner?.addEventListener('abort', abort);
  const timer = setTimeout(abort, timeoutMs);
  let rejectOnAbort: () => void = () => {};
  try {
    const interrupted = new Promise<never>((_, reject) => {
      rejectOnAbort = () => reject(new Error('Incoming push request interrupted'));
      controller.signal.addEventListener('abort', rejectOnAbort);
    });
    return await Promise.race([interrupted, run(controller.signal)]);
  } finally {
    clearTimeout(timer);
    owner?.removeEventListener('abort', abort);
    controller.signal.removeEventListener('abort', rejectOnAbort);
  }
}

async function api(path: string, data: object, secret: string, method = 'POST', timeoutMs = 9_000, owner?: AbortSignal) {
  return withDeadline(async signal => {
    const response = await fetch(FOURTEEN_API_BASE_URL + '/incoming-push/' + path, {
      method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret },
      body: JSON.stringify(data), signal,
    });
    if (!response.ok) throw new Error('Incoming push request failed');
    return response.status === 204 ? null : await response.json();
  }, timeoutMs, owner);
}
async function read(wallet: string): Promise<Subscription | null> {
  if (!available) return null;
  const raw = await SecureStore.getItemAsync(secureKey(wallet));
  if (!raw) return null;
  const value = JSON.parse(raw) as Subscription;
  if (!/^[a-f0-9]{64}$/.test(value.secret) || typeof value.active !== 'boolean') throw new Error('Invalid local push registration');
  return value;
}

async function revoke(wallet: string, current: Subscription, forDeletion = false) {
  revoking.add(wallet);
  const pull = pulls.get(wallet);
  pull?.controller.abort();
  try {
    // Remember the local opt-out even if the remote DELETE never acknowledges.
    // Keep the revocation secret so Settings can retry without opting back in.
    if (current.active && !forDeletion) {
      await SecureStore.setItemAsync(secureKey(wallet), JSON.stringify({ ...current, active: false }));
    }
    await api('subscription', { wallet }, current.secret, 'DELETE');
    // A local record/checkpoint already in progress must settle before deletion.
    await pull?.task.catch(() => {});
    checkedTokenVersion.delete(wallet);
    if (!forDeletion) {
      await SecureStore.deleteItemAsync(secureKey(wallet));
      await storage.removeItem(cursorKey(wallet));
    }
  } finally { revoking.delete(wallet); }
}

export function stopIncomingPush(wallet: string, forDeletion = false) {
  const existing = stops.get(wallet);
  if (existing) return existing;
  const task = exclusive(wallet, async () => {
    const current = await read(wallet);
    if (current) await revoke(wallet, current, forDeletion);
  });
  stops.set(wallet, task);
  pulls.get(wallet)?.controller.abort();
  void task.finally(() => { if (stops.get(wallet) === task) stops.delete(wallet); }).catch(() => {});
  return task;
}
export const incomingPushSecureKey = secureKey;
export async function registerOutgoingPush(watch: { wallet: string; hash: string; purpose: keyof typeof operationLabels }) {
  if (!incomingPushClientEnabled || isLocalDeletionInProgress() || isRevoking(watch.wallet)) return;
  const current = await read(watch.wallet);
  if (!current?.active || current.outgoing !== true || isLocalDeletionInProgress() || isRevoking(watch.wallet)) return;
  await api('watch-outgoing', watch, current.secret, 'POST', 1100);
}

export async function incomingPushStatus(wallet: string) {
  const current = await read(wallet);
  return current?.active ? current.outgoing === true ? 'on' : 'incoming-only' : current ? 'pending' : 'off';
}

export async function startOrRefreshIncomingPush(wallet: WalletMeta, locale: string, explicit: boolean, allowed: Allowed) {
  const eligible = () => allowed() && !isLocalDeletionInProgress() && !isRevoking(wallet.address);
  return exclusive(wallet.address, async () => {
    if (!incomingPushClientEnabled || wallet.kind === 'watch-only' || !eligible()) return false;
    const current = await read(wallet.address);
    if (!explicit && !current?.active) return false;
    const sdk = await notifications();
    if (!eligible()) return false;
    if (Platform.OS === 'android') await withDeadline(() => sdk.setNotificationChannelAsync(channelId, {
      name: '4TEEN', importance: sdk.AndroidImportance.DEFAULT,
    }), 9_000);
    let permission = await withDeadline(() => sdk.getPermissionsAsync(), 9_000);
    if (explicit && !permission.granted && eligible()) {
      permission = await sdk.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true } });
    }
    if (!permission.granted) {
      if (current && eligible()) await revoke(wallet.address, current);
      return false;
    }
    if (!eligible()) return false;
    const fresh = !explicit && current?.locale === locale && current.refreshed &&
      Date.now() >= current.refreshed && Date.now() - current.refreshed < registrationAgeMs;
    if (fresh && current.token && (checkedTokenVersion.get(wallet.address) ?? 0) === tokenVersion) return true;
    const device = await getDeviceToken(sdk);
    if (!device || !eligible()) return false;
    const { token, version } = device;
    if (fresh && current.token === token) {
      checkedTokenVersion.set(wallet.address, version);
      return true;
    }
    const secret = current?.secret ?? Array.from(await Crypto.getRandomBytesAsync(32), b => b.toString(16).padStart(2, '0')).join('');
    const outgoing = explicit || current?.outgoing === true;
    const input = { wallet: wallet.address, token, locale, ...(outgoing ? { outgoing: true } : {}) };
    if (!current) {
      // Persist the revocation handle before any request may create a subscription.
      await SecureStore.setItemAsync(secureKey(wallet.address), JSON.stringify({ secret, active: false }));
    }
    const stillCurrent = () => eligible() && version === tokenVersion;
    if (!stillCurrent()) return false;
    const challenge = await api('challenge', input, secret);
    if (!stillCurrent()) return false;
    const local = await getWalletSecret(wallet.id);
    const key = (local?.privateKey || (local?.mnemonic
      ? TronWeb.fromMnemonic(local.mnemonic.trim(), "m/44'/195'/0'/0/0").privateKey : ''))
      .trim().replace(/^0x/i, '');
    if (!key || TronWeb.address.fromPrivateKey(key) !== wallet.address ||
        typeof challenge?.id !== 'string' || typeof challenge?.message !== 'string' ||
        !challenge.message.startsWith((outgoing ? '4TEEN Wallet incoming and outgoing notifications' : '4TEEN Wallet incoming notifications') +
          '\nRegister this device only. No transaction or payment.\n' + wallet.address + '\n' + challenge.id + '\n')) {
      throw new Error('Invalid push proof challenge');
    }
    const fields = [wallet.address, token, secret, locale];
    const binding = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,
      JSON.stringify(outgoing ? [...fields, 'outgoing'] : fields));
    if (challenge.message.split('\n')[4] !== binding || !stillCurrent()) return false;
    const tron = new TronWeb({ fullHost: FOURTEEN_API_BASE_URL + '/trongrid' });
    const proof = await tron.trx.signMessageV2(challenge.message, key);
    if (!stillCurrent()) return false;
    const result = await api('register', { ...input, challengeId: challenge.id, proof }, secret);
    if (result?.ok !== true) throw new Error('Push registration was not accepted');
    await SecureStore.setItemAsync(secureKey(wallet.address), JSON.stringify({ secret, token, active: true, outgoing, locale, refreshed: Date.now() }));
    checkedTokenVersion.set(wallet.address, version);
    return true;
  });
}

export async function syncIncomingPushFeed(
  wallet: string, t: (key: string, params?: Record<string, string>) => string, allowed: Allowed, owner?: AbortSignal,
) {
  const eligible = () => allowed() && !owner?.aborted && !isLocalDeletionInProgress() && !isRevoking(wallet);
  if (!eligible()) return false;
  const previous = pulls.get(wallet);
  if (previous) {
    if (previous.allowed()) return false;
    previous.controller.abort();
    await previous.task.catch(() => {});
    if (!eligible() || pulls.has(wallet)) return false;
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  owner?.addEventListener('abort', abort);
  const guard = () => eligible() && !controller.signal.aborted;
  const task = pullIncomingPushFeed(wallet, t, guard, controller.signal);
  pulls.set(wallet, { task, controller, allowed: guard });
  try { return await task; }
  finally {
    owner?.removeEventListener('abort', abort);
    if (pulls.get(wallet)?.task === task) pulls.delete(wallet);
  }
}

async function pullIncomingPushFeed(wallet: string, t: (key: string, params?: Record<string, string>) => string, allowed: Allowed, signal: AbortSignal) {
  const current = await read(wallet);
  if (!current?.active || !allowed()) return false;
  const outgoing = current.outgoing === true;
  let after = (await storage.getItem(cursorKey(wallet))) ?? '0';
  let inserted = false;
  for (let page = 0; page < 4 && allowed(); page++) {
    const feed = await api('feed', { wallet, after, ...(outgoing && { operationResults: true }) },
      current.secret, 'POST', 9_000, signal);
    if (await mergeIncomingPushFeed(feed?.events, after, event => {
      if ('purpose' in event && !outgoing) return Promise.resolve(false);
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
