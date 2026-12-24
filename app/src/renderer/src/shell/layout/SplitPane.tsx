// Resizable, collapsible panels. Plain React + CSS (layout.css), no dependency.
//
//   <SplitPane storageKey="doc" className="doc-split">
//     <Pane id="waves" title="Waves" defaultSize={230} minSize={160} collapsible>…</Pane>
//     <Pane id="editor" minSize={320}>…</Pane>            ← no defaultSize: this pane fills the rest
//     <Pane id="commander" title="Commander" defaultSize={320} minSize={220} collapsible>…</Pane>
//   </SplitPane>
//
// One pane is the "fill" pane: the first one without a defaultSize (or the last pane if every pane has one).
// It takes the space the others leave and can't be collapsed. Every other pane has a size in px; the dividers
// next to it resize it. Sizes and collapsed state are remembered per storageKey (see storage.ts).
import {
  Children,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { loadLayout, saveLayout, type LayoutState } from "./storage";
import "./layout.css";

/** Pixels, or a percentage of the split's length such as "30%". */
export type PaneSize = number | `${number}%`;

export interface PaneProps {
  /** Stable id, used as the storage key for this pane's size. */
  id: string;
  /** Shown on the collapsed strip and used in the divider's label. */
  title?: string;
  /** Shown on the collapsed strip above the title. */
  icon?: ReactNode;
  defaultSize?: PaneSize;
  minSize?: PaneSize;
  collapsible?: boolean;
  /** Thickness of the collapsed strip, px. */
  collapsedSize?: number;
  defaultCollapsed?: boolean;
  className?: string;
  children?: ReactNode;
}

/** Describes one pane of a SplitPane. Only meaningful as a direct child of SplitPane. */
export function Pane(_props: PaneProps): ReactElement | null {
  return null;
}

export interface SplitPaneProps {
  /** "horizontal": panes side by side (columns). "vertical": stacked (rows). */
  direction?: "horizontal" | "vertical";
  /** Remember sizes and collapsed panes under this key. Omit to not remember. */
  storageKey?: string;
  className?: string;
  style?: CSSProperties;
  /** Space taken by each divider, px (the line is drawn in its middle). */
  gutter?: number;
  children: ReactNode;
}

export const KEY_STEP = 16;
export const KEY_STEP_BIG = 64;
export const COLLAPSED_SIZE = 28;

const resolve = (s: PaneSize | undefined, length: number, fallback: number): number => {
  if (s === undefined) return fallback;
  if (typeof s === "number") return s;
  return length > 0 ? (length * parseFloat(s)) / 100 : fallback;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function SplitPane({ direction = "horizontal", storageKey, className, style, gutter = 1, children }: SplitPaneProps): ReactElement {
  const horizontal = direction === "horizontal";
  const panes = Children.toArray(children)
    .filter((c): c is ReactElement<PaneProps> => isValidElement(c) && c.type === Pane)
    .map((c) => c.props);
  const uid = useId();
  const root = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<LayoutState>(() => loadLayout(storageKey));
  const latest = useRef(layout);
  latest.current = layout;
  const [length, setLength] = useState(0);
  const [dragging, setDragging] = useState<number | null>(null);

  // Watch the split's own length so sizes re-clamp when the window (or a neighbour) shrinks.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = (): void => {
      const r = el.getBoundingClientRect();
      setLength(horizontal ? r.width : r.height);
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [horizontal]);

  const firstAuto = panes.findIndex((p) => p.defaultSize === undefined);
  const fillIndex = firstAuto >= 0 ? firstAuto : panes.length - 1;
  const minOf = (i: number): number => resolve(panes[i]!.minSize, length, 0);
  const isCollapsed = (i: number): boolean => {
    const p = panes[i]!;
    if (!p.collapsible || i === fillIndex) return false;
    return layout.collapsed[p.id] ?? p.defaultCollapsed ?? false;
  };
  const gutters = Math.max(0, panes.length - 1) * gutter;

  // Effective px size of every pane except the fill pane (null). Re-clamped to the current length.
  const sizes: (number | null)[] = panes.map((p, i) => {
    if (i === fillIndex) return null;
    if (isCollapsed(i)) return p.collapsedSize ?? COLLAPSED_SIZE;
    return Math.max(minOf(i), layout.sizes[p.id] ?? resolve(p.defaultSize, length, 200));
  });
  if (length > 0) {
    let over = sizes.reduce<number>((a, s) => a + (s ?? 0), 0) + gutters + minOf(fillIndex) - length;
    for (let i = panes.length - 1; i >= 0 && over > 0; i--) {
      const s = sizes[i];
      if (s === null || s === undefined || isCollapsed(i)) continue;
      const give = Math.min(over, s - minOf(i));
      if (give > 0) {
        sizes[i] = s - give;
        over -= give;
      }
    }
  }

  const resizable = (i: number): boolean => i !== fillIndex && !isCollapsed(i);
  /** Which panes divider `d` (between pane d and d+1) resizes. */
  const targets = (d: number): { a: number | null; b: number | null } => {
    const ra = resizable(d);
    const rb = resizable(d + 1);
    if (ra && rb) return { a: d, b: d + 1 }; // two sized panes: one grows as the other shrinks
    if (ra && d + 1 === fillIndex) return { a: d, b: null };
    if (rb && d === fillIndex) return { a: null, b: d + 1 };
    if (ra) return { a: d, b: null };
    if (rb) return { a: null, b: d + 1 };
    return { a: null, b: null };
  };
  const maxOf = (i: number, base: (number | null)[]): number => {
    if (length <= 0) return Infinity;
    const others = base.reduce<number>((a, s, j) => a + (j === i ? 0 : (s ?? 0)), 0);
    return Math.max(minOf(i), length - gutters - others - minOf(fillIndex));
  };
  /** The size the divider reports: the pane it mainly controls. */
  const controlled = (d: number): number | null => {
    const t = targets(d);
    return t.a ?? t.b;
  };

  const commit = useCallback(
    (next: LayoutState, persist: boolean): void => {
      latest.current = next;
      setLayout(next);
      if (persist) saveLayout(storageKey, next);
    },
    [storageKey],
  );

  /** Moves divider d by `delta` px (positive = right/down), starting from `base` sizes. */
  const move = (d: number, delta: number, base: (number | null)[], persist: boolean): void => {
    const { a, b } = targets(d);
    const next: Record<string, number> = { ...latest.current.sizes };
    if (a !== null && b !== null) {
      const sa = base[a]!;
      const sb = base[b]!;
      const dd = clamp(delta, minOf(a) - sa, sb - minOf(b));
      next[panes[a]!.id] = sa + dd;
      next[panes[b]!.id] = sb - dd;
    } else if (a !== null) {
      next[panes[a]!.id] = clamp(base[a]! + delta, minOf(a), maxOf(a, base));
    } else if (b !== null) {
      next[panes[b]!.id] = clamp(base[b]! - delta, minOf(b), maxOf(b, base));
    } else return;
    commit({ ...latest.current, sizes: next }, persist);
  };

  /** The collapsible pane a divider's button and Enter key act on. */
  const collapseTarget = (d: number): number | null => {
    const ok = (i: number): boolean => !!panes[i]?.collapsible && i !== fillIndex;
    return ok(d) ? d : ok(d + 1) ? d + 1 : null;
  };
  const setCollapsed = (i: number, value: boolean): void => {
    commit({ ...latest.current, collapsed: { ...latest.current.collapsed, [panes[i]!.id]: value } }, true);
  };

  const reset = (d: number): void => {
    const { a, b } = targets(d);
    const next = { ...latest.current.sizes };
    for (const i of [a, b]) if (i !== null) delete next[panes[i]!.id];
    commit({ ...latest.current, sizes: next }, true);
  };

  const drag = useRef<{ d: number; start: number; base: (number | null)[]; pointer: number } | null>(null);
  const onPointerDown = (d: number, e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || controlled(d) === null) return;
    e.preventDefault(); // no text selection, keep focus behaviour predictable
    e.currentTarget.focus();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // jsdom / pointer already gone
    }
    drag.current = { d, start: horizontal ? e.clientX : e.clientY, base: sizes, pointer: e.pointerId };
    setDragging(d);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    const g = drag.current;
    if (!g) return;
    move(g.d, (horizontal ? e.clientX : e.clientY) - g.start, g.base, false);
  };
  const endDrag = (e: PointerEvent<HTMLDivElement>): void => {
    if (!drag.current) return;
    try {
      e.currentTarget.releasePointerCapture(drag.current.pointer);
    } catch {
      // already released
    }
    drag.current = null;
    setDragging(null);
    saveLayout(storageKey, latest.current);
  };

  // While dragging, the whole page gets the resize cursor and no text selection.
  useEffect(() => {
    if (dragging === null) return;
    const cls = horizontal ? "split-dragging-x" : "split-dragging-y";
    document.body.classList.add(cls);
    return () => document.body.classList.remove(cls);
  }, [dragging, horizontal]);

  const onKeyDown = (d: number, e: KeyboardEvent<HTMLDivElement>): void => {
    const back = horizontal ? "ArrowLeft" : "ArrowUp";
    const fwd = horizontal ? "ArrowRight" : "ArrowDown";
    if (e.key === back || e.key === fwd) {
      e.preventDefault();
      const step = e.shiftKey ? KEY_STEP_BIG : KEY_STEP;
      move(d, e.key === fwd ? step : -step, sizes, true);
    } else if (e.key === "Enter") {
      const t = collapseTarget(d);
      if (t === null) return;
      e.preventDefault();
      setCollapsed(t, !isCollapsed(t));
    }
  };

  const paneId = (i: number): string => `${uid}-pane-${i}`;
  const out: ReactElement[] = [];
  panes.forEach((p, i) => {
    const collapsed = isCollapsed(i);
    const s = sizes[i];
    const paneStyle: CSSProperties =
      s === null || s === undefined ? { flex: "1 1 0px", [horizontal ? "minWidth" : "minHeight"]: minOf(i) } : { flex: `0 0 ${s}px` };
    out.push(
      <div
        key={p.id}
        id={paneId(i)}
        className={["split-pane", p.className, collapsed ? "collapsed" : ""].filter(Boolean).join(" ")}
        style={paneStyle}
        data-pane={p.id}
      >
        {collapsed ? (
          <button
            type="button"
            className="split-strip"
            aria-label={`Show ${p.title ?? "panel"}`}
            aria-expanded={false}
            title={`Show ${p.title ?? "panel"}`}
            onClick={() => setCollapsed(i, false)}
          >
            {p.icon ? (
              <span className="split-strip-icon" aria-hidden="true">
                {p.icon}
              </span>
            ) : null}
            <span className="split-strip-title" aria-hidden="true">
              {p.title}
            </span>
          </button>
        ) : null}
        <div className="split-pane-body" hidden={collapsed}>
          {p.children}
        </div>
      </div>,
    );
    if (i === panes.length - 1) return;
    const d = i;
    const c = controlled(d);
    const ct = collapseTarget(d);
    const label = panes[c ?? ct ?? d]!.title;
    const ctCollapsed = ct !== null && isCollapsed(ct);
    // Chevron points the way the divider will move: towards the target to collapse it, away to expand.
    const pointsBack = ct === null ? false : (ct === d) !== ctCollapsed;
    out.push(
      <div key={`gutter-${d}`} className={`split-gutter${dragging === d ? " dragging" : ""}${c === null ? " fixed" : ""}`}>
        <div
          role="separator"
          className="split-sep"
          tabIndex={c !== null || ct !== null ? 0 : -1}
          aria-orientation={horizontal ? "vertical" : "horizontal"}
          aria-label={label ? `Resize ${label}` : "Resize"}
          aria-controls={c !== null ? paneId(c) : undefined}
          aria-valuenow={c !== null ? Math.round(sizes[c] ?? 0) : undefined}
          aria-valuemin={c !== null ? Math.round(minOf(c)) : undefined}
          aria-valuemax={c !== null && length > 0 ? Math.round(maxOf(c, sizes)) : undefined}
          onPointerDown={(e) => onPointerDown(d, e)}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={() => {
            if (drag.current) {
              drag.current = null;
              setDragging(null);
              saveLayout(storageKey, latest.current);
            }
          }}
          onDoubleClick={() => reset(d)}
          onKeyDown={(e) => onKeyDown(d, e)}
        />
        {ct !== null ? (
          <button
            type="button"
            className={`split-toggle${pointsBack ? " back" : ""}`}
            aria-label={`${ctCollapsed ? "Show" : "Hide"} ${panes[ct]!.title ?? "panel"}`}
            aria-expanded={!ctCollapsed}
            aria-controls={paneId(ct)}
            title={`${ctCollapsed ? "Show" : "Hide"} ${panes[ct]!.title ?? "panel"}`}
            onClick={() => setCollapsed(ct, !ctCollapsed)}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ) : null}
      </div>,
    );
  });

  return (
    <div
      ref={root}
      className={["split", horizontal ? "horizontal" : "vertical", className].filter(Boolean).join(" ")}
      style={{ ...style, ["--gutter" as string]: `${gutter}px` }}
    >
      {out}
    </div>
  );
}
