import * as SecureStore from '../privacy/secure-store';
import * as LocalAuthentication from 'expo-local-authentication';
import { AppState } from 'react-native';
import { isLocalDeletionInProgress } from '../privacy/deletion-barrier';

export const PASSCODE_KEY = 'fourteen_wallet_local_passcode_v1';
export const BIOMETRICS_KEY = 'fourteen_wallet_biometrics_enabled_v1';
export const AUTO_LOCK_MODE_KEY = 'fourteen_wallet_auto_lock_mode_v1';
export const DEFAULT_AUTO_LOCK_MODE = '1m';
const CHANGE_WINDOW_MS = 2 * 60_000;

export type AutoLockMode = 'disabled' | '15s' | '1m' | '5m' | 'never';

export type PasscodeChangeAuthorization = symbol;
type PasscodeDraft = { value: string; authorization?: PasscodeChangeAuthorization };
type ConfirmPasscodeResult = 'created' | 'changed' | 'mismatch' | 'restart';

let passcodeDraft: PasscodeDraft | null = null;
let changeApproval: { token: PasscodeChangeAuthorization; verifiedPin: string; expiresAt: number } | null = null;
let flowRevision = 0;
let pendingMutation: Promise<unknown> = Promise.resolve();

const isPasscode = (value: unknown): value is string => typeof value === 'string' && value.length === 6 && /^[0-9]+$/.test(value);
const readPasscode = () => SecureStore.getItemAsync(PASSCODE_KEY);
const canMutate = () => AppState.currentState === 'active' && !isLocalDeletionInProgress();
const isCurrentFlow = (revision: number) => revision === flowRevision && canMutate();

function serializeMutation<T>(mutate: () => Promise<T>): Promise<T> {
  const next = pendingMutation.then(mutate);
  pendingMutation = next.catch(() => {});
  return next;
}

function freshApproval(token: PasscodeChangeAuthorization) {
  return changeApproval?.token === token && performance.now() < changeApproval.expiresAt ? changeApproval : null;
}

export function clearPasscodeDraft() {
  passcodeDraft = null;
  changeApproval = null;
  flowRevision++;
}

// A draft and approval belong only to the current foreground interaction.
AppState.addEventListener('change', state => {
  if (state !== 'active') clearPasscodeDraft();
});

export function setPasscodeDraft(value: string, authorization?: PasscodeChangeAuthorization): boolean {
  if (!isPasscode(value) || !canMutate() || (authorization !== undefined && !freshApproval(authorization))) return false;
  passcodeDraft = { value, authorization };
  flowRevision++;
  return true;
}

export function authorizePasscodeChange(currentPasscode: string): Promise<PasscodeChangeAuthorization | null> {
  const revision = flowRevision;
  return serializeMutation(async () => {
    if (!isCurrentFlow(revision) || !await verifyPasscode(currentPasscode) || !isCurrentFlow(revision)) return null;
    clearPasscodeDraft();
    const token = Symbol();
    changeApproval = { token, verifiedPin: currentPasscode, expiresAt: performance.now() + CHANGE_WINDOW_MS };
    return token;
  });
}

export async function hasPasscode(): Promise<boolean> {
  // A corrupt but present record must not be mistaken for an unprotected wallet.
  return await readPasscode() !== null;
}

async function writePasscode(value: string, expectedPin: string | null, allowed: () => boolean): Promise<boolean> {
  if (!isPasscode(value) || !allowed()) return false;
  const mode = await getAutoLockMode();
  if (!allowed() || await readPasscode() !== expectedPin || !allowed()) return false;
  if (mode === 'disabled') {
    await setAutoLockMode(DEFAULT_AUTO_LOCK_MODE);
    if (!allowed() || await readPasscode() !== expectedPin || !allowed()) return false;
  }
  await SecureStore.setItemAsync(PASSCODE_KEY, value);
  return !isLocalDeletionInProgress();
}

/** Initialize a PIN only when no record exists. This cannot overwrite one. */
export function savePasscode(value: string): Promise<boolean> {
  const revision = flowRevision;
  const allowed = () => isCurrentFlow(revision);
  return serializeMutation(async () => {
    try {
      return await writePasscode(value, null, allowed);
    } finally {
      if (revision === flowRevision) clearPasscodeDraft();
    }
  });
}

