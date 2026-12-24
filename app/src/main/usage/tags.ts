// Greenlight's record of the Claude runs it starts, so its own use can be split by project, wave and worker.
// Spawn sites pass a `UsageTagInfo` (to runAgent via `usageTag`, or straight to `recordUsageTag`); the tag is written
// once the run's session id is known. A run that fails before init records nothing.
import type { UsageRunTag } from "@shared/wave8";

/** What a spawn site knows up front; the session id and start time are filled in when the run starts. */
export type UsageTagInfo = Omit<UsageRunTag, "sessionId" | "startedAt">;

type Sink = (tag: UsageRunTag) => void;
let sink: Sink | null = null;

/** Where tags go (the usage repo in the app). Returns a function that restores the previous sink. */
export function setUsageTagSink(next: Sink | null): () => void {
  const prev = sink;
  sink = next;
  return () => {
    sink = prev;
  };
}

/** Records a tag for `sessionId`. Never throws: usage tracking must not break a run. */
export function recordUsageTag(info: UsageTagInfo, sessionId: string | undefined, now: Date = new Date()): void {
  if (!sink || !sessionId) return;
  try {
    sink({ ...info, sessionId, startedAt: now.toISOString() });
  } catch {
    // ignore: a failed tag only means the run counts as "other".
  }
}
