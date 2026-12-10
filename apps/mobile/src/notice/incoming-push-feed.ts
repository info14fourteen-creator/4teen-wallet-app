type IncomingPushEvent = { sequence: string; key: string; amount: string; symbol: string; timestamp: number };
type OutgoingPurpose = 'send_transfer' | 'direct_buy' | 'swap' | 'ambassador_registration' | 'ambassador_withdraw' | 'liquidity_execute';
type OutgoingPushEvent = { sequence: string; key: string; purpose: OutgoingPurpose; type: 'success' | 'error'; timestamp: number };
function isEvent(value: unknown): value is IncomingPushEvent | OutgoingPushEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as IncomingPushEvent & OutgoingPushEvent;
  if (typeof event.sequence !== 'string' || !/^[1-9]\d{0,18}$/.test(event.sequence) ||
      typeof event.key !== 'string' || !Number.isSafeInteger(event.timestamp) || event.timestamp <= 0) return false;
  if (/^[a-f0-9]{64}$/.test(event.key)) {
    return (event.type === 'success' || event.type === 'error') &&
      ['send_transfer', 'direct_buy', 'swap', 'ambassador_registration', 'ambassador_withdraw', 'liquidity_execute'].includes(event.purpose);
  }
  return /^incoming:[a-f0-9]{64}:(trx|T[1-9A-HJ-NP-Za-km-z]{33})$/.test(event.key) &&
    ['TRX', 'USDT', '4TEEN'].includes(event.symbol) && typeof event.amount === 'string' &&
    /^(0|[1-9]\d{0,77})(\.\d{1,6})?$/.test(event.amount) && /[1-9]/.test(event.amount);
}
export async function mergeIncomingPushFeed(rows: unknown, after: string,
  record: (event: IncomingPushEvent | OutgoingPushEvent) => Promise<boolean>,
  checkpoint: (sequence: string) => Promise<unknown>,
  allowed: () => boolean) {
  if (!Array.isArray(rows) || rows.length > 50) throw new Error('Invalid incoming push feed');
  let inserted = false;
  for (const event of rows) {
    if (!allowed()) break;
    if (!isEvent(event) || BigInt(event.sequence) <= BigInt(after)) throw new Error('Invalid incoming push event');
    if (await record(event)) inserted = true;
    if (!allowed()) break;
    await checkpoint(event.sequence);
    after = event.sequence;
  }
  return inserted;
}

export async function syncPushFeedAndRegistration({ allowed, feed, renew }: {
  allowed: () => boolean; feed: () => Promise<boolean>; renew: () => Promise<unknown>;
}) {
  if (!allowed()) return false;
  const result = feed();
  void renew().catch(() => {});
  return result;
}

// A wake may replace a waiting job, but it can never run two jobs for one
// address. Independent lanes keep a slow renewal out of the feed's slots.
export function createPushWalletLane<T extends { address: string }>(
  limit: number, run: (wallet: T, allowed: () => boolean) => Promise<unknown>,
) {
  const queued = new Map<string, { wallet: T; allowed: () => boolean }>();
  const active = new Set<string>();
  function drain() {
    for (const [address, job] of queued) {
      if (active.size >= limit) break;
      if (active.has(address)) continue;
      queued.delete(address);
      if (!job.allowed()) continue;
      active.add(address);
      void Promise.resolve().then(() => job.allowed() ? run(job.wallet, job.allowed) : undefined)
        .catch(() => {}).finally(() => { active.delete(address); drain(); });
    }
  }
  return {
    schedule(wallets: readonly T[], allowed: () => boolean) {
      for (const wallet of wallets) queued.set(wallet.address, { wallet, allowed });
      drain();
    },
    clear() { queued.clear(); },
  };
}
