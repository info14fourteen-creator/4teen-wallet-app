import type { EnergyResalePurpose } from '../energy-resale';
import { isLocalDeletionInProgress } from '../../privacy/deletion-barrier.ts';

export const APPROVAL_REVIEW_WAIT_MS = 3000;
const activeOperations = new Set<string>();
let foregroundReady = true;
let walletLocked = false;
let signingRevision = 0;
let resumeWaiters = new Set<() => void>();
export type ApprovedOperationContext = { isBackground: () => boolean; sendToBackground: () => boolean };
export type ApprovedOperationOptions = { manualBackground?: boolean };

export function isApprovedOperationActive(wallet: string, purpose: EnergyResalePurpose) {
  return activeOperations.has(`${wallet}:${purpose}`);
}

export function pauseApprovedSigning() {
  if (foregroundReady) signingRevision++;
  foregroundReady = false;
}

function wakeSigning() {
  if (!foregroundReady || walletLocked) return;
  const waiters = resumeWaiters;
  resumeWaiters = new Set();
  for (const wake of waiters) wake();
}

export function resumeApprovedSigning() {
  foregroundReady = true;
  wakeSigning();
}

export function setApprovedSigningWalletLocked(locked: boolean) {
  if (locked && !walletLocked) signingRevision++;
  walletLocked = locked;
  wakeSigning();
}

// Execute the synchronous start of signing in the same turn as the final gate
// check. Resolving a permission promise alone would allow a new pause to race it.
export async function withApprovedSigning<T>(action: (revision: number) => T): Promise<Awaited<T>> {
  while (!foregroundReady || walletLocked) await new Promise<void>(resolve => resumeWaiters.add(resolve));
  if (isLocalDeletionInProgress()) throw new Error('Previous operation requires reconciliation.');
  return await action(signingRevision);
}

// The review deadline only releases the UI. It never cancels or retries the job.
// The original services still own signing, order recovery and transaction journals.
export function startApprovedOperation<T>(wallet: string, purpose: EnergyResalePurpose,
  run: (context: ApprovedOperationContext) => T | Promise<T>, onBackground: () => void,
  options?: ApprovedOperationOptions) {
  if (isApprovedOperationActive(wallet, purpose)) return null;
  const key = `${wallet}:${purpose}`;
  activeOperations.add(key);
  let background = false;
  let settled = false;
  const sendToBackground = () => {
    if (settled || background) return false;
    background = true;
    clearTimeout(timer);
    // Do not navigate in the background or replace the auto-lock screen.
    if (foregroundReady && !walletLocked) onBackground();
    else void withApprovedSigning(() => { if (!settled) onBackground(); }).catch(() => {});
    return true;
  };
  const timer = options?.manualBackground ? undefined : setTimeout(sendToBackground, APPROVAL_REVIEW_WAIT_MS);
  const done = Promise.resolve().then(() => run({ isBackground: () => background, sendToBackground })).finally(() => {
    settled = true;
    clearTimeout(timer);
    activeOperations.delete(key);
  });
  return { done, sendToBackground };
}
