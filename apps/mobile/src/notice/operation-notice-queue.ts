// Keep terminal outcomes visible one at a time, even when several jobs settle together.
export function createOperationNoticeQueue<T>() {
  const seen = new Set<string>();
  const waiting: { key: string; value: T }[] = [];
  let current: { key: string; value: T } | null = null;
  let paused = false;
  const next = () => {
    if (paused || current) return null;
    current = waiting.shift() ?? null;
    return current;
  };

  return {
    enqueue(key: string, value: T) {
      if (seen.has(key)) return null;
      seen.add(key);
      waiting.push({ key, value });
      return next();
    },
    finish(key: string) {
      if (paused || current?.key !== key) return null;
      current = null;
      return next();
    },
    pause() {
      paused = true;
      if (current) waiting.unshift(current);
      current = null;
    },
    resume() {
      paused = false;
      return next();
    },
    get active() { return current?.key; },
    get paused() { return paused; },
  };
}
