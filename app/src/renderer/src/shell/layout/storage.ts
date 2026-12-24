// Per-machine UI layout state (panel sizes, collapsed panels, rail labels) kept in localStorage.
// Every read and write is guarded: storage can be missing, full, blocked or hold junk.

export const LAYOUT_PREFIX = "greenlight.layout.";

export interface LayoutState {
  /** Pane id -> size in px, only for panes the user has resized. */
  sizes: Record<string, number>;
  /** Pane id -> collapsed, only for panes the user has toggled. */
  collapsed: Record<string, boolean>;
}

export const emptyLayout = (): LayoutState => ({ sizes: {}, collapsed: {} });

/** Reads a stored value; anything unreadable or rejected by `parse` gives `fallback`. */
export function readStored<T>(key: string, parse: (raw: unknown) => T | null, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return parse(JSON.parse(raw)) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeStored(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the layout just won't be remembered.
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Keeps only well-formed entries; returns null when the value isn't a layout at all. */
export function parseLayout(raw: unknown): LayoutState | null {
  if (!isObj(raw)) return null;
  const out = emptyLayout();
  if (isObj(raw.sizes)) {
    for (const [k, v] of Object.entries(raw.sizes)) if (typeof v === "number" && Number.isFinite(v) && v > 0) out.sizes[k] = v;
  }
  if (isObj(raw.collapsed)) {
    for (const [k, v] of Object.entries(raw.collapsed)) if (typeof v === "boolean") out.collapsed[k] = v;
  }
  return out;
}

export const loadLayout = (storageKey: string | undefined): LayoutState =>
  storageKey ? readStored(LAYOUT_PREFIX + storageKey, parseLayout, emptyLayout()) : emptyLayout();

export function saveLayout(storageKey: string | undefined, state: LayoutState): void {
  if (storageKey) writeStored(LAYOUT_PREFIX + storageKey, state);
}
