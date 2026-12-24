// The model's parts as a searchable tree. Arrow keys move the pick, like a click in the 3D view does.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { partLabel, type ModelInfo, type PartInfo } from "./editModel";

/** Bigger models start folded, and a search shows this many at most. */
const OPEN_ALL = 40;
const MAX_FOUND = 200;

export interface PartTreeProps {
  info: ModelInfo;
  selected: string;
  /** Parts with edits: marked in the list. */
  changed: ReadonlySet<string>;
  onSelect: (index: string) => void;
}

export function PartTree({ info, selected, changed, onSelect }: PartTreeProps): ReactElement {
  const parts = useMemo(() => info.parts.filter((p) => p.visible), [info]);
  const groups = useMemo(() => new Set(parts.map((p) => p.parent)), [parts]);
  const byIndex = useMemo(() => new Map(parts.map((p) => [p.index, p])), [parts]);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(parts.filter((p) => parts.length <= OPEN_ALL || p.depth === 0).map((p) => p.index)));
  const [query, setQuery] = useState("");
  const treeRef = useRef<HTMLDivElement>(null);

  // The picked part is always in view, whichever way it was picked.
  useEffect(() => {
    const up: string[] = [];
    for (let p = byIndex.get(selected)?.parent ?? null; p !== null; p = byIndex.get(p)?.parent ?? null) up.push(p);
    setOpen((o) => (up.every((i) => o.has(i)) ? o : new Set([...o, ...up])));
  }, [selected, byIndex]);
  useEffect(() => {
    treeRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [selected, open]);

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length ? parts.filter((p) => words.every((w) => `${p.path || p.name}`.toLowerCase().includes(w))) : null;
  const rows = useMemo(() => {
    if (found) return found.slice(0, MAX_FOUND);
    const shown = new Set<string>();
    return parts.filter((p) => {
      const yes = p.parent === null || (shown.has(p.parent) && open.has(p.parent));
      if (yes) shown.add(p.index);
      return yes;
    });
  }, [found, parts, open]);

  const fold = (p: PartInfo, on: boolean): void =>
    setOpen((o) => {
      const next = new Set(o);
      if (on) next.add(p.index);
      else next.delete(p.index);
      return next;
    });
  const go = (p: PartInfo | undefined): void => {
    if (!p) return;
    onSelect(p.index);
    requestAnimationFrame(() => treeRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
  };
  const onKey = (e: KeyboardEvent, p: PartInfo): void => {
    const i = rows.indexOf(p);
    const folder = !found && groups.has(p.index);
    if (e.key === "ArrowDown") go(rows[i + 1]);
    else if (e.key === "ArrowUp") go(rows[i - 1]);
    else if (e.key === "Home") go(rows[0]);
    else if (e.key === "End") go(rows[rows.length - 1]);
    else if (e.key === "ArrowRight" && folder && !open.has(p.index)) fold(p, true);
    else if (e.key === "ArrowRight" && folder) go(rows[i + 1]);
    else if (e.key === "ArrowLeft" && folder && open.has(p.index)) fold(p, false);
    else if (e.key === "ArrowLeft" && p.parent !== null) go(byIndex.get(p.parent));
    else if (e.key === "Enter" || e.key === " ") onSelect(p.index);
    else return;
    e.preventDefault();
  };
  // One row takes Tab: the picked one, or the first when it isn't listed.
  const stop = rows.some((p) => p.index === selected) ? selected : rows[0]?.index;

  return (
    <div className="part-list">
      <input type="search" placeholder="Search parts" aria-label="Search parts" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="part-tree" role="tree" aria-label="Parts" ref={treeRef}>
        {rows.map((p) => {
          const folder = !found && groups.has(p.index);
          return (
            <div
              key={p.index}
              role="treeitem"
              aria-level={found ? 1 : p.depth + 1}
              aria-selected={p.index === selected}
              aria-expanded={folder ? open.has(p.index) : undefined}
              aria-label={`${partLabel(p)}${changed.has(p.index) ? ", changed" : ""}`}
              tabIndex={p.index === stop ? 0 : -1}
              className="part-row"
              style={{ paddingLeft: 6 + (found ? 0 : Math.min(p.depth, 10) * 14) }}
              onClick={() => onSelect(p.index)}
              onKeyDown={(e) => onKey(e, p)}
            >
              <span
                className={`part-fold${folder ? (open.has(p.index) ? " open" : " shut") : ""}`}
                aria-hidden="true"
                onClick={(e) => {
                  if (!folder) return;
                  e.stopPropagation();
                  fold(p, !open.has(p.index));
                }}
              />
              <span className="part-name">
                {partLabel(p)}
                {found && p.path.includes("/") ? <small>{p.path}</small> : null}
              </span>
              {changed.has(p.index) ? <span className="part-dot" title="Changed" /> : null}
            </div>
          );
        })}
      </div>
      {found && !found.length ? <p className="muted small">No part matches.</p> : null}
      {found && found.length > MAX_FOUND ? <p className="muted small">Showing the first {MAX_FOUND} of {found.length}. Type more to narrow it down.</p> : null}
    </div>
  );
}
