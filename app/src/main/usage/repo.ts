// The usage tables (migration v6): run tags, deduped per-message entries and the log scan state.
import type { DatabaseSync } from "node:sqlite";
import type { UsageKind, UsageRunTag } from "@shared/wave8";
import { transaction } from "../store/db";
import type { FileState, UsageEntry } from "./logs";
import { costUsd } from "./prices";

/** An entry as read back for aggregation. */
export interface StoredEntry extends Omit<UsageEntry, "key" | "logProject"> {
  costUsd: number;
}

const KINDS: ReadonlySet<string> = new Set<UsageKind>([
  "worker",
  "quick-change",
  "planning",
  "review",
  "integrate",
  "chat",
  "explain",
  "worker-check",
  "project-setup",
  "onboarding",
]);

export function usageRepo(db: DatabaseSync) {
  const upsertEntry = db.prepare(`
    INSERT INTO usage_entries (key, session_id, ts, model, input, output, cache_write_5m, cache_write_1h, cache_read, cost_usd, log_project)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (key) DO UPDATE SET
      session_id = excluded.session_id, ts = excluded.ts, model = excluded.model, input = excluded.input,
      output = excluded.output, cache_write_5m = excluded.cache_write_5m, cache_write_1h = excluded.cache_write_1h,
      cache_read = excluded.cache_read, cost_usd = excluded.cost_usd, log_project = excluded.log_project`);
  const upsertTag = db.prepare(`
    INSERT INTO usage_runs (session_id, kind, project_id, wave_id, worker_id, chat_id, label, started_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (session_id) DO UPDATE SET label = COALESCE(excluded.label, usage_runs.label)`);

  const toTag = (r: Record<string, unknown>): UsageRunTag => {
    const t: UsageRunTag = { sessionId: String(r["session_id"]), kind: r["kind"] as UsageRunTag["kind"], startedAt: String(r["started_at"]) };
    if (r["project_id"] != null) t.projectId = String(r["project_id"]);
    if (r["wave_id"] != null) t.waveId = Number(r["wave_id"]);
    if (r["worker_id"] != null) t.workerId = Number(r["worker_id"]);
    if (r["chat_id"] != null) {
      const c = String(r["chat_id"]);
      t.chatKey = c;
      if (/^\d+$/.test(c)) t.chatId = Number(c);
    }
    if (r["label"] != null) t.label = String(r["label"]);
    return t;
  };
  const toEntry = (r: Record<string, unknown>): StoredEntry => ({
    sessionId: String(r["session_id"]),
    ts: String(r["ts"]),
    model: String(r["model"]),
    input: Number(r["input"]),
    output: Number(r["output"]),
    cacheWrite5m: Number(r["cache_write_5m"]),
    cacheWrite1h: Number(r["cache_write_1h"]),
    cacheRead: Number(r["cache_read"]),
    costUsd: Number(r["cost_usd"]),
  });
  const ENTRY_COLS = "session_id, ts, model, input, output, cache_write_5m, cache_write_1h, cache_read, cost_usd";

  return {
    /** Stores a tag. A resumed session keeps its first tag (only the label is refreshed). */
    saveTag(t: UsageRunTag): void {
      if (!t.sessionId || !KINDS.has(t.kind)) return;
      const chat = t.chatKey ?? (t.chatId !== undefined ? String(t.chatId) : null);
      upsertTag.run(t.sessionId, t.kind, t.projectId ?? null, t.waveId ?? null, t.workerId ?? null, chat, t.label ?? null, t.startedAt);
    },
    tags(): UsageRunTag[] {
      return (db.prepare("SELECT * FROM usage_runs").all() as Record<string, unknown>[]).map(toTag);
    },
    /** One wave's tags and their entries (oldest first), without reading everyone else's. */
    forWave(projectId: string, waveN: number): { tags: UsageRunTag[]; entries: StoredEntry[] } {
      const tags = (db.prepare("SELECT * FROM usage_runs WHERE project_id = ? AND wave_id = ?").all(projectId, waveN) as Record<string, unknown>[]).map(toTag);
      const entries = db
        .prepare(`SELECT ${ENTRY_COLS} FROM usage_entries WHERE session_id IN (SELECT session_id FROM usage_runs WHERE project_id = ? AND wave_id = ?) ORDER BY ts`)
        .all(projectId, waveN) as Record<string, unknown>[];
      return { tags, entries: entries.map(toEntry) };
    },
    hasTag(sessionId: string): boolean {
      return db.prepare("SELECT 1 FROM usage_runs WHERE session_id = ?").get(sessionId) !== undefined;
    },
    /** Upserts entries (last values seen win, so a message logged over several lines counts once). */
    saveEntries(entries: readonly UsageEntry[]): void {
      if (entries.length === 0) return;
      transaction(db, () => {
        for (const e of entries) {
          upsertEntry.run(e.key, e.sessionId, e.ts, e.model, e.input, e.output, e.cacheWrite5m, e.cacheWrite1h, e.cacheRead, costUsd(e.model, e), e.logProject);
        }
      });
    },
    /** Entries with `ts >= since` (all when undefined), oldest first. */
    entries(since?: string): StoredEntry[] {
      const sql = `SELECT ${ENTRY_COLS} FROM usage_entries ${since ? "WHERE ts >= ?" : ""} ORDER BY ts`;
      return ((since ? db.prepare(sql).all(since) : db.prepare(sql).all()) as Record<string, unknown>[]).map(toEntry);
    },
    entryCount(): number {
      return Number((db.prepare("SELECT COUNT(*) AS n FROM usage_entries").get() as { n: number }).n);
    },
    fileState(path: string): FileState | undefined {
      const r = db.prepare("SELECT size, mtime_ms, offset FROM usage_files WHERE path = ?").get(path) as Record<string, number> | undefined;
      return r ? { size: Number(r["size"]), mtimeMs: Number(r["mtime_ms"]), offset: Number(r["offset"]) } : undefined;
    },
    saveFileState(path: string, s: FileState): void {
      db.prepare(
        "INSERT INTO usage_files (path, size, mtime_ms, offset) VALUES (?, ?, ?, ?) ON CONFLICT (path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms, offset = excluded.offset",
      ).run(path, s.size, s.mtimeMs, s.offset);
    },
    /** Forgets the scan state so the next scan re-reads every file (entries are upserted, so nothing doubles). */
    resetFiles(): void {
      db.exec("DELETE FROM usage_files");
    },
  };
}

export type UsageRepo = ReturnType<typeof usageRepo>;
