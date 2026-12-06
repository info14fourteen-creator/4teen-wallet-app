// The approved job outlives its review screen, but only one may run per wallet.
// This is an in-process guard; the durable transaction journals still govern retries.
const activeWallets = new Set<string>();
const REVIEW_WAIT_MS = 3000;
export class SwapSubmissionPendingError extends Error {}

export function getSwapSubmissionErrorKey(message: string) {
  const text = message.toLowerCase();
  if (/\b(?:user denied|user rejected|cancelled|canceled)\b/.test(text))
    return 'Transaction was cancelled in the wallet.';
  if (text.includes('out of energy') || text.includes('not enough energy'))
    return 'Not enough TRX energy for this transaction. Top up TRX and try again.';
  if (text.includes('bandwidth'))
    return 'Not enough bandwidth for this transaction. Try again after wallet resources recover.';
  if (/\b(?:token approval|approve transaction) (?:failed|reverted)\b/.test(text))
    return 'Token approval failed. Please try again.';
  if (text.includes('owner_address') || text.includes('tronweb is not available'))
    return 'Wallet connection is not ready. Please reconnect and try again.';
  if (text.includes('insufficient output amount') || text.includes('amountoutmin'))
    return 'Price moved before confirmation. Try again or increase slippage slightly.';
  return null;
}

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
