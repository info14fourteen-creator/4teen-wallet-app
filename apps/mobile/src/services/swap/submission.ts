import { isApprovedOperationActive, startApprovedOperation } from '../wallet/approved-operation.ts';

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

export function isSwapSubmissionActive(wallet: string) {
  return isApprovedOperationActive(wallet, 'swap');
}

export function startSwapSubmission<T>(
  wallet: string,
  run: (context: { isBackground: () => boolean; sendToBackground: () => boolean }) => T | Promise<T>,
  onBackground: () => void,
) {
  return startApprovedOperation(wallet, 'swap', run, onBackground);
}
