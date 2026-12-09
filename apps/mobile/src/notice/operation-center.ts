import storage from '../privacy/async-storage';

export type OperationCenterItem = { key: string; type: 'success' | 'error'; message: string; timestamp: number; unread?: boolean };
const storageKey = (wallet: string) => `operation-center:v1:${wallet}`;
const writes = new Map<string, Promise<boolean>>();
const listeners = new Set<(wallet: string) => void>();

async function load(wallet: string): Promise<OperationCenterItem[]> {
  const value = JSON.parse((await storage.getItem(storageKey(wallet))) ?? '[]');
  return Array.isArray(value) ? value : [];
}

function update(wallet: string, change: (items: OperationCenterItem[]) => OperationCenterItem[] | null) {
  const write = (writes.get(wallet) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const next = change(await load(wallet).catch(() => []));
    if (!next) return false;
    await storage.setItem(storageKey(wallet), JSON.stringify(next));
    for (const listener of listeners) {
      try { listener(wallet); } catch { /* A subscriber is not part of persistence. */ }
    }
    return true;
  });
  writes.set(wallet, write);
  void write.catch(() => {}).finally(() => {
    if (writes.get(wallet) === write) writes.delete(wallet);
  });
  return write;
}

export const operationCenter = {
  async read(wallet: string) {
    await writes.get(wallet)?.catch(() => {});
    return load(wallet);
  },
  subscribe(listener: (wallet: string) => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  record(wallet: string, item: OperationCenterItem, allowed: () => boolean = () => true) {
    return update(wallet, previous => {
      if (!allowed() || previous.some(entry => entry.key === item.key)) return null;
      return [{ ...item, unread: true }, ...previous].slice(0, 50);
    });
  },
  markRead(wallet: string, keys: string[]) {
    const visible = new Set(keys);
    if (!visible.size) return Promise.resolve(false);
    return update(wallet, previous => {
      if (!previous.some(item => item.unread && visible.has(item.key))) return null;
      return previous.map(item => item.unread && visible.has(item.key) ? { ...item, unread: false } : item);
    });
  },
  dismiss(wallet: string, key: string) {
    return update(wallet, previous => previous.some(item => item.key === key)
      ? previous.filter(item => item.key !== key) : null);
  },
};
