// Release: push dev to GitHub as a new version branch (dev itself is never pushed). Shows the suggested version,
// a picker to override it, the commits and draft notes, blockers and warnings, and past releases.
import { SafetyNet } from "../testing"; // test-speed
import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import type { ReleasePreview, ReleasePushResult } from "@shared/release";
import { BUMP_ORDER, BUMP_RULES, bumpVersion, isNewerVersion, parseVersion, type Bump } from "@shared/version";
import { formatDate, plainError } from "../../lib/format";
import { Modal } from "../../shell/Modal";
import { PageHeader } from "../../shell/PageHeader";
import "./publish.css";
import { useProjects } from "../../state/projects";
import { BuildWatch } from "./BuildWatch"; // github-connect
import { GithubRepoCard } from "../projectSetup/GithubRepo"; // github-repo-share

const BUMP_LABEL: Record<Bump, string> = { major: "Major", minor: "Minor", patch: "Patch", letter: "Letter" };

/** Why a typed version can't be used, or null when it can. */
export function versionProblem(version: string, latest: string | null): string | null {
  const v = version.trim();
  if (!v) return "Type a version, like v0.27.0.";
  if (!parseVersion(v)) return "Versions look like v0.27.0, or v0.27.0a for a tiny follow-up.";
  if (!isNewerVersion(v, latest)) return `Pick a version newer than ${latest}.`;
  return null;
}

