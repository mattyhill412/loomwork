// usage-plus: whether cache reads count toward the numbers. Remembered per machine in localStorage, off by default.
// The main process gets the same choice (UsageSettings.countCacheReads) so its warnings and pause use the same basis.
import { useCallback, useState } from "react";
import type { UsageTotals } from "@shared/wave8";

export const CACHE_READS_KEY = "greenlight.usage.countCacheReads";

export const CACHE_READS_TIP =
  "Off by default. Cache reads are your Claude re-reading context it already has. They're most of the tokens, and plans probably don't weigh them like fresh input and output. Turn this on to count them too.";

/** The stored choice, or null when this machine hasn't chosen yet. */
export function storedCountCacheReads(): boolean | null {
  try {
    const v = window.localStorage.getItem(CACHE_READS_KEY);
    return v === "true" ? true : v === "false" ? false : null;
  } catch {
    return null;
  }
}

export function storeCountCacheReads(v: boolean): void {
  try {
    window.localStorage.setItem(CACHE_READS_KEY, String(v));
  } catch {
    // A blocked storage just means the choice isn't remembered.
  }
}

/** The tokens that count: everything, or everything but cache reads. */
export function counted(t: UsageTotals, countCacheReads: boolean): number {
  return countCacheReads ? t.total : t.total - t.cacheRead;
}

/** The remembered choice (default off) and a setter that remembers it. */
export function useCountCacheReads(): [boolean, (v: boolean) => void] {
  const [v, setV] = useState(() => storedCountCacheReads() ?? false);
  const set = useCallback((next: boolean) => {
    storeCountCacheReads(next);
    setV(next);
  }, []);
  return [v, set];
}
