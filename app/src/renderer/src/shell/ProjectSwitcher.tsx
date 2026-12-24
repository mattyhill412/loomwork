import { useContext, useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import type { Project } from "@shared/ipc";
import { engineLabel, formatDate, plainError } from "../lib/format";
import { ProjectsContext } from "../state/projects";
import { DialogBoundary } from "./ErrorBoundary";
import { ChevronDown } from "./icons";
import { NewProjectDialog } from "../views/newProject";

export interface ProjectSwitcherProps {
  projects: Project[];
  current: Project | null;
  onSwitch: (project: Project) => void;
  onOpenFolder: () => void;
  /** True while the folder picker is open or the project is being added. */
  opening?: boolean;
}

/** Title-bar project button plus its dropdown. Escape or a click outside closes it; arrow keys move between items. */
export function ProjectSwitcher({ projects, current, onSwitch, onOpenFolder, opening = false }: ProjectSwitcherProps): ReactElement {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const rename = useContext(ProjectsContext)?.rename;
  const [renaming, setRenaming] = useState<{ name: string; saving: boolean; error: string | null } | null>(null);

  const [creating, setCreating] = useState(false); // new-project: the New project dialog
  const renamingOpen = renaming !== null;

  const close = (refocus: boolean): void => {
    setOpen(false);
    setRenaming(null);
    if (refocus) button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    if (!renamingOpen) menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const onDown = (e: MouseEvent): void => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) close(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, renamingOpen]);

  const saveRename = async (): Promise<void> => {
    if (!current || !rename || !renaming) return;
    const name = renaming.name.trim();
    if (!name) return setRenaming({ ...renaming, error: "Give the project a name." });
    if (name === current.name) return close(true);
    setRenaming({ ...renaming, saving: true, error: null });
    try {
      await rename(current.id, name);
      close(true);
    } catch (e) {
      setRenaming({ name: renaming.name, saving: false, error: plainError(e) });
    }
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      close(true);
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const items = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    if (!items.length) return;
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else if (e.key === "ArrowDown") next = (i + 1) % items.length;
    else next = (i - 1 + items.length) % items.length;
    items[next]!.focus();
  };

  return (
    <div className="proj-wrap" ref={wrap}>
      <button
        ref={button}
        type="button"
        className="crumb proj-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? "proj-menu" : undefined}
        title={current ? `${current.path}\nSwitch project` : "Open a project"}
        onClick={() => setOpen((o) => !o)}
      >
        <b>{current ? current.name : "No project"}</b>
        {current ? <span className="eng">{engineLabel(current)}</span> : null}
        <ChevronDown />
      </button>
      {open && (
        <div className="proj-menu" id="proj-menu" role="menu" aria-label="Projects" ref={menu} onKeyDown={onMenuKey}>
          <span className="label">Projects</span>
          {projects.length === 0 ? <p className="muted proj-none">No projects yet.</p> : null}
          {projects.map((p) => {
            const isCurrent = p.id === current?.id;
            return (
              <button
                key={p.id}
                type="button"
                role="menuitem"
                className={isCurrent ? "proj-item current" : "proj-item"}
                aria-current={isCurrent ? "true" : undefined}
                title={p.path}
                onClick={() => {
                  close(true);
                  if (!isCurrent) onSwitch(p);
                }}
              >
                <span className="proj-ico" aria-hidden="true">
                  {p.name[0]?.toUpperCase() ?? "?"}
                </span>
                <span style={{ minWidth: 0 }}>
                  <b>{p.name}</b>
                  <small>
                    {engineLabel(p)} · {isCurrent ? "Open now" : `Opened ${formatDate(p.lastOpenedAt)}`}
                  </small>
                </span>
                {isCurrent ? <span className="chip ok">Open</span> : <span />}
              </button>
            );
          })}
          <div className="menu-sep" role="separator" />
          {current && rename && renaming ? (
            <form
              className="proj-rename"
              onSubmit={(e) => {
                e.preventDefault();
                void saveRename();
              }}
            >
              <input
                autoFocus
                aria-label="Project name"
                value={renaming.name}
                maxLength={80}
                disabled={renaming.saving}
                onChange={(e) => setRenaming({ ...renaming, name: e.target.value, error: null })}
                onKeyDown={(e) => {
                  e.stopPropagation(); // keep arrow keys and Escape for the text box
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setRenaming(null);
                  }
                }}
              />
              <button type="submit" className="btn small primary" disabled={renaming.saving}>
                Save
              </button>
              <button type="button" className="btn small" disabled={renaming.saving} onClick={() => setRenaming(null)}>
                Cancel
              </button>
              {renaming.error ? (
                <p className="error proj-rename-error" role="alert">
                  {renaming.error}
                </p>
              ) : null}
            </form>
          ) : current && rename ? (
            <button type="button" role="menuitem" className="menu-action" onClick={() => setRenaming({ name: current.name, saving: false, error: null })}>
              Rename this project…
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className="menu-action"
            onClick={() => {
              close(true); // the dialog hands focus back to the project button
              setCreating(true);
            }}
          >
            + New project…
          </button>
          <button
            type="button"
            role="menuitem"
            className="menu-action"
            disabled={opening}
            onClick={() => {
              close(true);
              onOpenFolder();
            }}
          >
            Open an existing project folder…
          </button>
        </div>
      )}
      {creating ? (
        <DialogBoundary name="New project" onClose={() => setCreating(false)}>
          <NewProjectDialog
            onClose={() => setCreating(false)}
            onOpenProject={(p) => {
              setCreating(false);
              onSwitch(p);
            }}
          />
        </DialogBoundary>
      ) : null}
    </div>
  );
}
