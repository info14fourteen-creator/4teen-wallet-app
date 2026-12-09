type IncomingPushEvent = { sequence: string; key: string; amount: string; symbol: string; timestamp: number };
function isEvent(value: unknown): value is IncomingPushEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as IncomingPushEvent;
  return typeof event.sequence === 'string' && /^[1-9]\d{0,18}$/.test(event.sequence) &&
    typeof event.key === 'string' && /^incoming:[a-f0-9]{64}:(trx|T[1-9A-HJ-NP-Za-km-z]{33})$/.test(event.key) &&
    ['TRX', 'USDT', '4TEEN'].includes(event.symbol) && typeof event.amount === 'string' &&
    /^(0|[1-9]\d{0,77})(\.\d{1,6})?$/.test(event.amount) && /[1-9]/.test(event.amount) &&
    Number.isSafeInteger(event.timestamp) && event.timestamp > 0;
}
export async function mergeIncomingPushFeed(rows: unknown, after: string,
  record: (event: IncomingPushEvent) => Promise<boolean>,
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
