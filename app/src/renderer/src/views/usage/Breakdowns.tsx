import { useState, type ReactElement } from "react";
import type { UsageBucket, UsageTotals } from "@shared/wave8";
import { formatMoney, formatTokens } from "./format";
import { PRODUCT_NAME } from "@shared/wave14";

export type SortKey = "name" | "tokens" | "cost";

/** Which tokens a row shows (usage-plus: with or without cache reads). Defaults to all of them. */
export type CountFn = (t: UsageTotals) => number;
export const ALL: CountFn = (t) => t.total;

function sortBuckets(list: UsageBucket[], key: SortKey, desc: boolean, count: CountFn = ALL): UsageBucket[] {
  const out = [...list].sort((a, b) => {
    if (key === "name") return (a.label || a.key).localeCompare(b.label || b.key);
    if (key === "cost") return a.totals.costUsd - b.totals.costUsd;
    return count(a.totals) - count(b.totals);
  });
  return desc ? out.reverse() : out;
}

/** Greenlight's use as an expandable project -> wave -> worker/run tree, sortable by name, tokens or cost. */
export function ProjectTree({ rows, count = ALL }: { rows: UsageBucket[]; count?: CountFn }): ReactElement {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "tokens", desc: true });
  const [open, setOpen] = useState<Set<string>>(() => new Set());

  if (!rows.length) return <p className="muted small">No {PRODUCT_NAME} runs in this range yet.</p>;

  const toggle = (id: string): void =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const head = (key: SortKey, text: string, num = false): ReactElement => {
    const active = sort.key === key;
    return (
      <th scope="col" className={num ? "num" : undefined} aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}>
        <button type="button" className="usage-sort" onClick={() => setSort({ key, desc: active ? !sort.desc : key !== "name" })}>
          {text}
          {active ? (sort.desc ? " ↓" : " ↑") : ""}
        </button>
      </th>
    );
  };

  const renderRows = (list: UsageBucket[], depth: number, parent: string): ReactElement[] =>
    sortBuckets(list, sort.key, sort.desc, count).flatMap((b) => {
      const id = `${parent}/${b.key}`;
      const kids = b.children ?? [];
      const isOpen = open.has(id);
      const row = (
        <tr key={id} className={`depth-${depth}`}>
          <td>
            <span className="usage-tree-name" style={{ paddingLeft: depth * 18 }}>
              {kids.length ? (
                <button type="button" className="usage-twisty" aria-expanded={isOpen} aria-label={`${isOpen ? "Collapse" : "Expand"} ${b.label || b.key}`} onClick={() => toggle(id)}>
                  {isOpen ? "▾" : "▸"}
                </button>
              ) : (
                <span className="usage-twisty-gap" />
              )}
              {b.label || b.key}
            </span>
          </td>
          <td className="num">{formatTokens(count(b.totals))}</td>
          <td className="num">{formatMoney(b.totals.costUsd)}</td>
        </tr>
      );
      return isOpen ? [row, ...renderRows(kids, depth + 1, id)] : [row];
    });

  return (
    <table className="usage-table" data-testid="usage-projects">
      <thead>
        <tr>
          {head("name", "Project")}
          {head("tokens", "Tokens", true)}
          {head("cost", "Cost", true)}
        </tr>
      </thead>
      <tbody>{renderRows(rows, 0, "")}</tbody>
    </table>
  );
}

/** A flat breakdown (by kind, by model) with a share bar. */
export function BreakdownList({ rows, label, testId, count = ALL }: { rows: UsageBucket[]; label: (b: UsageBucket) => string; testId?: string; count?: CountFn }): ReactElement {
  if (!rows.length) return <p className="muted small">Nothing in this range yet.</p>;
  const sorted = sortBuckets(rows, "tokens", true, count);
  const max = Math.max(1, count(sorted[0]!.totals));
  return (
    <ul className="usage-list" data-testid={testId}>
      {sorted.map((b) => (
        <li key={b.key}>
          <span className="usage-list-name">{label(b)}</span>
          <span className="usage-list-bar" aria-hidden="true">
            <i style={{ width: `${(count(b.totals) / max) * 100}%` }} />
          </span>
          <span className="num">{formatTokens(count(b.totals))}</span>
          <span className="num muted">{formatMoney(b.totals.costUsd)}</span>
        </li>
      ))}
    </ul>
  );
}
