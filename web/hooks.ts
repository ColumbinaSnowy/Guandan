import { useCallback, useEffect, useState } from 'preact/hooks';

export function useForceUpdate(): () => void {
  const [, set] = useState(0);
  return useCallback(() => set((x) => x + 1), []);
}

/** 每隔 intervalMs 刷新一次的当前时间（active 为 false 时不刷新） */
export function useNow(intervalMs: number, active = true): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs, active]);
  return now;
}
