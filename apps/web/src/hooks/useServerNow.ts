import { useEffect, useState } from "react";

/**
 * Returns the estimated server time (ms) re-rendered on a fixed interval.
 * Pass the stable `getServerNow` from useRoomRealtime.
 */
export function useServerNowTicker(getServerNow: () => number, intervalMs = 250): number {
  const [now, setNow] = useState(() => getServerNow());
  useEffect(() => {
    setNow(getServerNow());
    const id = window.setInterval(() => setNow(getServerNow()), intervalMs);
    return () => window.clearInterval(id);
  }, [getServerNow, intervalMs]);
  return now;
}
