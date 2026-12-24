import { useCallback, useEffect, useState, type ReactElement } from "react";
import type { WorktreeRootInfo } from "@shared/ipc";
import { plainError } from "../../lib/format";
import { PRODUCT_NAME } from "@shared/wave14";
import { useIsMac } from "../../lib/platform";

/** The "worktreeRoot" setting: where new workers get their own copy of the project. */
export const WORKTREE_ROOT_SETTING = "worktreeRoot";

/** Shows and changes the folder new workers' worktrees go in. */
export function WorkerFolderCard(): ReactElement {
  const mac = useIsMac();
  const [info, setInfo] = useState<WorktreeRootInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      setInfo(await window.greenlight.worktreeRootInfo());
    } catch (e) {
      setError(plainError(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const write = async (value: string | null): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await window.greenlight.settingsSet(WORKTREE_ROOT_SETTING, value);
      await load();
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  };

  const change = async (): Promise<void> => {
    const path = await window.greenlight.pickFolder().catch(() => null);
    if (path) await write(path);
  };

  return (
    <div className="card" aria-labelledby="worker-folder-title" data-testid="worker-folder">
      <div className="card-head">
        <h3 id="worker-folder-title">Worker folder</h3>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="btn small" disabled={busy || !info} onClick={() => void change()}>
            Change…
          </button>
          <button type="button" className="btn small" disabled={busy || !info || info.isDefault} onClick={() => void write(null)}>
            Reset to default
          </button>
        </div>
      </div>
      <p className="muted small">Each worker gets its own copy of your project in this folder.</p>
      <dl>
        <dt>Folder</dt>
        <dd className="mono" data-testid="worker-folder-current">
          {info ? info.current : "Loading"}
          {info?.isDefault ? <> <span className="chip idle">Default</span></> : null}
        </dd>
        {info && !info.isDefault ? (
          <>
            <dt>Default</dt>
            <dd className="mono">{info.defaultPath}</dd>
          </>
        ) : null}
      </dl>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <p className="muted small">
        {mac ? null : "Short paths work best for Unity (long paths can break builds). "}Changes apply to new workers after you restart {PRODUCT_NAME}.
      </p>
    </div>
  );
}
