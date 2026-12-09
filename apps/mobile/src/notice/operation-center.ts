import storage from '../privacy/async-storage';

export type OperationCenterItem = { key: string; type: 'success' | 'error'; message: string; timestamp: number };
const storageKey = (wallet: string) => `operation-center:v1:${wallet}`;
const writes = new Map<string, Promise<boolean>>();
const listeners = new Set<(wallet: string) => void>();

async function load(wallet: string): Promise<OperationCenterItem[]> {
  const value = JSON.parse((await storage.getItem(storageKey(wallet))) ?? '[]');
  return Array.isArray(value) ? value : [];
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
    const write = (writes.get(wallet) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const previous = await load(wallet).catch(() => []);
      if (!allowed() || previous.some(entry => entry.key === item.key)) return false;
      await storage.setItem(storageKey(wallet), JSON.stringify([item, ...previous].slice(0, 50)));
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
  },
};
