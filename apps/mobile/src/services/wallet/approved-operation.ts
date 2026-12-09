import type { EnergyResalePurpose } from '../energy-resale';

export const APPROVAL_REVIEW_WAIT_MS = 3000;
const activeOperations = new Map<string, { maySign: boolean }>();
export type ApprovedOperationContext = { isBackground: () => boolean; sendToBackground: () => boolean };

export function isApprovedOperationActive(wallet: string, purpose: EnergyResalePurpose) {
  return activeOperations.has(`${wallet}:${purpose}`);
}

export function invalidateApprovedSigningAfterAppBackground() {
  for (const job of activeOperations.values()) job.maySign = false;
}

export function assertApprovedSigningStillActive(wallet: string, purpose: EnergyResalePurpose) {
  if (activeOperations.get(`${wallet}:${purpose}`)?.maySign === false) {
    throw new Error('You left the app. Reopen and confirm the operation again.');
  }
}

// The review deadline only releases the UI. It never cancels or retries the job.
// The original services still own signing, order recovery and transaction journals.
export function startApprovedOperation<T>(wallet: string, purpose: EnergyResalePurpose,
  run: (context: ApprovedOperationContext) => T | Promise<T>, onBackground: () => void) {
  if (isApprovedOperationActive(wallet, purpose)) return null;
  const key = `${wallet}:${purpose}`;
  activeOperations.set(key, { maySign: true });
  let background = false;
  let settled = false;
  const sendToBackground = () => {
    if (settled || background) return false;
    background = true;
    clearTimeout(timer);
    onBackground();
    return true;
  };
  const timer = setTimeout(sendToBackground, APPROVAL_REVIEW_WAIT_MS);
  const done = Promise.resolve().then(() => run({ isBackground: () => background, sendToBackground })).finally(() => {
    settled = true;
    clearTimeout(timer);
    activeOperations.delete(key);
  });
  return { done, sendToBackground };
}
