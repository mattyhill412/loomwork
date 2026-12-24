// Opening a file in the Code view from anywhere in the renderer.
//
//   import { openCodeFile } from "../code/openCode";
//   const { setView } = useView();
//   openCodeFile("Assets/_Project/Scripts/Enemies/Frog.cs", setView);
//
// It remembers the path (for when the Code view isn't mounted yet), fires OPEN_CODE_EVENT (for when it is),
// and switches to the Code view.
import { useEffect } from "react";
import type { ViewId } from "../../shell/views";

export const OPEN_CODE_EVENT = "greenlight:open-code";

export interface OpenCodeDetail {
  path: string;
}

let pending: string | null = null;

export function openCodeFile(path: string, setView: (v: ViewId) => void): void {
  pending = path;
  window.dispatchEvent(new CustomEvent<OpenCodeDetail>(OPEN_CODE_EVENT, { detail: { path } }));
  setView("code");
}

/** The path asked for before the Code view mounted, once. */
export function takePendingCode(): string | null {
  const p = pending;
  pending = null;
  return p;
}

/** The Code view's side: opens the pending file on mount and any file asked for while it's showing. */
export function useOpenCode(open: (path: string) => void): void {
  useEffect(() => {
    const first = takePendingCode();
    if (first) open(first);
    const onOpen = (e: Event): void => {
      const d = (e as CustomEvent<Partial<OpenCodeDetail> | undefined>).detail;
      if (d && typeof d.path === "string" && d.path) {
        pending = null;
        open(d.path);
      }
    };
    window.addEventListener(OPEN_CODE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CODE_EVENT, onOpen);
  }, [open]);
}
