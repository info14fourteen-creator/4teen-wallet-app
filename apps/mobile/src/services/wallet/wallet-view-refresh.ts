export function createWalletSnapshotStore<T>() {
  const values = new Map<string, T>();
  let snapshot: ReadonlyMap<string, T> = new Map();
  const listeners = new Set<(address: string) => void>();

  function publish(address: string, value: T) {
    if (values.get(address) === value) return;
    values.set(address, value);
    snapshot = new Map(values);
    for (const listener of listeners) listener(address);
  }

  return {
    publish,
    read: (address: string) => values.get(address),
    index: () => snapshot,
    subscribe(listener: (address: string) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    clear() {
      const addresses = [...values.keys()];
      values.clear();
      snapshot = new Map();
      for (const address of addresses) {
        for (const listener of listeners) listener(address);
      }
    },
  };
}

type HistoryRow = {
  txHash: string; timestamp: number; tokenId?: string; displayType: string; amountRaw: string;
  from?: string; to?: string;
};
type HistoryPage<T extends HistoryRow> = { items: T[]; hasMore: boolean; nextFingerprint?: string };

export function createWalletHistoryStore<T extends HistoryRow>() {
  const state = createWalletSnapshotStore<HistoryPage<T>>();
  const applied = new Map<string, number>();
  const generations = new Map<string, number>();
  const first = new Map<string, { revision: number; work: Promise<HistoryPage<T>> }>();
  const paging = new Map<string, { cursor: string; work: Promise<HistoryPage<T> | undefined> }>();
  const generation = (key: string) => generations.get(key) ?? 0;

  function invalidate(key: string) {
    generations.set(key, generation(key) + 1);
    first.delete(key);
    paging.delete(key);
  }

  async function refresh(key: string, revision: number, fetch: () => Promise<HistoryPage<T>>) {
    const current = first.get(key);
    if (current && current.revision >= revision) return current.work;
    if ((applied.get(key) ?? -1) > revision && state.read(key)) return state.read(key)!;
    invalidate(key);
    const at = generation(key);
    const work = (async () => {
      const page = await fetch();
      if (generation(key) === at) {
        applied.set(key, revision);
        state.publish(key, page);
      }
      return state.read(key) ?? page;
    })();
    first.set(key, { revision, work });
    try { return await work; }
    finally { if (first.get(key)?.work === work) first.delete(key); }
  }

  async function more(key: string, cursor: string, fetch: () => Promise<HistoryPage<T>>) {
    const current = state.read(key);
    if (!current?.hasMore || current.nextFingerprint !== cursor || first.has(key)) return current;
    const running = paging.get(key);
    if (running?.cursor === cursor) return running.work;
    const at = generation(key);
    const work = (async () => {
      const page = await fetch();
      if (generation(key) !== at || state.read(key) !== current) return state.read(key);
      const seen = new Set<string>();
      const items = [...current.items, ...page.items].filter(item => {
        const id = JSON.stringify([item.txHash, item.tokenId, item.displayType, item.amountRaw, item.from, item.to]);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      }).sort((a, b) => b.timestamp - a.timestamp);
      const result = { ...page, items };
      state.publish(key, result);
      return result;
    })();
    paging.set(key, { cursor, work });
    try { return await work; }
    finally { if (paging.get(key)?.work === work) paging.delete(key); }
  }

  return {
    read: state.read,
    subscribe: state.subscribe,
    applied: (key: string) => applied.get(key) ?? -1,
    invalidate,
    refresh,
    more,
    clear() {
      for (const key of new Set([...first.keys(), ...paging.keys()])) invalidate(key);
      applied.clear();
      state.clear();
    },
  };
}

export async function refreshWalletView<Portfolio, History>({
  eligible, loadPortfolio, loadHistory, applyPortfolio, applyHistory,
}: {
  eligible: () => boolean;
  loadPortfolio: () => Promise<Portfolio>;
  loadHistory: () => Promise<History>;
  applyPortfolio: (value: Portfolio) => void;
  applyHistory: (value: History) => void;
}) {
  async function update<T>(load: () => Promise<T>, apply: (value: T) => void) {
    const value = await load();
    if (eligible()) apply(value);
  }
  return Promise.allSettled([update(loadPortfolio, applyPortfolio), update(loadHistory, applyHistory)]);
}
