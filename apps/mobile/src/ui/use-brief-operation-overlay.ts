import { useEffect, useState } from 'react';

// The promise and its durable journal live independently of the loading UI.
// Keep the action itself disabled, but leave the rest of the app navigable.
export function useBriefOperationOverlay(active: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!active) {
      setVisible(false);
      return;
    }
    setVisible(true);
    const timer = setTimeout(() => setVisible(false), 3000);
    return () => clearTimeout(timer);
  }, [active]);
  return active && visible;
}
