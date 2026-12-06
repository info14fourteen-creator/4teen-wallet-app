// The approved job outlives its review screen, but only one may run per wallet.
// This is an in-process guard; the durable transaction journals still govern retries.
const activeWallets = new Set<string>();
const REVIEW_WAIT_MS = 3000;
export class SwapSubmissionPendingError extends Error {}

type SubmissionContext = { isBackground: () => boolean };

export function isSwapSubmissionActive(wallet: string) {
  return activeWallets.has(wallet);
}

export function startSwapSubmission<T>(
  wallet: string,
  run: (context: SubmissionContext) => T | Promise<T>,
  onBackground: () => void,
) {
  if (isSwapSubmissionActive(wallet)) return null;
  activeWallets.add(wallet);
  let background = false;
  let settled = false;
  const sendToBackground = () => {
    if (settled || background) return false;
    background = true;
    clearTimeout(timer);
    onBackground();
    return true;
  };
  const timer = setTimeout(sendToBackground, REVIEW_WAIT_MS);
  const done = Promise.resolve().then(() => run({ isBackground: () => background })).finally(() => {
    settled = true;
    clearTimeout(timer);
    activeWallets.delete(wallet);
  });
  return { done, sendToBackground };
}
