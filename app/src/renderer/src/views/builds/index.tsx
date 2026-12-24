// Builds: build the game's Windows player from dev, list the builds, play them.
import { SafetyNet, TestsCard } from "../testing"; // test-speed
import { TestTimes } from "../testing/TestTimes"; // test-timings
import { useEffect, useState, type ReactElement } from "react";
import type { BuildInfo } from "@shared/release";
import { plainError } from "../../lib/format";
import { useIsMac } from "../../lib/platform";
import { UnityOnMacNote } from "../../shell/UnityOnMacNote";
import { Modal } from "../../shell/Modal";
import { useProjects } from "../../state/projects";
import { formatElapsed, formatSize, formatWhen, isActive, STAGE_TEXT, STATUS_CHIP, testsText } from "./format";
import { useBuilds } from "./useBuilds";
import { PlayIcon } from "./PlayLatestButton";
import { PageHeader } from "../../shell/PageHeader";
import { VIEW_ICONS } from "../../shell/icons";
import "./builds.css";
import { PRODUCT_NAME } from "@shared/wave14";

export default function BuildsView(): ReactElement {
  const { current } = useProjects();
  const mac = useIsMac();
  const { builds, error, upsert } = useBuilds(current?.id ?? null);
  const [runTests, setRunTests] = useState(true);
  const [starting, setStarting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const running = builds?.some(isActive) ?? false;

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  if (!current) return <section className="view pad" />;
  const unityOnMac = mac && current.engine === "unity";

  const act = async (fn: () => Promise<unknown>): Promise<void> => {
    setActionError(null);
    try {
      await fn();
    } catch (e) {
      setActionError(plainError(e));
    }
  };

  const buildNow = async (): Promise<void> => {
    setStarting(true);
    await act(async () => upsert(await window.greenlight.buildsStart(current.id, { runTests })));
    setStarting(false);
  };

  return (
    <section className="view pad builds-view" aria-labelledby="view-title-builds">
      <PageHeader
        eyebrow="Builds and play-tests"
        title="Playable builds"
        titleId="view-title-builds"
        subtitle={mac ? "Playable copies of your game, built from dev." : `${PRODUCT_NAME} builds the Windows game from dev, away from your open Unity Editor.`}
        actions={
          unityOnMac ? null : <>
            <label className="build-tests-toggle">
              <input type="checkbox" checked={runTests} onChange={(e) => setRunTests(e.target.checked)} />
              Run tests first
            </label>
            <button type="button" className="btn primary large" onClick={() => void buildNow()} disabled={starting}>
              Build now
            </button>
          </>
        }
      />
      {unityOnMac ? <UnityOnMacNote /> : null}
      <SafetyNet projectId={current.id} />
      <TestsCard projectId={current.id} />
      <TestTimes projectId={current.id} />
      {error && (
        <p className="error" role="alert">
          Couldn't load the builds. {error}
        </p>
      )}
      {actionError && (
        <p className="error" role="alert">
          {actionError}
        </p>
      )}
      {builds === null && !error ? (
        <p className="muted">Loading builds</p>
      ) : builds && builds.length === 0 ? (
        <div className="empty">
          {VIEW_ICONS.builds}
          <b className="empty-title">No builds yet</b>
          {unityOnMac ? null : <span>Press Build now to make a playable copy of your game.</span>}
        </div>
      ) : (
        <div className="builds" data-testid="builds-list">
          {builds?.map((b, i) => <BuildCard key={b.id} build={b} latest={i === 0} now={now} act={act} mac={mac} />)}
        </div>
      )}
    </section>
  );
}

function BuildCard({
  build: b,
  latest,
  now,
  act,
  mac,
}: {
  build: BuildInfo;
  latest: boolean;
  now: number;
  act: (fn: () => Promise<unknown>) => Promise<void>;
  /** The builds are Windows games: no Play or screenshots on a Mac. */
  mac: boolean;
}): ReactElement {
  const chip = STATUS_CHIP[b.status];
  const size = formatSize(b.sizeBytes);
  const api = window.greenlight;
  const stage =
    b.status === "running" ? (b.stage ? STAGE_TEXT[b.stage] : "Building…") : b.status === "queued" ? "Waiting for the build before it…" : null;
  return (
    <article className={`build ${b.status}`} data-testid={`build-${b.id}`} aria-label={`Build ${b.id}`}>
      <div className="build-main">
        <div className="build-title">
          <h3>{b.version ? `${b.version} build` : `Build ${b.id}`}</h3>
          <span className={`chip ${chip.tone}`}>{chip.text}</span>
          {latest && b.status === "ok" ? <span className="chip ok plain">Latest</span> : null}
        </div>
        <div className="build-meta">
          {b.commit ? (
            <span className="mono build-commit" title={b.commit}>
              {b.commit.slice(0, 7)}
            </span>
          ) : null}
          <span>{formatWhen(b.startedAt)}</span>
          {size ? <span>{size}</span> : null}
          {testsText(b.tests).map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
        {stage ? (
          <div className="build-stage" role="status">
            <span>{stage}</span>
            {b.status === "running" ? <span className="mono">{formatElapsed(now - new Date(b.startedAt).getTime())}</span> : null}
          </div>
        ) : null}
        {b.status === "failed" && b.error ? (
          <p className="error" data-testid="build-error">
            {b.error}
          </p>
        ) : null}
        {b.logPath ? (
          <div className="build-log small muted">
            Log: <span className="mono">{b.logPath}</span>
          </div>
        ) : null}
      </div>
      <div className="build-actions">
        {b.status === "ok" && !mac ? (
          <button type="button" className="btn primary" disabled={!api.buildsPlay} onClick={() => void act(() => api.buildsPlay!(b.id))}>
            <PlayIcon />
            Play
          </button>
        ) : null}
        {isActive(b) ? (
          <button type="button" className="btn" onClick={() => void act(() => api.buildsCancel(b.id))}>
            Cancel
          </button>
        ) : null}
        {b.exePath || b.logPath ? (
          <button
            type="button"
            className="btn"
            disabled={!api.buildsShowInFolder}
            onClick={() => void act(() => api.buildsShowInFolder!(b.id))}
          >
            Show in folder
          </button>
        ) : null}
      </div>
      {b.screenshots.length && !mac ? <Shots build={b} /> : null}
    </article>
  );
}

function Shots({ build }: { build: BuildInfo }): ReactElement {
  const [urls, setUrls] = useState<(string | null)[]>(() => build.screenshots.map(() => null));
  const [open, setOpen] = useState<number | null>(null);
  const key = build.screenshots.join("|");

  useEffect(() => {
    const get = window.greenlight.buildsScreenshot;
    if (!get) return;
    let live = true;
    setUrls(build.screenshots.map(() => null));
    build.screenshots.forEach((_, i) => {
      get(build.id, i).then(
        (url) => live && setUrls((cur) => cur.map((u, j) => (j === i ? url : u))),
        () => {},
      );
    });
    return () => {
      live = false;
    };
  }, [build.id, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const titleId = `shot-title-${build.id}`;
  const big = open !== null ? urls[open] : null;
  return (
    <div className="shots">
      {urls.map((u, i) => (
        <button key={i} type="button" className="shot" onClick={() => setOpen(i)} aria-label={`Enlarge screenshot ${i + 1}`} disabled={!u}>
          {u ? <img src={u} alt="" /> : <span>Loading</span>}
        </button>
      ))}
      {open !== null && big ? (
        <Modal labelledBy={titleId} onClose={() => setOpen(null)}>
          <div className="modal-head">
            <h2 id={titleId}>Screenshot {open + 1}</h2>
          </div>
          <div className="modal-body">
            <img className="shot-large" src={big} alt={`Screenshot ${open + 1} of build ${build.id}`} />
          </div>
          <div className="modal-foot">
            <button type="button" className="btn" onClick={() => setOpen(null)}>
              Close
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
