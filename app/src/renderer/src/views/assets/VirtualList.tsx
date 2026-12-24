// A list that only puts the rows on screen (and a few either side) in the page, so thousands of assets scroll smoothly.
// Every row has the same height.
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";

/** Used until the list has been measured, and where nothing can be (tests). */
const FALLBACK_HEIGHT = 800;
const OVERSCAN = 6;

/** The rows to draw: [first, end). */
export function visibleRange(count: number, rowHeight: number, scrollTop: number, height: number, overscan = OVERSCAN): { first: number; end: number } {
  const top = Math.max(0, Math.min(scrollTop, count * rowHeight - height));
  return {
    first: Math.max(0, Math.floor(top / rowHeight) - overscan),
    end: Math.min(count, Math.ceil((top + height) / rowHeight) + overscan),
  };
}

export interface VirtualListProps<T> {
  items: T[];
  rowHeight: number;
  keyOf: (item: T) => string;
  render: (item: T) => ReactNode;
  label: string;
  /** Scrolls back to the top when this changes (new filters). */
  resetKey: string;
}

export function VirtualList<T>({ items, rowHeight, keyOf, render, label, resetKey }: VirtualListProps<T>): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(FALLBACK_HEIGHT);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = (): void => setHeight(el.clientHeight || FALLBACK_HEIGHT);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
    setScrollTop(0);
  }, [resetKey]);

  const { first, end } = visibleRange(items.length, rowHeight, scrollTop, height);
  return (
    <div ref={ref} className="virtual-list" onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
      <div role="list" aria-label={label} style={{ height: items.length * rowHeight, position: "relative" }}>
        {items.slice(first, end).map((item, i) => (
          <div
            key={keyOf(item)}
            role="listitem"
            aria-setsize={items.length}
            aria-posinset={first + i + 1}
            className="virtual-row"
            style={{ top: (first + i) * rowHeight, height: rowHeight }}
          >
            {render(item)}
          </div>
        ))}
      </div>
    </div>
  );
}