export default function ReleaseView(): ReactElement {
  const { current } = useProjects();
  const [preview, setPreview] = useState<ReleasePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState("");
  const [notes, setNotes] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [pushed, setPushed] = useState<ReleasePushResult | null>(null);
  const pushBtn = useRef<HTMLButtonElement>(null);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [ignoreBusy, setIgnoreBusy] = useState(false);
  const [ignoreError, setIgnoreError] = useState<string | null>(null);

  const load = useCallback(
    async (projectId: string, keepResult = false): Promise<void> => {
      setLoading(true);
      setError(null);
      if (!keepResult) setPushed(null);
      window.greenlight.releaseIgnoredPaths(projectId).then(setIgnored, () => setIgnored([]));
      try {
        const p = await window.greenlight.releasePreview(projectId);
        setPreview(p);
        setVersion(p.suggested.next);
        setNotes(p.notes);
      } catch (e) {
        setError(plainError(e));
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (current) void load(current.id);
  }, [current?.id, load]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!current) return <section className="view pad" />;

  const latest = preview?.latest ?? null;
  const problem = preview ? versionProblem(version, latest) : null;
  const blocked = (preview?.blockers.length ?? 0) > 0;
  const canPush = !!preview && !blocked && !problem && !pushing && !loading;
  const v = version.trim();

  /** Saves a new ignored list, then checks again so the blockers match it. */
  const saveIgnored = async (paths: string[]): Promise<void> => {
    setIgnoreBusy(true);
    setIgnoreError(null);
    try {
      setIgnored(await window.greenlight.releaseSetIgnoredPaths(current.id, paths));
    } catch (e) {
      setIgnoreError(plainError(e));
      setIgnoreBusy(false);
      return;
    }
    setIgnoreBusy(false);
    await load(current.id);
  };

  const push = async (): Promise<void> => {
    setPushing(true);
    setPushError(null);
    try {
      const r = await window.greenlight.releasePush(current.id, v, notes);
      setConfirming(false);
      setPushed(r);
      await load(current.id, true);
    } catch (e) {
      setPushError(plainError(e));
    } finally {
      setPushing(false);
    }
  };

  return (
    <section className="view pad publish-view" aria-labelledby="view-title-publish">
      <PageHeader
        eyebrow="Release"
        title="Release a version"
        titleId="view-title-publish"
        subtitle="Pushes dev to GitHub as a new version branch. dev itself is never pushed."
        actions={
          <button type="button" className="btn" onClick={() => void load(current.id)} disabled={loading}>
            {loading ? "Checking" : "Check again"}
          </button>
        }
      />
      <SafetyNet projectId={current.id} />

      {error && (
        <p className="error" role="alert">
          Couldn't get the release ready. {error}
        </p>
      )}

      {pushed && (
        <div className="card release-done" data-testid="release-done">
          <div className="card-head">
            <h3>{pushed.version} is on GitHub</h3>
            <span className="chip ok">Pushed</span>
          </div>
          <p>
            Commit <span className="mono">{pushed.commit.slice(0, 10)}</span>.{" "}
            {pushed.url ? (
              <a href={pushed.url} target="_blank" rel="noreferrer">
                Open {pushed.version} on GitHub
              </a>
            ) : (
              "This remote isn't on GitHub, so there's no link."
            )}
          </p>
        </div>
      )}

      <BuildWatch projectId={current.id} justPushed={pushed?.version ?? null} /> {/* github-connect: GitHub building the pushed version */}
      <GithubRepoCard project={current} /> {/* github-repo-share: put the project on GitHub, invite friends */}

      {!preview && !error && <p className="muted">Checking dev and GitHub…</p>}

      {preview && (
        <>
          <div className="card release-version" data-testid="release-version">
            <div className="release-next">
              <span className="mono release-from">{latest ?? "No versions yet"}</span>
              <span aria-hidden="true" className="muted">
                →
              </span>
              <span className="release-big" data-testid="release-next">
                {v || "?"}
              </span>
              <span className="chip accent plain release-suggested">Suggested: {preview.suggested.next}</span>
            </div>
            <p className="muted">{preview.suggested.why}</p>
            <div className="release-bumps" role="group" aria-label="Version bump">
              {BUMP_ORDER.slice()
                .reverse()
                .map((b) => {
                  const next = bumpVersion(latest, b);
                  return (
                    <button
                      key={b}
                      type="button"
                      className={`opt${v === next ? " chosen" : ""}`}
                      title={BUMP_RULES[b]}
                      onClick={() => setVersion(next)}
                    >
                      {BUMP_LABEL[b]} <span className="mono">{next}</span>
                    </button>
                  );
                })}
            </div>
            <label className="release-field">
              <span className="label">Version</span>
              <input
                type="text"
                className="mono"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                aria-invalid={problem ? true : undefined}
                aria-describedby="release-version-problem"
                spellCheck={false}
              />
            </label>
            {problem && (
              <p id="release-version-problem" className="error" data-testid="version-problem">
                {problem}
              </p>
            )}
          </div>

          {(preview.blockers.length > 0 || preview.warnings.length > 0) && (
            <div className="release-issues">
              {preview.blockers.map((b) => (
                <p key={b} className="release-blocker" data-testid="release-blocker">
                  {b}
                </p>
              ))}
              {(preview.uncommitted?.length ?? 0) > 0 && (
                <div className="card" data-testid="release-uncommitted">
                  <p className="muted small">
                    Keeping a file uncommitted on purpose? Ignore it for releases. These files stay on your computer and aren't part of the release.
                  </p>
                  <ul className="release-uncommitted">
                    {preview.uncommitted!.map((c) => (
                      <li key={c.path}>
                        <span className="chip plain info">{c.status}</span>
                        <span className="git-path" title={c.path}>
                          {c.path}
                        </span>
                        <button
                          type="button"
                          className="btn small"
                          aria-label={`Ignore ${c.path} for releases`}
                          disabled={ignoreBusy || loading}
                          onClick={() => void saveIgnored([...ignored, c.path])}
                        >
                          Ignore for releases
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {preview.warnings.map((w) => (
                <p key={w} className="hint" data-testid="release-warning">
                  {w}
                </p>
              ))}
            </div>
          )}

          {ignoreError && (
            <p className="error" role="alert">
              Couldn't change the ignored files. {ignoreError}
            </p>
          )}

          {ignored.length > 0 && (
            <div className="card" data-testid="release-ignored">
              <div className="card-head">
                <h3>Ignored files</h3>
              </div>
              <p className="muted small">These files stay on your computer and aren't part of the release.</p>
              <ul className="release-uncommitted">
                {ignored.map((p) => (
                  <li key={p}>
                    <span className="git-path" title={p.endsWith("/") ? `Everything in ${p}` : p}>
                      {p}
                    </span>
                    <button
                      type="button"
                      className="btn small"
                      aria-label={`Stop ignoring ${p}`}
                      disabled={ignoreBusy || loading}
                      onClick={() => void saveIgnored(ignored.filter((x) => x !== p))}
                    >
                      Stop ignoring
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="card">
            <div className="card-head">
              <h3>Release notes</h3>
              <span className="muted small">Edit them before you push.</span>
            </div>
            <textarea className="release-notes" aria-label="Release notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={10} />
          </div>

          <div className="card">
            <div className="card-head">
              <h3>Changes since {latest ?? "the start"}</h3>
              <span className="muted small">
                {preview.commits.length} commit{preview.commits.length === 1 ? "" : "s"}
              </span>
            </div>
            {preview.commits.length === 0 ? (
              <p className="muted">Nothing new on dev.</p>
            ) : (
              <ul className="release-commits">
                {preview.commits.map((c) => (
                  <li key={c.sha}>
                    <span className="mono muted">{c.sha.slice(0, 7)}</span>
                    <span className="grow">{c.subject}</span>
                    {c.waveN !== undefined && <span className="chip plain neutral">Wave {c.waveN}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="release-actions">
            <button ref={pushBtn} type="button" className="btn primary" disabled={!canPush} onClick={() => setConfirming(true)}>
              Push {v || "version"}
            </button>
            {blocked && <span className="muted small">Fix the problems above to push.</span>}
          </div>

          {(preview.history?.length ?? 0) > 0 && (
            <div className="card" data-testid="release-history">
              <h3>Past releases</h3>
              <ul className="release-commits">
                {preview.history!.map((r) => (
                  <li key={r.version}>
                    <span className="mono release-past-version">{r.version}</span>
                    <span className="grow muted small">
                      {formatDate(r.pushedAt)} · <span className="mono">{r.commit.slice(0, 7)}</span>
                    </span>
                    {r.url && (
                      <a href={r.url} target="_blank" rel="noreferrer" className="small">
                        GitHub
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      {confirming && (
        <Modal labelledBy="release-confirm-title" onClose={() => !pushing && setConfirming(false)} returnFocusTo={pushBtn}>
          <div className="modal-head">
            <h2 id="release-confirm-title">Push {v}?</h2>
          </div>
          <div className="modal-body">
            <p>
              This pushes dev to GitHub as {v}. dev itself isn't pushed.
            </p>
            {pushError && (
              <p className="error" role="alert">
                {pushError}
              </p>
            )}
          </div>
          <div className="modal-foot">
            <button type="button" className="btn" onClick={() => setConfirming(false)} disabled={pushing}>
              Cancel
            </button>
            <button type="button" className="btn primary" onClick={() => void push()} disabled={pushing}>
              {pushing ? `Pushing ${v}` : `Push ${v}`}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
