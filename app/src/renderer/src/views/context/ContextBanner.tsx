// Banner above the active view when the game's CLAUDE.md lacks (or has stale) the app's agent rules.
// `useContextStatus` shares one status per project, so other views (Plan wave) can read it and see the update after "Add rules".
import { useCallback, useEffect, useSyncExternalStore, type ReactElement } from "react";
import type { ContextStatus } from "@shared/wave";
import type { ProjectContractContextStatus, ProjectContractInstallResult } from "@shared/wave14";
import { plainError } from "../../lib/format";
import { useProjects } from "../../state/projects";
import { PRODUCT_NAME } from "@shared/wave14";
import "./context.css";

interface Entry {
  status: ContextStatus | null;
  installing: boolean;
  error: string | null;
  /** Files changed by the last "Add rules", until dismissed. */
  added: string[] | null;
  /** rebrand: what the last "Add rules" left alone on purpose (e.g. an edited old tools folder), until dismissed. */
  addedNote?: string | null;
}

const EMPTY: Entry = { status: null, installing: false, error: null, added: null };
const entries = new Map<string, Entry>();
const loading = new Set<string>();
const listeners = new Set<() => void>();

function set(id: string, patch: Partial<Entry>): void {
  entries.set(id, { ...(entries.get(id) ?? EMPTY), ...patch });
  listeners.forEach((fn) => fn());
}
const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

async function refresh(id: string): Promise<void> {
  if (loading.has(id)) return;
  loading.add(id);
  try {
    set(id, { status: await window.greenlight.contextStatus(id) });
  } catch {
    // Can't tell: show nothing rather than nag.
  } finally {
    loading.delete(id);
  }
}

/** Test hook: forget every cached status. */
export function resetContextStatus(): void {
  entries.clear();
  loading.clear();
  listeners.forEach((fn) => fn());
}

export interface ContextStatusState extends Entry {
  /** The engine has rules and they're missing or out of date: Plan wave and Launch should wait for them. */
  needsRules: boolean;
  /** project-contract: the banner offers to add or update the rules (also for an old 0.9.5 section, which doesn't block). */
  offerRules: boolean;
  install(): Promise<void>;
  dismissAdded(): void;
}

/** The CLAUDE.md rules status for a project (loaded on first use, shared between components). */
export function useContextStatus(projectId: string | null): ContextStatusState {
  const entry = useSyncExternalStore(subscribe, () => (projectId ? entries.get(projectId) ?? EMPTY : EMPTY));
  useEffect(() => {
    if (projectId && !entries.has(projectId)) void refresh(projectId);
  }, [projectId]);
  const install = useCallback(async () => {
    if (!projectId) return;
    set(projectId, { installing: true, error: null });
    try {
      const { changed, note } = (await window.greenlight.contextInstall(projectId)) as ProjectContractInstallResult;
      const status = await window.greenlight.contextStatus(projectId).catch(() => null);
      set(projectId, { installing: false, added: changed, addedNote: note ?? null, ...(status ? { status } : {}) });
    } catch (e) {
      set(projectId, { installing: false, error: plainError(e) });
    }
  }, [projectId]);
  const dismissAdded = useCallback(() => {
    if (projectId) set(projectId, { added: null, addedNote: null });
  }, [projectId]);
  const s = entry.status;
  const offerRules = !!s && s.supported && !(s.installed && s.upToDate);
  // project-contract: a CLAUDE.md with only the old 0.9.5 section still works, so it's offered the update but never blocks.
  const legacyOnly = !!(s as (ContextStatus & ProjectContractContextStatus) | null)?.legacySection;
  return { ...entry, needsRules: offerRules && !legacyOnly, offerRules, install, dismissAdded };
}

/** Mounted once in the Shell, above the current view. Renders nothing when the rules are in place. */
export function ContextBanner(): ReactElement | null {
  const { current } = useProjects();
  const id = current?.id ?? null;
  const ctx = useContextStatus(id);
  // Re-check every time a project is opened (the user may have edited CLAUDE.md meanwhile).
  useEffect(() => {
    if (id) void refresh(id);
  }, [id]);
  if (!current) return null;

  if (ctx.added) {
    return (
      <div className="ctx-banner ok" role="status">
        <BannerIcon kind="ok" />
        <div className="ctx-text">
          <b>{ctx.added.length ? "Added — commit CLAUDE.md when you're ready." : "Already up to date."}</b>
          {ctx.added.length > 0 && <span className="muted">Changed: {ctx.added.join(", ")}</span>}
          {ctx.addedNote ? <span className="muted" data-testid="ctx-added-note">{ctx.addedNote}</span> : null}
        </div>
        <button className="btn small" onClick={ctx.dismissAdded}>
          OK
        </button>
      </div>
    );
  }
  if (!ctx.offerRules || !ctx.status) return null;

  const stale = ctx.status.installed;
  return (
    <div className="ctx-banner warn" role="status">
      <BannerIcon kind="warn" />
      <div className="ctx-text">
        <b>{stale ? `${PRODUCT_NAME}'s rules in CLAUDE.md are out of date.` : `${PRODUCT_NAME} needs to add its rules for agents to CLAUDE.md.`}</b>
        <span className="muted">What's this? Your Claude reads these rules before it works on your game. They go in their own marked section, and {PRODUCT_NAME} only ever changes that section.</span>
        {ctx.error && (
          <span className="error" role="alert">
            Couldn't update CLAUDE.md. {ctx.error}
          </span>
        )}
      </div>
      <button className="btn small primary" disabled={ctx.installing} onClick={() => void ctx.install()}>
        {ctx.installing ? "Adding" : stale ? "Update" : "Add rules"}
      </button>
    </div>
  );
}

/** The banner's small leading icon: a check when the rules were added, a document with a mark when they're needed. */
function BannerIcon({ kind }: { kind: "ok" | "warn" }): ReactElement {
  return (
    <span className={`ctx-icon ${kind}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        {kind === "ok" ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <path d="M7 3h7l4 4v14H7zM14 3v4h4M12 11v4M12 18h.01" />}
      </svg>
    </span>
  );
}
