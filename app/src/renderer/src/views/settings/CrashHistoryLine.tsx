// crash-history: one line under Workers in Settings ("1 unexpected restart this week."). Nothing when there were none.
import { useEffect, useState, type ReactElement } from "react";
import { crashSettingsLine } from "@shared/wave13";
import { useIsMac } from "../../lib/platform";

export function CrashHistoryLine(): ReactElement | null {
  const mac = useIsMac(); // read from the Windows System log
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    const api = typeof window !== "undefined" ? window.greenlight : undefined;
    if (!api?.crashHistory) return;
    let live = true;
    api.crashHistory().then((s) => live && s && setLine(crashSettingsLine(s)), () => {});
    return () => {
      live = false;
    };
  }, []);
  if (!line || mac) return null;
  return (
    <p className="muted small" data-testid="crash-history-line" style={{ margin: "-6px 16px 0" }}>
      {line} Lowering the limits above can help if your PC is unstable under heavy load.
    </p>
  );
}
