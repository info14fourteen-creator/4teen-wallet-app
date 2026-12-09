import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { TronWeb } from 'tronweb';
import { TRONGRID_BASE_URL, buildTrongridHeaders } from '../config/tron';
import { useI18n } from '../i18n';
import storage from '../privacy/async-storage';
import { isLocalDeletionInProgress } from '../privacy/deletion-barrier';
import { clearWalletRuntimeCaches, FOURTEEN_CONTRACT, getCustomTokenCatalog, USDT_CONTRACT } from '../services/tron/api';
import { getActiveWallet, subscribeActiveWalletChange } from '../services/wallet/storage';
import { useWalletSession } from '../wallet/wallet-session';
import { createIncomingTransferScanner, readSolidTokenAmount, type IncomingTransfer } from './incoming-transfers';
import { useNotice } from './notice-provider';
import { operationCenter } from './operation-center';

const intervalMs = 45_000;
const cursorKey = (wallet: string) => `incoming-transfer-cursor:v1:${wallet}`;
const known = new Map([
  [USDT_CONTRACT, { symbol: 'USDT', decimals: 6 }],
  [FOURTEEN_CONTRACT, { symbol: '4TEEN', decimals: 6 }],
]);
type TransferAccountPage = { success?: boolean; data?: unknown[]; meta?: { fingerprint?: string } };
type SolidTx = { txID?: string; raw_data?: { contract?: { parameter?: { value?: { owner_address?: string } } }[] } };

function normalizeAddress(value: unknown): string {
  if (typeof value !== 'string') return '';
  try {
    const hex = value.replace(/^0x/i, '');
    const address = /^[a-f\d]{40}$/i.test(hex) ? TronWeb.address.fromHex('41' + hex)
      : /^41[a-f\d]{40}$/i.test(hex) ? TronWeb.address.fromHex(hex) : value;
    return TronWeb.isAddress(address) ? address : '';
  } catch { return ''; }
}

async function readChain<T>(path: string, signal: AbortSignal, body?: Record<string, string>): Promise<T> {
  const response = await fetch(TRONGRID_BASE_URL + path, {
    method: body ? 'POST' : 'GET', signal,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...buildTrongridHeaders() },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error(`Incoming transfer lookup returned HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

export function useIncomingTransferNotifications(enabled: boolean, pathname: string) {
  const { t } = useI18n();
  const { showIncomingTransfer } = useNotice();
  const { triggerWalletDataRefresh } = useWalletSession();
  const current = useRef({ pathname, t, showIncomingTransfer });
  current.current = { pathname, t, showIncomingTransfer };

  useEffect(() => {
    if (!enabled) return;
    let mounted = true;
    let request: AbortController | null = null;
    const mayRead = () => mounted && AppState.currentState === 'active' &&
      current.current.pathname !== '/unlock' && !isLocalDeletionInProgress();

    function scanSoon() {
      if (!mayRead() || request) return;
      const controller = new AbortController();
      request = controller;
      const signal = controller.signal;
      const allowed = () => mayRead() && !signal.aborted;
      let timedOut = false;
      const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 20_000);

      const notify = async (wallet: string, item: IncomingTransfer, eligible: () => boolean) => {
        const translate = current.current.t;
        const message = translate('Received {{amount}}', { amount: `${item.amount} ${item.symbol}` });
        const inserted = await operationCenter.record(wallet, {
          key: item.key, type: 'success', message, timestamp: item.timestamp,
        }, eligible);
        if (inserted && eligible() && (await getActiveWallet())?.address === wallet && eligible()) {
          current.current.showIncomingTransfer(item.key + ':' + wallet, message);
        }
        return inserted;
      };
      const scanner = createIncomingTransferScanner({
        now: Date.now, normalizeAddress, notify,
        read: async wallet => {
          const raw = await storage.getItem(cursorKey(wallet));
          return raw === null ? null : JSON.parse(raw);
        },
        write: async (wallet, cursor) => {
          if (allowed()) await storage.setItem(cursorKey(wallet), JSON.stringify(cursor));
        },
        page: async (wallet, stream, window) => {
          const params = new URLSearchParams({
            only_confirmed: 'true', only_to: 'true', order_by: 'block_timestamp,asc',
            min_timestamp: String(window.min), max_timestamp: String(window.max), limit: '100',
          });
          if (window.fingerprint) params.set('fingerprint', window.fingerprint);
          const suffix = stream === 'trc20' ? '/trc20' : '';
          const data = await readChain<TransferAccountPage>(
            `/v1/accounts/${encodeURIComponent(wallet)}/transactions${suffix}?${params}`, signal,
          );
          if (data.success !== true || !Array.isArray(data.data)) throw new Error('Invalid incoming transfer page');
          return { rows: data.data, fingerprint: typeof data.meta?.fingerprint === 'string' ? data.meta.fingerprint : undefined };
        },
        tokenTransfer: async (wallet, txId, token) => {
          const [tx, receipt] = await Promise.all([
            readChain<SolidTx>('/walletsolidity/gettransactionbyid', signal, { value: txId }),
            readChain<unknown>('/walletsolidity/gettransactioninfobyid', signal, { value: txId }),
          ]);
          const contracts = tx.raw_data?.contract;
          const initiator = Array.isArray(contracts) && contracts.length === 1
            ? normalizeAddress(contracts[0]?.parameter?.value?.owner_address) : '';
          if (tx.txID?.toLowerCase() !== txId || !initiator) return null;
          const amount = readSolidTokenAmount(receipt, txId, TronWeb.address.toHex(token), TronWeb.address.toHex(wallet));
          return amount === null ? null : { initiator, amount };
        },
      });
      void (async () => {
        const wallet = await getActiveWallet();
        if (!wallet || !allowed()) return;
        const tokens = new Map<string, { symbol: string; decimals?: number }>(known);
        for (const token of await getCustomTokenCatalog(wallet.id)) {
          const address = normalizeAddress(token.id);
          if (address && !tokens.has(address)) tokens.set(address, { symbol: token.abbr });
        }
        const posted = await scanner.scan(wallet.address, tokens, allowed);
        if (posted && allowed()) {
          clearWalletRuntimeCaches(wallet.address);
          triggerWalletDataRefresh();
        }
      })().catch(() => {
        // Retry the same cursor on the next eligible scan; never infer a
        // deposit from an interrupted history lookup.
      }).finally(() => {
        clearTimeout(timeout);
        const interrupted = signal.aborted;
        controller.abort(); // Also cancel the sibling request after a partial read failure.
        if (request === controller) {
          request = null;
          // If iOS resumed while the aborted request was unwinding, catch up now.
          if (interrupted && !timedOut && mayRead()) scanSoon();
        }
      });
    }

    const timer = setInterval(scanSoon, intervalMs);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') scanSoon();
      else request?.abort();
    });
    const unsubscribeWallet = subscribeActiveWalletChange(() => {
      if (request) request.abort();
      else scanSoon();
    });
    scanSoon();
    return () => {
      mounted = false;
      clearInterval(timer);
      subscription.remove();
      unsubscribeWallet();
      request?.abort();
    };
  }, [enabled, triggerWalletDataRefresh]);
}
