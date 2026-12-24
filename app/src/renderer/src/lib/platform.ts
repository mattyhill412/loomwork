// The platform the app runs on (AppInfo.platform), for wording and features that differ on a Mac.
import { useEffect, useState } from "react";
import { desktopOs } from "@shared/wave16";

/** Asked once per bridge, so views opened later know it on their first render. */
const known = new WeakMap<object, string>();

/** process.platform of the main process. "win32" until it answers, so Windows never flickers. */
export function usePlatform(): string {
  const api = typeof window !== "undefined" ? window.greenlight : undefined;
  const [platform, setPlatform] = useState<string>(() => (api && known.get(api)) ?? "win32");
  useEffect(() => {
    if (!api?.appInfo) return;
    let live = true;
    api.appInfo().then(
      (i) => {
        if (!i?.platform) return;
        known.set(api, i.platform);
        if (live) setPlatform(i.platform);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api]);
  return platform;
}

export const useIsMac = (): boolean => desktopOs(usePlatform()) === "mac";
