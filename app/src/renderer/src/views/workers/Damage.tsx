// crash-scan: files a crash left empty or full of null bytes, shown before you press Resume.
import { useEffect, useState, type ReactElement } from "react";
import type { WorkerView } from "@shared/wave";
import { damagedNote, type DamagedFile } from "@shared/wave11";

/** The worker's damaged files, reloaded whenever its state changes. Empty until loaded, or when the check fails. */
export function useDamaged(workerId: number, state: string): DamagedFile[] {
  const [files, setFiles] = useState<DamagedFile[]>([]);
  useEffect(() => {
    const api = typeof window !== "undefined" ? window.greenlight : undefined;
    if (!api?.workersIntegrity) return;
    let live = true;
    api.workersIntegrity(workerId).then(
      (f) => live && setFiles(f ?? []),
      () => live && setFiles([]),
    );
    return () => {
      live = false;
    };
  }, [workerId, state]);
  return files;
}

/** "2 files damaged by the crash", with the file names, on a stopped worker's card. */
export function DamagedNote({ worker: w }: { worker: WorkerView }): ReactElement | null {
  const files = useDamaged(w.id, w.state);
  if (!files.length) return null;
  return (
    <div className="damaged-note" role="status" data-testid="damaged-note">
      <span className="chip bad">{damagedNote(files.length)}</span>
      <span className="small">Resume tells your Claude to rewrite them from scratch.</span>
      <ul className="mono small">
        {files.map((f) => (
          <li key={f.path}>
            {f.path} <span className="muted">({f.problem === "emptied" ? "now empty" : "full of null bytes"})</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One line per interrupted worker with damage, under the "stopped when Greenlight closed" banner. */
function BannerLine({ worker: w }: { worker: WorkerView }): ReactElement | null {
  const files = useDamaged(w.id, w.state);
  if (!files.length) return null;
  return (
    <li>
      {w.slug}: {damagedNote(files.length)}
    </li>
  );
}

export function BannerDamage({ workers }: { workers: WorkerView[] }): ReactElement {
  return (
    <ul className="damaged-banner small" data-testid="banner-damage">
      {workers.map((w) => (
        <BannerLine key={w.id} worker={w} />
      ))}
    </ul>
  );
}
