// update-notice: status-bar chip "Update: 0.9.2". Click opens Settings; × hides it for this version only.
// update-download: Download fetches the installer (spinner + elapsed time), then "Downloaded 0.9.2" offers Install now.
import { useContext, useState, type ReactElement } from "react";
import "./settings.css";
import { createPortal } from "react-dom";
import { updateChipText } from "@shared/wave9";
import { ViewContext } from "../../shell/useView";
import { DownloadingLine, InstallConfirm } from "./InstallUpdate";
import { useUpdates } from "./useUpdates";
import { PRODUCT_NAME } from "@shared/wave14";

export function UpdateStatusChip(): ReactElement | null {
  const { state, dismiss, download, startDownload } = useUpdates();
  const view = useContext(ViewContext);
  const [confirming, setConfirming] = useState(false);
  const text = updateChipText(state);
  if (!text || !state) return null;
  const phase = download?.version === state.latest || download?.phase === "downloading" ? (download?.phase ?? "idle") : "idle";
  const openSettings = (): void => view?.setView("settings");
  return (
    <span className="chip info sb-usage sb-update" data-testid="update-chip">
      {phase === "downloading" && download ? (
        <button type="button" className="sb-update-open" title="Open Settings to see the download" onClick={openSettings}>
          <DownloadingLine d={download} />
        </button>
      ) : phase === "downloaded" ? (
        <>
          <button type="button" className="sb-update-open" title="Open Settings for Show in folder" onClick={openSettings}>
            Downloaded {state.latest}
          </button>
          <button type="button" className="sb-update-act" onClick={() => setConfirming(true)}>
            Install now
          </button>
        </>
      ) : (
        <>
          <button type="button" className="sb-update-open" title={`${PRODUCT_NAME} ${state.latest} is available. Open Settings for details.`} onClick={openSettings}>
            {text}
          </button>
          <button type="button" className="sb-update-act" title={(download?.phase === "browser" || (download?.phase === "idle" && download.version === state.latest)) && download.error ? download.error : `Download ${PRODUCT_NAME} ${state.latest}`} onClick={() => void startDownload()}>
            Download
          </button>
        </>
      )}
      {phase !== "downloading" ? (
        <button type="button" className="sb-update-x" aria-label={`Hide the ${state.latest} update notice`} title="Hide for this version" onClick={() => void dismiss()}>
          ×
        </button>
      ) : null}
      {/* Portalled out of the status bar so its button styles don't reach the dialog. */}
      {confirming ? createPortal(<InstallConfirm version={state.latest} onClose={() => setConfirming(false)} />, document.body) : null}
    </span>
  );
}
