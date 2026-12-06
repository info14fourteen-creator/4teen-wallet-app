// Keep terminal outcomes visible one at a time, even when several jobs settle together.
export function createOperationNoticeQueue<T>() {
  const seen = new Set<string>();
  const waiting: { key: string; value: T }[] = [];
  let current: string | undefined;

  return {
    enqueue(key: string, value: T) {
      if (seen.has(key)) return null;
      seen.add(key);
      if (current) {
        waiting.push({ key, value });
        return null;
      }
      current = key;
      return { key, value };
    },
    finish(key: string) {
      if (current !== key) return null;
      const next = waiting.shift() ?? null;
      current = next?.key;
      return next;
    },
    get active() { return current; },
  };
}
