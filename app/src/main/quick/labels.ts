// How quick changes and manual edits are named in the workers table and in dev's history, so the commander's
// merge commit and the Release notes read "Merge task/edit-frog-colour (quick change: Make the frog boss greener)".
// Pure: imported by main/commander and main/release.

export type QuickKind = "quick change" | "manual edit";

const WHY_PREFIX: Record<QuickKind, string> = { "quick change": "Quick change: ", "manual edit": "Manual edit: " };

/** The workers row's `why` (the bump reason) for a quick change or manual edit. */
export const quickWhy = (kind: QuickKind, title: string): string => `${WHY_PREFIX[kind]}${title.trim()}`;

/** The kind and title back from a `why`, or null for an ordinary worker. */
export function parseQuickWhy(why: string | null | undefined): { kind: QuickKind; title: string } | null {
  if (!why) return null;
  for (const kind of Object.keys(WHY_PREFIX) as QuickKind[]) {
    if (why.startsWith(WHY_PREFIX[kind])) {
      const title = why.slice(WHY_PREFIX[kind].length).trim();
      if (title) return { kind, title: oneLine(title) };
    }
  }
  return null;
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The merge commit subject for a worker: wave-less quick changes and manual edits say what they were. */
export function mergeMessageFor(branch: string, w: { waveN: number | null; why: string | null }): string {
  const q = w.waveN === null ? parseQuickWhy(w.why) : null;
  return q ? `Merge ${branch} (${q.kind}: ${q.title})` : `Merge ${branch}`;
}

const MERGE_RE = /^Merge (task\/\S+) \((quick change|manual edit): (.+)\)$/;

/** Reads a quick change's merge commit subject back, or null for anything else. */
export function parseQuickMerge(subject: string): { branch: string; kind: QuickKind; title: string } | null {
  const m = MERGE_RE.exec(subject.trim());
  return m ? { branch: m[1], kind: m[2] as QuickKind, title: m[3] } : null;
}