export function confirmPasscodeDraft(value: string): Promise<ConfirmPasscodeResult> {
  const draft = passcodeDraft;
  if (!draft) return Promise.resolve('restart');
  const approval = draft.authorization === undefined ? null : freshApproval(draft.authorization);
  if (!canMutate() || (draft.authorization !== undefined && !approval) || !isPasscode(value)) {
    clearPasscodeDraft();
    return Promise.resolve('restart');
  }
  if (draft.value !== value) return Promise.resolve('mismatch');

  // Claim the exact draft and consume its grant synchronously. A second call
  // cannot restage the grant or replace this operation while storage is pending.
  passcodeDraft = null;
  changeApproval = null;
  const revision = ++flowRevision;
  const allowed = () => isCurrentFlow(revision) && (!approval || performance.now() < approval.expiresAt);
  return serializeMutation(async () => {
    try {
      const written = await writePasscode(value, approval?.verifiedPin ?? null, allowed);
      return written ? (approval ? 'changed' : 'created') : 'restart';
    } finally {
      if (flowRevision === revision) clearPasscodeDraft();
    }
  });
}

export async function verifyPasscode(value: string): Promise<boolean> {
  return isPasscode(value) && await readPasscode() === value;
}

export function passcodeReturnPath(value: unknown): string {
  if (value === '/import-seed' || value === '/import-private-key' || value === '/authentication-method') return value;
  // Create-wallet needs its draft name and word count, not an arbitrary route.
  if (typeof value === 'string' && /^\/create-wallet(?:\?[^#\r\n]*)?$/.test(value)) return value;
  return '/import-wallet';
}

export async function setBiometricsEnabled(value: boolean): Promise<void> {
  await SecureStore.setItemAsync(BIOMETRICS_KEY, value ? '1' : '0');
}

export async function getBiometricsEnabled(): Promise<boolean> {
  const stored = await SecureStore.getItemAsync(BIOMETRICS_KEY);
  return stored === '1';
}

export async function setAutoLockMode(value: AutoLockMode): Promise<void> {
  await SecureStore.setItemAsync(AUTO_LOCK_MODE_KEY, value);
}

export async function getAutoLockMode(): Promise<AutoLockMode> {
  const stored = await SecureStore.getItemAsync(AUTO_LOCK_MODE_KEY);

  if (
    stored === 'disabled' ||
    stored === '15s' ||
    stored === '1m' ||
    stored === '5m' ||
    stored === 'never'
  ) {
    return stored;
  }

  return DEFAULT_AUTO_LOCK_MODE;
}

export function getAutoLockModeLabel(mode: AutoLockMode): string {
  switch (mode) {
    case 'disabled':
      return 'Off';
    case '15s':
      return '15 sec';
    case '1m':
      return '1 min';
    case '5m':
      return '5 min';
    case 'never':
      return 'Never';
    default:
      return '1 min';
  }
}

export function getAutoLockDelayMs(mode: AutoLockMode): number | null {
  switch (mode) {
    case '15s':
      return 15_000;
    case '1m':
      return 60_000;
    case '5m':
      return 300_000;
    case 'disabled':
    case 'never':
    default:
      return null;
  }
}

export function disableWalletProtection(currentPasscode: string): Promise<boolean> {
  const revision = flowRevision;
  return serializeMutation(async () => {
    if (!isCurrentFlow(revision) || !await verifyPasscode(currentPasscode) || !isCurrentFlow(revision)) return false;
    clearPasscodeDraft();
    const removalRevision = flowRevision;
    await setBiometricsEnabled(false);
    if (!isCurrentFlow(removalRevision) || await readPasscode() !== currentPasscode || !isCurrentFlow(removalRevision)) return false;
    // Keep the auto-lock timer intact until the authorized PIN removal succeeds.
    await SecureStore.deleteItemAsync(PASSCODE_KEY);
    if (isLocalDeletionInProgress()) return false;
    clearPasscodeDraft();
    await setAutoLockMode('disabled');
    return true;
  });
}

export type BiometricsStatus = {
  enabled: boolean;
  compatible: boolean;
  enrolled: boolean;
  available: boolean;
  label: string;
};

export async function getBiometricsStatus(): Promise<BiometricsStatus> {
  const [enabled, compatible, enrolled, supported] = await Promise.all([
    getBiometricsEnabled(),
    LocalAuthentication.hasHardwareAsync(),
    LocalAuthentication.isEnrolledAsync(),
    LocalAuthentication.supportedAuthenticationTypesAsync(),
  ]);

  let label = 'Biometrics';

  if (supported.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) {
    label = 'Face ID';
  } else if (supported.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) {
    label = 'Fingerprint';
  }

  return {
    enabled,
    compatible,
    enrolled,
    available: compatible && enrolled,
    label,
  };
}
