// What the Assets view isn't showing, and what to do about it: code that seems to build models nobody exported (with the
// button that has your Claude hand them over), and models the last export had to leave out.
import { useCallback, useEffect, useState, type ReactElement } from "react";
import { PRODUCT_NAME } from "@shared/wave14";
import { SHOW_MODELS_TARGET, SHOW_MODELS_TITLE, type ModelCoverage, type ModelExportFailure } from "@shared/wave17";
import { plainError } from "../../lib/format";
import { CHANGE_NOTE, ChangeCard, type QuickChanges } from "./changes";

export const ESTIMATE_NOTE = "This is an estimate from reading the code. It can miss models, or count helpers that aren't models.";
export const ADD_MISSING = "Add the missing models";

/** Reads the code again whenever `version` changes (the asset list was reloaded). */
export function useCoverage(projectId: string | null, version: unknown): { coverage: ModelCoverage | null; error: string | null } {
  const [coverage, setCoverage] = useState<ModelCoverage | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setCoverage(null);
    setError(null);
  }, [projectId]);
  useEffect(() => {
    if (!projectId || !version) return;
    let live = true;
    window.greenlight.assetsCoverage(projectId).then(
      (c) => {
        if (!live) return;
        setCoverage(c);
        setError(null);
      },
      (e: unknown) => live && setError(plainError(e)),
    );
    return () => {
      live = false;
    };
  }, [projectId, version]);
  return { coverage: coverage?.projectId === projectId ? coverage : null, error };
}

export interface CoverageNoticeProps {
  projectId: string;
  coverage: ModelCoverage | null;
  error: string | null;
  changes: QuickChanges;
  /** Models can't be exported here (a Mac): show what was found, without buttons. */
  readOnly: boolean;
  onMerged: () => void;
  onExport: () => void;
}

export function CoverageNotice({ projectId, coverage, error, changes, readOnly, onMerged, onExport }: CoverageNoticeProps): ReactElement | null {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const w = changes.forAsset(SHOW_MODELS_TARGET);

  const start = useCallback(async (): Promise<void> => {
    if (!coverage) return;
    setBusy(true);
    setFailed(null);
    try {
      const { missing, aboutMissing, hasProvider } = coverage;
      const nw = await window.greenlight.assetsShowModels({ projectId, coverage: { missing, aboutMissing, hasProvider } });
      changes.record(nw.id, { assetPath: SHOW_MODELS_TARGET, assetName: SHOW_MODELS_TITLE, title: SHOW_MODELS_TITLE });
      changes.upsert(nw);
    } catch (e) {
      setFailed(plainError(e));
    }
    setBusy(false);
  }, [projectId, coverage, changes]);

  const open = w && w.state !== "discarded" ? w : null;
  const card = open ? (
    <ChangeCard
      projectId={projectId}
      asset={null}
      worker={open}
      title={changes.targets[open.id]?.title || SHOW_MODELS_TITLE}
      onDismiss={() => changes.dismiss(open.id)}
      onMerged={onMerged}
      onExportAgain={onExport}
    />
  ) : null;
  // A change that didn't finish keeps its card, with the button below to try again.
  if (open && open.state !== "failed") return card;
  if (error) {
    return (
      <>
        {card}
        <p className="muted small">
          {PRODUCT_NAME} couldn't check the code for models. {error}
        </p>
      </>
    );
  }
  if (!coverage) return card;
  if (coverage.aboutMissing === 0) {
    return coverage.readyToExport && !readOnly ? (
      <p className="notice-line" data-testid="ready-to-export">
        Your game is set up to show the models it builds in code. Export the models to see them.
      </p>
    ) : (
      card
    );
  }

  const n = coverage.aboutMissing;
  const places = coverage.missing.reduce((sum, g) => sum + g.builders.length, 0);
  return (
    <>
      {card}
      <section className="coverage" aria-label="Models that aren't shown yet" data-testid="coverage">
        <div className="coverage-top">
          <div className="grow">
            <b>
              {PRODUCT_NAME} found code that builds about {n} {n === 1 ? "model that isn't" : "models that aren't"} shown yet.
            </b>
            <span className="muted small">
              {ESTIMATE_NOTE}
              {coverage.truncated ? " This project has more code than it reads, so there may be others." : ""}
            </span>
          </div>
          {readOnly ? null : (
            <button type="button" className="btn primary" disabled={busy} onClick={() => void start()}>
              {busy ? "Starting…" : coverage.hasProvider ? ADD_MISSING : SHOW_MODELS_TITLE}
            </button>
          )}
        </div>
        {readOnly ? null : <span className="muted small">{CHANGE_NOTE}</span>}
        {failed ? (
          <p className="error" role="alert">
            {failed}
          </p>
        ) : null}
        <details>
          <summary>
            What it found ({places} {places === 1 ? "place" : "places"} in the code)
          </summary>
          <div className="notice-list">
            {coverage.missing.map((g) => (
              <div key={g.area}>
                <span className="label">{g.area}</span>
                <ul>
                  {g.builders.map((b) => (
                    <li key={`${b.path}|${b.symbol}`}>
                      {b.name}
                      {b.models > 1 ? ` (about ${b.models} variants)` : ""}{" "}
                      <span className="mono muted" title={`${b.path}:${b.line}`}>
                        {b.symbol}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </details>
      </section>
    </>
  );
}

/** "3 models couldn't be exported", with each one's reason. */
export function ExportFailures({ failures }: { failures: ModelExportFailure[] }): ReactElement | null {
  if (failures.length === 0) return null;
  const n = failures.length;
  return (
    <details className="coverage failures" data-testid="export-failures">
      <summary>
        {n} {n === 1 ? "model" : "models"} couldn't be exported. The rest are here.
      </summary>
      <ul className="notice-list">
        {failures.map((f, i) => (
          <li key={i}>
            <b>{f.key}</b> <span className="muted">{f.reason}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
