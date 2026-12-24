// update-download: the Install now confirmation, the downloading line and the downloaded offer (Settings card and chip).
import { useEffect, useState, type ReactElement } from "react";
import "./settings.css";
import { UPDATE_INSTALL_CONFIRM, type UpdateDownloadState } from "@shared/wave12";
import { Modal } from "../../shell/Modal";
import { formatElapsed, useTick } from "./useUpdates";
import { PRODUCT_NAME } from "@shared/wave14";
import { UPDATE_INSTALL_MAC_NOTE, UPDATE_OPENED_MAC_NOTE } from "@shared/wave16";
import { useIsMac } from "../../lib/platform";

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

/**
 * Asks before closing Greenlight to run the installer, with a warning when workers are running.
 * On a Mac it opens the .dmg and stays open with what to do next; the app never replaces or closes itself.
 */
export function InstallConfirm({ version, onClose }: { version: string | null; onClose: () => void }): ReactElement {
  const [running, setRunning] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState(false);
  const mac = useIsMac();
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
      if (mac) {
        setOpened(true);
        setBusy(false);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : mac ? "Couldn't open the download." : "Couldn't start the installer.");
      setBusy(false);
    }
  };
  return (
    <Modal labelledBy="update-install-title" onClose={() => !busy && onClose()}>
      <div className="modal-head">
        <h2 id="update-install-title">Install {PRODUCT_NAME} {version}?</h2>
      </div>
      <div className="modal-body" data-testid="update-install-confirm">
        <p role={opened ? "status" : undefined}>{opened ? UPDATE_OPENED_MAC_NOTE : mac ? UPDATE_INSTALL_MAC_NOTE : UPDATE_INSTALL_CONFIRM}</p>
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
          {opened ? "Close" : "Cancel"}
        </button>
        {!opened ? (
          <button type="button" className="btn primary" disabled={busy || running == null} onClick={() => void install()}>
            {mac ? (busy ? "Opening…" : "Open the download") : busy ? "Starting…" : "Close and install"}
          </button>
        ) : null}
      </div>
    </Modal>
  );
}
