import { useCallback, useState } from "react";
import { LAYOUT_PREFIX, readStored, writeStored } from "./storage";

/** A boolean UI preference remembered in localStorage under `greenlight.layout.<key>`. */
export function useStoredFlag(key: string, fallback: boolean): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(() => readStored(LAYOUT_PREFIX + key, (v) => (typeof v === "boolean" ? v : null), fallback));
  const set = useCallback(
    (v: boolean) => {
      setValue(v);
      writeStored(LAYOUT_PREFIX + key, v);
    },
    [key],
  );
  return [value, set];
}
