// Keep terminal outcomes visible one at a time, even when several jobs settle together.
export function createOperationNoticeQueue<T>() {
  const seen = new Set<string>();
  const blockers = new Set<string | symbol>();
  const waiting: { key: string; value: T }[] = [];
  let current: { key: string; value: T } | null = null;
  const next = () => {
    if (blockers.size || current) return null;
    current = waiting.shift() ?? null;
    return current;
  };

  return {
    enqueue(key: string, value: T, remember = true) {
      if (seen.has(key) || current?.key === key || waiting.some(item => item.key === key)) return null;
      if (remember) seen.add(key);
      waiting.push({ key, value });
      return next();
    },
    finish(key: string) {
      if (blockers.size || current?.key !== key) return null;
      current = null;
      return next();
    },
    pause(reason: string | symbol = 'route-lock') {
      blockers.add(reason);
      if (current) waiting.unshift(current);
      current = null;
    },
    resume(reason: string | symbol = 'route-lock') {
      blockers.delete(reason);
      return next();
    },
    get active() { return current?.key; },
    get paused() { return blockers.size > 0; },
  };
}
