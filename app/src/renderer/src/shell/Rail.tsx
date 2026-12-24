import { useRef, type KeyboardEvent, type ReactElement } from "react";
import { VIEW_ICONS } from "./icons";
import { useStoredFlag } from "./layout";
import { VIEW_IDS, VIEWS, type ViewId } from "./views";

export interface RailProps {
  view: ViewId;
  onSelect: (view: ViewId) => void;
  /** Small counters on rail buttons (e.g. workers running, git changes). Zero or missing hides the badge. */
  badges?: Partial<Record<ViewId, number>>;
}

/**
 * The left view rail: a vertical tab list with a roving tab stop. Tab lands on the current view;
 * Up/Down (and Home/End) move between views and switch to them.
 */
export function Rail({ view, onSelect, badges = {} }: RailProps): ReactElement {
  const [labels, setLabels] = useStoredFlag("rail-labels", true);
  const refs = useRef<Partial<Record<ViewId, HTMLButtonElement | null>>>({});

  const onKey = (e: KeyboardEvent<HTMLElement>): void => {
    const i = VIEW_IDS.indexOf(view);
    let next: number;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") next = (i + 1) % VIEW_IDS.length;
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = (i - 1 + VIEW_IDS.length) % VIEW_IDS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = VIEW_IDS.length - 1;
    else return;
    e.preventDefault();
    const id = VIEW_IDS[next]!;
    onSelect(id);
    refs.current[id]?.focus();
  };

  return (
    <div className={`rail-wrap${labels ? "" : " compact"}`}>
      <nav className="rail" aria-label="Views" role="tablist" aria-orientation="vertical" onKeyDown={onKey}>
        {VIEW_IDS.map((id) => {
          const meta = VIEWS[id];
          const active = id === view;
          const count = badges[id] ?? 0;
          const cls = [active ? "active" : "", meta.bottom ? "bottom" : ""].filter(Boolean).join(" ");
          return (
            <button
              key={id}
              ref={(el) => {
                refs.current[id] = el;
              }}
              type="button"
              role="tab"
              id={`rail-${id}`}
              aria-selected={active}
              aria-controls="view-panel"
              tabIndex={active ? 0 : -1}
              title={meta.title}
              className={cls || undefined}
              onClick={() => onSelect(id)}
            >
              {VIEW_ICONS[id]}
              <span className="rail-label">{meta.label}</span>
              {count > 0 && (
                <span className="badge" aria-label={`${count} pending`}>
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </nav>
      <button
        type="button"
        className="rail-toggle"
        aria-pressed={!labels}
        title={labels ? "Hide the labels and keep just the icons" : "Show the labels under the icons"}
        onClick={() => setLabels(!labels)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path
            d={labels ? "M10 3.5 5.5 8 10 12.5" : "M6 3.5 10.5 8 6 12.5"}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className="rail-label">Icons only</span>
      </button>
    </div>
  );
}
