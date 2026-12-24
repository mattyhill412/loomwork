// update-notice: Settings "Updates" card.
// update-download: Download fetches the installer with the user's GitHub CLI (or opens the release page without it),
// then offers Install now / Show in folder / Later. Nothing downloads or installs without a click.
import { useState, type ReactElement } from "react";
import "./settings.css";
import { DownloadingLine, formatMb, InstallConfirm } from "./InstallUpdate";
import { formatChecked, useUpdates } from "./useUpdates";
import { UPDATES_REPO_URL } from "@shared/wave9"; // github-repo-share
import { PRODUCT_NAME } from "@shared/wave14";
import { useIsMac } from "../../lib/platform";

/** github-repo-share: owner/repo of the repo Greenlight updates come from. */
export const UPDATE_REPO_SLUG = /github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/.exec(UPDATES_REPO_URL)?.[1] ?? UPDATES_REPO_URL;

export function UpdatesCard(): ReactElement {
  const { state, check, openRelease, download, startDownload, showDownloaded } = useUpdates();
  const mac = useIsMac();
  const [later, setLater] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const latest = state?.latest ? state.latest : state?.error ? "Unknown" : state?.checkedAt ? "No releases yet" : "Not checked yet";
  const canUpdate = !!state?.available && !state.error;
  const phase = canUpdate ? (download?.phase ?? "idle") : "idle";
  const downloaded = phase === "downloaded" && download?.version === state?.latest;
  // Idle with a note: this release has no Mac download (yet). Not a failure.
  const note = phase === "failed" || phase === "browser" || (phase === "idle" && canUpdate && download?.version === state?.latest) ? download?.error : null;
  return (
    <div className="card" aria-labelledby="updates-card-title" data-testid="updates-card">
      <h3 id="updates-card-title">Updates</h3>
      {canUpdate ? (
        <p data-testid="updates-available">
          <strong>{PRODUCT_NAME} {state?.latest} is available.</strong> {mac ? "Download it, then drag it to Applications." : "Download the installer and run it as usual."} Your projects and settings carry over.
        </p>
      ) : null}
      <dl>
        <dt>This version</dt>
        <dd className="mono">{state?.current ?? "-"}</dd>
        <dt>Latest</dt>
        <dd className="mono" data-testid="updates-latest">
          {latest}
        </dd>
        <dt>Last checked</dt>
        <dd data-testid="updates-checked">{state?.checking ? "Checking…" : formatChecked(state?.checkedAt ?? null)}</dd>
      </dl>
      {state?.error ? (
        <p className="muted small" role="status" data-testid="updates-error">
          {state.error}
        </p>
      ) : state && state.checkedAt && !state.available ? (
        <p className="muted small">You're up to date.</p>
      ) : null}
      {phase === "downloading" && download ? <DownloadingLine d={download} /> : null}
      {downloaded ? (
        <p data-testid="updates-downloaded" role="status">
          <strong>Downloaded {download?.version}</strong> <span className="muted small">({formatMb(download?.sizeBytes ?? null)})</span>
          {later ? <span className="muted small"> Install it whenever you're ready.</span> : null}
        </p>
      ) : null}
      {note ? (
        <p className="muted small" role="status" data-testid="updates-download-note">
          {note}
        </p>
      ) : null}
      <div className="updates-actions">
        <button type="button" className="btn" disabled={!state || state.checking} onClick={() => void check()}>
          {state?.checking ? "Checking…" : "Check now"}
        </button>
        {canUpdate ? (
          <>
            <button type="button" className="btn" onClick={openRelease}>
              What's new
            </button>
            {downloaded ? (
              <>
                <button type="button" className="btn primary" onClick={() => setConfirming(true)}>
                  Install now
                </button>
                <button type="button" className="btn" onClick={showDownloaded}>
                  Show in folder
                </button>
                {!later ? (
                  <button type="button" className="btn" onClick={() => setLater(true)}>
                    Later
                  </button>
                ) : null}
              </>
            ) : (
              <button type="button" className="btn primary" disabled={phase === "downloading"} onClick={() => void startDownload()}>
                {phase === "downloading" ? "Downloading…" : phase === "failed" ? "Try again" : "Download"}
              </button>
            )}
          </>
        ) : null}
      </div>
      <p className="muted small" data-testid="updates-share">
        Share {PRODUCT_NAME}: it's open source. Friends can download it from the Releases page of <span className="mono">{UPDATE_REPO_SLUG}</span> on GitHub, where updates are published too.
      </p>
      {confirming ? <InstallConfirm version={download?.version ?? null} onClose={() => setConfirming(false)} /> : null}
    </div>
  );
}
