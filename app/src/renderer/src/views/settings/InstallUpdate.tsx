// update-download: the Install now confirmation, the downloading line and the downloaded offer (Settings card and chip).
import { useEffect, useState, type ReactElement } from "react";
import "./settings.css";
import { UPDATE_INSTALL_CONFIRM, type UpdateDownloadState } from "@shared/wave12";
import { Modal } from "../../shell/Modal";
import { formatElapsed, useTick } from "./useUpdates";
import { PRODUCT_NAME } from "@shared/wave14";

/** "88 MB". */
export const formatMb = (bytes: number | null): string => (bytes == null ? "" : `${Math.round(bytes / 1024 / 1024)} MB`);

export function workersWarning(n: number): string | null {
  if (n <= 0) return null;
  return n === 1 ? `1 worker is running now. It will stop when ${PRODUCT_NAME} closes.` : `${n} workers are running now. They will stop when ${PRODUCT_NAME} closes.`;
}

/** Spinner + "Downloading 0.9.5… 0:12" (gh prints no progress, so it's elapsed time). */
export function DownloadingLine({ d }: { d: UpdateDownloadState }): ReactElement {
  const now = useTick(true);
  return (
    <span className="update-downloading" role="status" data-testid="update-downloading">
      <span className="code-spinner update-spinner" aria-hidden="true" />
      Downloading {d.version}… <span className="mono">{formatElapsed(d.startedAt, now)}</span>
    </span>
  );
}

/** Asks before closing Greenlight to run the installer, with a warning when workers are running. */
export function InstallConfirm({ version, onClose }: { version: string | null; onClose: () => void }): ReactElement {
  const [running, setRunning] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    window.greenlight.updatesInstallCheck().then(
      (c) => live && setRunning(c.runningWorkers),
      () => live && setRunning(0),
    );
    return () => {
      live = false;
    };
  }, []);
  const warning = running == null ? null : workersWarning(running);
  const install = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await window.greenlight.updatesInstall();
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Couldn't start the installer.");
      setBusy(false);
    }
  };
  return (
    <Modal labelledBy="update-install-title" onClose={() => !busy && onClose()}>
      <div className="modal-head">
        <h2 id="update-install-title">Install {PRODUCT_NAME} {version}?</h2>
      </div>
      <div className="modal-body" data-testid="update-install-confirm">
        <p>{UPDATE_INSTALL_CONFIRM}</p>
        {warning ? (
          <p className="update-warning" role="alert" data-testid="update-workers-warning">
            {warning}
          </p>
        ) : null}
        {error ? (
          <p className="update-warning" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="modal-foot">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={busy || running == null} onClick={() => void install()}>
          {busy ? "Starting…" : "Close and install"}
        </button>
      </div>
    </Modal>
  );
}
