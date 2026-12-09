export function createWalletSnapshotStore<T>() {
  const values = new Map<string, T>();
  const listeners = new Set<(address: string) => void>();

  function publish(address: string, value: T) {
    if (values.get(address) === value) return;
    values.set(address, value);
    for (const listener of listeners) listener(address);
  }

  return {
    publish,
    read: (address: string) => values.get(address),
    subscribe(listener: (address: string) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    clear() {
      const addresses = [...values.keys()];
      values.clear();
      for (const address of addresses) {
        for (const listener of listeners) listener(address);
      }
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
