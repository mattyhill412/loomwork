import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactElement, type ReactNode } from "react";
import type { Project } from "@shared/ipc";
import { plainError } from "../lib/format";

export interface ProjectsState {
  status: "loading" | "ready" | "error";
  /** Most recently opened first. */
  projects: Project[];
  current: Project | null;
  /** Why the project list couldn't load. */
  error: string | null;
  /** True while the folder picker / add is in progress. */
  opening: boolean;
  /** Why the last "open a folder" failed. */
  openError: string | null;
  select(project: Project): Promise<void>;
  /** Folder picker → projectsAdd → projectsTouch. Does nothing if the picker is cancelled. */
  openFolder(): Promise<void>;
  /** Renames a project and updates the list. Rejects (with the store's message) if the rename fails. */
  rename(id: string, name: string): Promise<void>;
}

/** Most recently opened first; never-opened projects after, newest added first. */
export function sortProjects(list: Project[]): Project[] {
  const key = (p: Project): string => p.lastOpenedAt ?? "";
  return [...list].sort((a, b) => key(b).localeCompare(key(a)) || b.addedAt.localeCompare(a.addedAt));
}

const samePath = (a: string, b: string): boolean => a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

export const ProjectsContext = createContext<ProjectsState | null>(null);

export function ProjectsProvider({ children }: { children: ReactNode }): ReactElement {
  const [status, setStatus] = useState<ProjectsState["status"]>("loading");
  const [projects, setProjects] = useState<Project[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    window.greenlight.projectsList().then(
      (list) => {
        if (!live) return;
        const sorted = sortProjects(list);
        setProjects(sorted);
        setCurrentId(sorted[0]?.id ?? null);
        setStatus("ready");
      },
      (e) => {
        if (!live) return;
        setError(plainError(e));
        setStatus("error");
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const touch = useCallback(async (p: Project): Promise<void> => {
    let updated = p;
    try {
      updated = await window.greenlight.projectsTouch(p.id);
    } catch {
      // Not fatal: the project still opens, it just isn't marked as recently opened.
    }
    setProjects((list) => sortProjects([updated, ...list.filter((x) => x.id !== updated.id)]));
    setCurrentId(updated.id);
  }, []);

  const select = useCallback((p: Project) => touch(p), [touch]);

  const openFolder = useCallback(async (): Promise<void> => {
    setOpenError(null);
    setOpening(true);
    try {
      const path = await window.greenlight.pickFolder();
      if (!path) return;
      let project: Project;
      try {
        project = await window.greenlight.projectsAdd(path);
      } catch (e) {
        // Already added: just open it.
        const existing = projects.find((p) => samePath(p.path, path));
        if (!existing) throw e;
        project = existing;
      }
      await touch(project);
      setStatus("ready");
    } catch (e) {
      setOpenError(plainError(e));
    } finally {
      setOpening(false);
    }
  }, [projects, touch]);

  const rename = useCallback(async (id: string, name: string): Promise<void> => {
    const updated = await window.greenlight.projectsRename(id, name);
    setProjects((list) => list.map((x) => (x.id === updated.id ? updated : x)));
  }, []);

  const current = projects.find((p) => p.id === currentId) ?? null;
  const value = useMemo<ProjectsState>(
    () => ({ status, projects, current, error, opening, openError, select, openFolder, rename }),
    [status, projects, current, error, opening, openError, select, openFolder, rename],
  );
  return <ProjectsContext.Provider value={value}>{children}</ProjectsContext.Provider>;
}

export function useProjects(): ProjectsState {
  const ctx = useContext(ProjectsContext);
  if (!ctx) throw new Error("useProjects() must be used inside <ProjectsProvider>");
  return ctx;
}
