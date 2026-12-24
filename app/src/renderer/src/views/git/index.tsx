// Git view: a read-only look at the project's repo (branches, versions, history, uncommitted changes).
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import type { GitBranchInfo, GitChange, GitCommitInfo, GitOverview } from "@shared/release";
import { sortVersionsDesc } from "@shared/version";
import { plainError } from "../../lib/format";
import { Pane, SplitPane } from "../../shell/layout";
import { useView } from "../../shell/useView";
import { PageHeader } from "../../shell/PageHeader";
import { VIEW_ICONS } from "../../shell/icons";
import "./git.css";
import { useProjects } from "../../state/projects";
import { openCodeFile } from "../code/openCode";
import { aheadBehindText, isCodePath, plural, refChipClass, timeAgo } from "./format";
import { PRODUCT_NAME } from "@shared/wave14";

type Panel = "history" | "branches" | "changes";
const PANELS: { id: Panel; label: string }[] = [
  { id: "history", label: "History" },
  { id: "branches", label: "Branches and versions" },
  { id: "changes", label: "Uncommitted changes" },
];

export default function GitView(): ReactElement {
  const { current } = useProjects();
  const [overview, setOverview] = useState<GitOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
  const [panel, setPanel] = useState<Panel>("history");

  useEffect(() => {
    if (!current) return;
    let live = true;
    window.greenlight.gitOverview(current.id).then(
      (o) => live && setOverview(o),
      (e) => live && setError(plainError(e)),
    );
    return () => {
      live = false;
    };
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!current) return <section className="view pad" />;

  const fetchNow = async (): Promise<void> => {
    setFetching(true);
    setError(null);
    try {
      setOverview(await window.greenlight.gitFetch(current.id));
    } catch (e) {
      setError(plainError(e));
    } finally {
      setFetching(false);
    }
  };

  const o = overview;
  const isRepo = o ? o.isRepo !== false : true;

  return (
    <section className="view pad git-view" aria-labelledby="view-title-git">
      <PageHeader
        eyebrow="Git"
        title="Git and GitHub"
        titleId="view-title-git"
        actions={
          o && isRepo ? (
          <div className="git-head-meta">
            <span className="chip info git-branch-chip" title="The branch this folder is on">
              {o.branch ?? "No branch (detached)"}
            </span>
            {o.remoteUrl ? (
              o.remoteWebUrl ? (
                <a href={o.remoteWebUrl} target="_blank" rel="noreferrer" className="git-remote">
                  {o.remoteWebUrl.replace(/^https:\/\//, "")}
                </a>
              ) : (
                <span className="git-remote muted">{o.remoteUrl}</span>
              )
            ) : (
              <span className="muted small">No remote yet</span>
            )}
            <span className="muted small" data-testid="git-fetched">
              {o.fetchedAt ? `Fetched ${timeAgo(o.fetchedAt)}` : "Never fetched"}
            </span>
            <button type="button" className="btn" onClick={() => void fetchNow()} disabled={fetching || !o.remoteUrl}>
              {fetching ? "Fetching" : "Fetch"}
            </button>
          </div>
          ) : undefined
        }
      />

      {error && (
        <p className="error" role="alert">
          Couldn't read this project's git history. {error}
        </p>
      )}
      {o?.fetchError && (
        <p className="error" role="alert">
          {o.fetchError}
        </p>
      )}

      {!o && !error && <p className="muted">Loading</p>}

      {o && !isRepo && (
        <div className="card git-empty" data-testid="git-empty">
          {VIEW_ICONS.git}
          <h3>This folder isn't using git yet</h3>
          <p className="muted">
            {PRODUCT_NAME} uses git to keep every version of your game and to let workers build in parallel without stepping on each other. Run project
            setup from the Engine view to add it.
          </p>
        </div>
      )}

      {o && isRepo && (
        <>
          <div className="git-tabs" role="tablist" aria-label="Git sections">
            {PANELS.map((p) => (
              <button
                key={p.id}
                type="button"
                role="tab"
                aria-selected={panel === p.id}
                className={`opt${panel === p.id ? " chosen" : ""}`}
                onClick={() => setPanel(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <SplitPane className="git-split" storageKey="git" gutter={14}>
            <Pane id="history" title="History" minSize={280} className={panel === "history" ? "active" : undefined}>
              <HistoryPanel projectId={current.id} commits={o.commits} active={panel === "history"} />
            </Pane>
            <Pane id="branches" title="Branches and versions" defaultSize="28%" minSize={220} className={panel === "branches" ? "active" : undefined}>
              <BranchesPanel overview={o} active={panel === "branches"} />
            </Pane>
            <Pane id="changes" title="Uncommitted changes" defaultSize="28%" minSize={220} className={panel === "changes" ? "active" : undefined}>
              <ChangesPanel changes={o.changes} active={panel === "changes"} />
            </Pane>
          </SplitPane>
        </>
      )}
    </section>
  );
}

function PanelCard({ id, title, active, children }: { id: Panel; title: string; active: boolean; children: ReactNode }): ReactElement {
  return (
    <section className={`card git-panel${active ? " active" : ""}`} aria-labelledby={`git-${id}-title`} data-testid={`git-${id}`}>
      <h3 id={`git-${id}-title`}>{title}</h3>
      {children}
    </section>
  );
}

function RefChips({ refs }: { refs: string[] }): ReactElement | null {
  if (!refs.length) return null;
  return (
    <span className="git-refs">
      {refs.map((r) => (
        <span key={r} className={refChipClass(r)}>
          {r}
        </span>
      ))}
    </span>
  );
}

function HistoryPanel({ projectId, commits, active }: { projectId: string; commits: GitCommitInfo[]; active: boolean }): ReactElement {
  const [open, setOpen] = useState<string | null>(null);
  const cache = useRef(new Map<string, GitChange[]>());
  return (
    <PanelCard id="history" title="History" active={active}>
      {commits.length === 0 ? (
        <p className="muted">No commits yet.</p>
      ) : (
        <ul className="git-list">
          {commits.map((c) => {
            const expanded = open === c.sha;
            return (
              <li key={c.sha} className={`git-commit${c.isMerge ? " merge" : ""}`}>
                <button type="button" className="git-commit-btn" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : c.sha)}>
                  <span className="git-commit-top">
                    {c.isMerge && <span className="chip plain bump">Merge</span>}
                    <span className="git-subject">{c.subject}</span>
                  </span>
                  <RefChips refs={c.refs} />
                  <span className="muted small git-commit-meta">
                    <span className="mono">{c.sha.slice(0, 7)}</span> · {c.author} · {timeAgo(c.date)}
                  </span>
                </button>
                {expanded && (
                  <div className="git-commit-detail" data-testid="git-commit-detail">
                    {c.body ? <p className="git-body">{c.body}</p> : <p className="muted small">No more to the message.</p>}
                    <p className="muted small">
                      Commit <span className="mono">{c.sha}</span>
                    </p>
                    <CommitFiles key={`${projectId}:${c.sha}`} projectId={projectId} sha={c.sha} cache={cache.current} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </PanelCard>
  );
}

export const COMMIT_FILES_SHOWN = 30;

/** The files a commit changed, loaded when the commit is first expanded and kept per project and sha. */
function CommitFiles({ projectId, sha, cache }: { projectId: string; sha: string; cache: Map<string, GitChange[]> }): ReactElement {
  const key = `${projectId}:${sha}`;
  const [files, setFiles] = useState<GitChange[] | null>(() => cache.get(key) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const { setView } = useView();

  useEffect(() => {
    if (cache.has(key)) return;
    let live = true;
    window.greenlight.gitShow(projectId, sha).then(
      (d) => {
        cache.set(key, d.files);
        if (live) setFiles(d.files);
      },
      (e) => live && setError(plainError(e)),
    );
    return () => {
      live = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <p className="muted small">Couldn't list the files in this commit. {error}</p>;
  if (!files) return <p className="muted small">Loading the files</p>;
  if (files.length === 0) return <p className="muted small">No files changed.</p>;
  const shown = all ? files : files.slice(0, COMMIT_FILES_SHOWN);
  const more = files.length - shown.length;
  return (
    <div className="git-commit-files" role="group" aria-label="Files in this commit">
      <span className="label">{plural(files.length, "file")} changed</span>
      <ul className="git-list">
        {shown.map((f) => (
          <ChangeRow
            key={`${f.from ?? ""}>${f.path}`}
            change={f}
            onOpen={f.status !== "deleted" && isCodePath(f.path) ? () => openCodeFile(f.path, setView) : undefined}
          />
        ))}
      </ul>
      {more > 0 && (
        <button type="button" className="btn small" onClick={() => setAll(true)}>
          +{more} more
        </button>
      )}
    </div>
  );
}

interface Row {
  name: string;
  sha: string;
  current?: boolean;
  note?: string | null;
}

function BranchesPanel({ overview: o, active }: { overview: GitOverview; active: boolean }): ReactElement {
  const by = (k: GitBranchInfo["kind"]): GitBranchInfo[] => o.branches.filter((b) => b.kind === k);
  const main: Row[] = [...by("dev"), ...by("main")].map((b) => ({ ...b, note: b.kind === "dev" ? "Where finished work comes together" : null }));

  const onOrigin = new Map(o.versions.map((v) => [v.name, v.sha]));
  const localVersions = new Map(by("version").map((b) => [b.name, b]));
  const versions: Row[] = sortVersionsDesc(new Set([...onOrigin.keys(), ...localVersions.keys()])).map((name) => ({
    name,
    sha: onOrigin.get(name) ?? localVersions.get(name)!.sha,
    current: localVersions.get(name)?.current,
    note: onOrigin.has(name) ? "On GitHub" : "Only on this computer",
  }));
  const tasks: Row[] = by("task").map((b) => ({ ...b, note: aheadBehindText(b) }));
  const other: Row[] = by("other");

  return (
    <PanelCard id="branches" title="Branches and versions" active={active}>
      <BranchGroup label="Main branches" rows={main} />
      <BranchGroup label="Versions" rows={versions} empty="No versions released yet." />
      <BranchGroup
        label="Task branches"
        rows={tasks}
        hint={tasks.length ? `These belong to workers. ${PRODUCT_NAME} merges and removes them for you.` : undefined}
      />
      <BranchGroup label="Other branches" rows={other} />
    </PanelCard>
  );
}

function BranchGroup({ label, rows, empty, hint }: { label: string; rows: Row[]; empty?: string; hint?: string }): ReactElement | null {
  if (!rows.length && !empty) return null;
  return (
    <div className="git-group" role="group" aria-label={label}>
      <span className="label">{label}</span>
      {hint && <p className="muted small">{hint}</p>}
      {rows.length === 0 ? (
        <p className="muted small">{empty}</p>
      ) : (
        <ul className="git-list">
          {rows.map((r) => (
            <li key={r.name} className="git-branch">
              <span className={refChipClass(r.name)}>{r.name}</span>
              {r.current && <span className="small">You're here</span>}
              <span className="grow muted small">{r.note}</span>
              <code className="muted small">{r.sha.slice(0, 7)}</code>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const UNTRACKED_COLLAPSE = 8;
const STATUS_TONE: Record<string, string> = { modified: "info", added: "ok", deleted: "bad", renamed: "info", untracked: "idle", conflicted: "warn" };

function ChangesPanel({ changes, active }: { changes: GitChange[]; active: boolean }): ReactElement {
  const [showUntracked, setShowUntracked] = useState(false);
  const tracked = changes.filter((c) => c.status !== "untracked");
  const untracked = changes.filter((c) => c.status === "untracked");
  const collapsed = untracked.length > UNTRACKED_COLLAPSE && !showUntracked;

  return (
    <PanelCard id="changes" title="Uncommitted changes" active={active}>
      <p className="hint small">{PRODUCT_NAME} never commits these for you. They stay exactly as you left them.</p>
      {changes.length === 0 ? (
        <p className="muted">Nothing uncommitted. Everything is saved in git.</p>
      ) : (
        <>
          {tracked.length > 0 && (
            <ul className="git-list">
              {tracked.map((c) => (
                <ChangeRow key={c.path} change={c} />
              ))}
            </ul>
          )}
          {untracked.length > 0 && (
            <div className="git-group" role="group" aria-label="New files">
              <div className="card-head">
                <span className="label">{plural(untracked.length, "new file")} git isn't tracking</span>
                {untracked.length > UNTRACKED_COLLAPSE && (
                  <button type="button" className="btn small" onClick={() => setShowUntracked(!showUntracked)}>
                    {collapsed ? "Show" : "Hide"}
                  </button>
                )}
              </div>
              {!collapsed && (
                <ul className="git-list">
                  {untracked.map((c) => (
                    <ChangeRow key={c.path} change={c} />
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </PanelCard>
  );
}

function ChangeRow({ change: c, onOpen }: { change: GitChange; onOpen?: () => void }): ReactElement {
  const text = c.from ? `${c.from} → ${c.path}` : c.path;
  return (
    <li className="git-change">
      <span className={`chip plain ${STATUS_TONE[c.status] ?? "idle"}`}>{c.status}</span>
      {onOpen ? (
        <button type="button" className="git-path git-path-link" title={`Open ${c.path} in the Code view`} onClick={onOpen}>
          {text}
        </button>
      ) : (
        <span className="git-path" title={text}>
          {text}
        </span>
      )}
    </li>
  );
}
