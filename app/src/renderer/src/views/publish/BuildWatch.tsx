// github-connect: after a version is pushed, shows GitHub building it ("GitHub is building 0.9.5… 6 min"), then the
// release and its files, or a failed run with "Re-run failed jobs". The watch itself runs in the main process, so it
// keeps going when you leave the Release view; this just shows it.
import { useContext, useEffect, useRef, useState, type ReactElement } from "react";
import type { ReleaseWatch } from "@shared/wave12";
import { plainError } from "../../lib/format";
import { Modal } from "../../shell/Modal";
import { ViewContext } from "../../shell/useView";
import { PRODUCT_NAME } from "@shared/wave14";

const bare = (v: string): string => v.replace(/^v/i, "");

/** "6 min", or "under a minute". */
export function elapsedText(startedAt: string, now: number): string {
  const mins = Math.floor(Math.max(0, now - Date.parse(startedAt)) / 60_000);
  return mins < 1 ? "under a minute" : `${mins} min`;
}

export function BuildWatch({ projectId, justPushed }: { projectId: string; justPushed?: string | null }): ReactElement | null {
  const [watch, setWatch] = useState<ReleaseWatch | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [confirming, setConfirming] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [rerunError, setRerunError] = useState<string | null>(null);
  const rerunBtn = useRef<HTMLButtonElement>(null);
  const view = useContext(ViewContext);

  // The newest watch for this project (it survives leaving the view), and every change pushed from main.
  useEffect(() => {
    let live = true;
    setWatch(null);
    window.greenlight.githubReleaseWatch(projectId).then(
      (w) => live && w && setWatch((cur) => cur ?? w),
      () => {},
    );
    const off = window.greenlight.onReleaseWatch((w) => {
      if (w.projectId === projectId) setWatch(w);
    });
    return () => {
      live = false;
      off();
    };
  }, [projectId]);

  // A version was just pushed from this view: start watching GitHub build it.
  useEffect(() => {
    if (!justPushed) return;
    let live = true;
    window.greenlight.githubWatchRelease(projectId, justPushed).then(
      (w) => live && setWatch(w),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projectId, justPushed]);

  const active = watch?.phase === "waiting" || watch?.phase === "building";
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [active]);

  if (!watch || watch.phase === "not-github") return null;
  const ver = bare(watch.version);

  const rerun = async (): Promise<void> => {
    setRerunning(true);
    setRerunError(null);
    try {
      setWatch(await window.greenlight.githubRerunFailed(watch.projectId, watch.version));
      setConfirming(false);
    } catch (e) {
      setRerunError(plainError(e));
    } finally {
      setRerunning(false);
    }
  };

  const runLink = (text: string): ReactElement | null =>
    watch.runUrl ? (
      <a href={watch.runUrl} target="_blank" rel="noreferrer">
        {text}
      </a>
    ) : null;

  let body: ReactElement;
  switch (watch.phase) {
    case "no-gh":
      body = (
        <p className="muted small">
          <button type="button" className="btn small" onClick={() => view?.setView("settings")}>
            Connect GitHub in Settings
          </button>{" "}
          to see the build here.
        </p>
      );
      break;
    case "waiting":
    case "building":
      body = (
        <>
          <div className="card-head">
            <h3>
              {watch.phase === "waiting" ? `Waiting for GitHub to start building ${ver}…` : `GitHub is building ${ver}…`} {elapsedText(watch.startedAt, now)}
            </h3>
            <span className="chip info">Building</span>
          </div>
          {runLink("Watch it on GitHub")}
          {watch.message && <p className="muted small">{watch.message}</p>}
        </>
      );
      break;
    case "released":
      body = (
        <>
          <div className="card-head">
            <h3>
              Released:{" "}
              <a href={watch.release!.url} target="_blank" rel="noreferrer">
                open the release
              </a>
            </h3>
            <span className="chip ok">Released</span>
          </div>
          {watch.release!.assets.length > 0 ? (
            <ul className="release-commits" aria-label="Release files">
              {watch.release!.assets.map((a) => (
                <li key={a.name} className="mono">
                  {a.name}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">The release has no files attached.</p>
          )}
        </>
      );
      break;
    case "built":
      body = (
        <>
          <div className="card-head">
            <h3>GitHub built {ver}</h3>
            <span className="chip ok">Built</span>
          </div>
          <p className="muted small">The build passed, but there's no GitHub release named {watch.version}. {runLink("Open the run")}</p>
        </>
      );
      break;
    case "failed":
      body = (
        <>
          <div className="card-head">
            <h3>GitHub's build failed</h3>
            <span className="chip bad">Failed</span>
          </div>
          <p>
            {runLink("Open the run on GitHub")}{" "}
            <button ref={rerunBtn} type="button" className="btn small" onClick={() => setConfirming(true)}>
              Re-run failed jobs
            </button>
          </p>
        </>
      );
      break;
    default:
      body = (
        <>
          <div className="card-head">
            <h3>{watch.phase === "timed-out" ? `Stopped watching ${ver}` : `Couldn't watch the build of ${ver}`}</h3>
            <span className="chip warn">{watch.phase === "timed-out" ? "Timed out" : "Problem"}</span>
          </div>
          {watch.message && <p className="muted small">{watch.message}</p>}
          {runLink("Open the run on GitHub")}
        </>
      );
  }

  return (
    <div className="card" data-testid="release-watch" data-phase={watch.phase}>
      {body}
      {confirming && (
        <Modal labelledBy="rerun-confirm-title" onClose={() => !rerunning && setConfirming(false)} returnFocusTo={rerunBtn}>
          <div className="modal-head">
            <h2 id="rerun-confirm-title">Re-run the failed jobs?</h2>
          </div>
          <div className="modal-body">
            <p>GitHub runs the jobs that failed in the {ver} build again. {PRODUCT_NAME} watches the new attempt.</p>
            {rerunError && (
              <p className="error" role="alert">
                {rerunError}
              </p>
            )}
          </div>
          <div className="modal-foot">
            <button type="button" className="btn" onClick={() => setConfirming(false)} disabled={rerunning}>
              Cancel
            </button>
            <button type="button" className="btn primary" onClick={() => void rerun()} disabled={rerunning}>
              {rerunning ? "Re-running" : "Re-run failed jobs"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
