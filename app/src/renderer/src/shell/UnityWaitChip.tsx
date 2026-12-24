// Says when a Unity run (a merge's check, a test, an export or a build) can't start yet and what it's waiting for, so
// "Testing the merge…" doesn't look stuck.
import { useEffect, useState, type ReactElement } from "react";
import { type UnityWait, unityWaitSentence } from "@shared/wave9";

const EVERY_MS = 5_000;
const HELP = {
  memory: "It starts by itself once enough memory is free. Close other programs, or change the limit in Settings > Workers.",
  slot: "It starts by itself. The number of Unity runs at once is in Settings > Workers.",
};

export function UnityWaitChip(): ReactElement | null {
  const [wait, setWait] = useState<UnityWait | null>(null);
  useEffect(() => {
    let live = true;
    const read = (): void => {
      window.greenlight.workerUse?.().then((u) => live && setWait(u?.unityWait ?? null), () => {});
    };
    read();
    const timer = setInterval(read, EVERY_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  return (
    <span role="status" title={wait ? HELP[wait.reason] : undefined} hidden={!wait}>
      {wait ? (
        <>
          <i className="dot" style={{ background: "var(--gold)" }} />
          {unityWaitSentence(wait)}
        </>
      ) : null}
    </span>
  );
}
