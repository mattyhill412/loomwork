import { createContext, useCallback, useContext, useState } from "react";
import { isViewId, type ViewId } from "./views";

export interface ViewState {
  view: ViewId;
  setView: (view: ViewId) => void;
}

/** Holds the current view. The shell owns one; anything inside it can read it with `useView()`. */
export function useViewState(initial: ViewId = "doc"): ViewState {
  const [view, setViewRaw] = useState<ViewId>(initial);
  const setView = useCallback((next: ViewId) => {
    if (isViewId(next)) setViewRaw(next);
  }, []);
  return { view, setView };
}

export const ViewContext = createContext<ViewState | null>(null);

export function useView(): ViewState {
  const ctx = useContext(ViewContext);
  if (!ctx) throw new Error("useView() must be used inside <Shell>");
  return ctx;
}
