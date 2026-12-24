import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";

export interface ExpandableProps {
  /** Classes for the content box (e.g. "log"). It gets "expanded" added while maximised. */
  className?: string;
  /** Accessible name of the content box. */
  label: string;
  /** What the toggle names, e.g. "log" gives "Show the whole log". */
  noun?: string;
  children: ReactNode;
}

/** Boxes to measure in the next frame, all together: each first read after a change makes the browser lay out the page. */
const due = new Set<() => void>();
function measureSoon(check: () => void): void {
  if (due.size === 0) {
    requestAnimationFrame(() => {
      const checks = [...due];
      due.clear();
      for (const c of checks) c();
    });
  }
  due.add(check);
}

/**
 * A height-capped box (a log, a report) with a maximise toggle that shows it at full height.
 * The toggle only appears when the content is actually cut off (or while expanded).
 */
export function Expandable({ className, label, noun = "text", children }: ExpandableProps): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();

  const isExpanded = useRef(expanded);
  isExpanded.current = expanded;
  const [check] = useState(() => (): void => {
    const el = box.current;
    if (!el || isExpanded.current) return;
    // Not on screen (a closed <details>, a card far down the list): asking for its size would force a layout of
    // everything the browser is skipping. The ResizeObserver below fires once it's shown.
    if (el.checkVisibility?.({ contentVisibilityAuto: true }) === false) return;
    const cut = (el.querySelector("pre") ?? el) as HTMLElement;
    setOverflows(cut.scrollHeight > cut.clientHeight + 1);
  });
  useEffect(() => measureSoon(check));
  // Content can start hidden (a closed <details>) or grow later: re-check when the box changes size.
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [check]);

  return (
    <div className={`expandable${expanded ? " is-expanded" : ""}`}>
      <div ref={box} id={id} className={[className, expanded ? "expanded" : ""].filter(Boolean).join(" ")} aria-label={label} role="region">
        {children}
      </div>
      {overflows || expanded ? (
        <button type="button" className="expand-toggle" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show less" : `Show the whole ${noun}`}
        </button>
      ) : null}
    </div>
  );
}
