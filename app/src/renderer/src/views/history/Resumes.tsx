// history-resumes: which of a wave's tasks were resumed (after a crash or by hand), loaded in one batched call.
import { useEffect, useState, type ReactElement } from "react";
import { formatClockTime } from "@shared/wave";
import type { WorkerResumeRecord } from "@shared/wave9";
import { resumeBadgeText, resumedTasksSentence, type WorkerResumesMap } from "@shared/wave10";
import { formatDate } from "../../lib/format";

/** Every listed worker's resumes in one call. Workers with none are absent from the map. */
export function useResumesFor(workerIds: readonly number[]): WorkerResumesMap {
  const [map, setMap] = useState<WorkerResumesMap>({});
  const key = [...new Set(workerIds)].sort((a, b) => a - b).join(",");
  useEffect(() => {
    const api = typeof window !== "undefined" ? window.greenlight : undefined;
    if (!key || !api?.workersResumesFor) {
      setMap({});
      return;
    }
    let live = true;
    api.workersResumesFor(key.split(",").map(Number)).then(
      (m) => live && setMap(m ?? {}),
      () => live && setMap({}),
    );
    return () => {
      live = false;
    };
  }, [key]);
  return map;
}

/** "Nov 20, 2026, 7:44 PM: after a crash, with a fresh Claude. Your note: …" */
export function resumeLine(r: WorkerResumeRecord): string {
  const when = `${formatDate(r.at)}, ${formatClockTime(r.at)}`;
  const how = r.afterCrash ? "after a crash" : "resumed by you";
  const fresh = r.fresh ? ", with a fresh Claude as the old session was gone" : "";
  const note = r.note ? `. Your note: ${r.note}` : "";
  return `${when}: ${how}${fresh}${note}`;
}

/** The small badge after a task's test level, with each resume in its tooltip and when opened. Nothing when there are none. */
export function ResumeBadge({ workerId, records }: { workerId: number; records: readonly WorkerResumeRecord[] | undefined }): ReactElement | null {
  if (!records?.length) return null;
  const lines = records.map(resumeLine);
  return (
    <details className="resume-badge" data-testid={`history-resumes-${workerId}`}>
      <summary className="chip warn" title={lines.join("\n")}>
        {resumeBadgeText(records)}
      </summary>
      <ul className="muted small">
        {lines.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ul>
    </details>
  );
}

/** "1 task resumed after a crash" under the wave header, or nothing. */
export function WaveResumesLine({ waveN, taskIds, map }: { waveN: number; taskIds: readonly number[]; map: WorkerResumesMap }): ReactElement | null {
  const text = resumedTasksSentence(taskIds.map((id) => map[id] ?? []));
  return text ? (
    <span className="muted small" data-testid={`history-wave-resumes-${waveN}`}>
      {text}
    </span>
  ) : null;
}
