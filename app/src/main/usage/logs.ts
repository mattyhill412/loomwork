// Reads Claude Code's local session logs (`<config>/projects/**/*.jsonl`) for usage numbers ONLY.
// PRIVACY: from each line we keep the timestamp, session/message/request ids, model id, token counts and the log's
// project folder name. Message text, tool inputs and outputs are never copied out of the parsed line. Nothing outside
// the projects log folder is opened (never `.credentials.json` or `settings*.json`).
import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";

/** One deduped assistant message's usage. */
export interface UsageEntry {
  /** `message.id + ":" + requestId`. */
  key: string;
  sessionId: string;
  ts: string;
  model: string;
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
  /** The folder directly under `projects/` the log is in. */
  logProject: string;
}

/** `$CLAUDE_CONFIG_DIR/projects` when set, otherwise `~/.claude/projects`. */
export function claudeLogsDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const cfg = env["CLAUDE_CONFIG_DIR"]?.trim();
  return join(cfg ? cfg : join(home, ".claude"), "projects");
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** Parses one log line into a usage entry, or null (not an assistant usage line, synthetic, or malformed). */
export function parseUsageLine(line: string, logProject: string): UsageEntry | null {
  // Cheap filter first: most lines (user turns, tool results) have no usage block.
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return null;
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (!o || typeof o !== "object") return null;
  const r = o as Record<string, unknown>;
  if (r["type"] !== "assistant") return null;
  const msg = r["message"];
  if (!msg || typeof msg !== "object") return null;
  const m = msg as Record<string, unknown>;
  const usage = m["usage"];
  if (!usage || typeof usage !== "object") return null;
  const u = usage as Record<string, unknown>;
  const model = str(m["model"]);
  if (!model || model === "<synthetic>") return null;
  const sessionId = str(r["sessionId"]);
  const ts = str(r["timestamp"]);
  if (!sessionId || !ts || Number.isNaN(Date.parse(ts))) return null;
  const msgId = str(m["id"]) ?? str(r["uuid"]);
  if (!msgId) return null;
  const requestId = str(r["requestId"]) ?? "";

  let cacheWrite5m = 0;
  let cacheWrite1h = 0;
  const cc = u["cache_creation"];
  const split = cc && typeof cc === "object" ? (cc as Record<string, unknown>) : null;
  if (split && ("ephemeral_5m_input_tokens" in split || "ephemeral_1h_input_tokens" in split)) {
    cacheWrite5m = num(split["ephemeral_5m_input_tokens"]);
    cacheWrite1h = num(split["ephemeral_1h_input_tokens"]);
  } else {
    cacheWrite5m = num(u["cache_creation_input_tokens"]);
  }
  return {
    key: `${msgId}:${requestId}`,
    sessionId,
    ts: new Date(ts).toISOString(),
    model,
    input: num(u["input_tokens"]),
    output: num(u["output_tokens"]),
    cacheWrite5m,
    cacheWrite1h,
    cacheRead: num(u["cache_read_input_tokens"]),
    logProject,
  };
}

/** Every `*.jsonl` under `root`, recursively (subagent transcripts live in subfolders). Throws if `root` can't be read. */
export async function listLogFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, isRoot: boolean): Promise<void> => {
    let ents;
    try {
      ents = await readdir(dir, { withFileTypes: true });
    } catch (e) {
      if (isRoot) throw e;
      return;
    }
    for (const ent of ents) {
      const p = join(dir, ent.name);
      if (ent.isDirectory()) await walk(p, false);
      else if (ent.isFile() && ent.name.endsWith(".jsonl")) out.push(p);
    }
  };
  await walk(root, true);
  return out.sort();
}

/** The folder directly under the projects root that holds `file`. */
export function logProjectOf(root: string, file: string): string {
  const rel = relative(root, file);
  const first = rel.split(sep)[0] ?? "";
  return first === rel ? "" : first;
}

export interface FileState {
  size: number;
  mtimeMs: number;
  offset: number;
}

export interface ReadResult {
  entries: UsageEntry[];
  /** Byte offset just after the last complete line read (a partial last line is left for next time). */
  offset: number;
  size: number;
  mtimeMs: number;
}

const yieldNow = (): Promise<void> => new Promise((r) => setImmediate(r));

/**
 * Reads the complete lines appended to `file` since `prev` (all of it if new or if it shrank), streaming in chunks
 * and yielding to the event loop every `yieldEvery` lines. `onBatch` gets entries in batches so callers can store
 * them without holding a whole history in memory. Returns null when nothing changed.
 */
export async function readAppended(
  file: string,
  logProject: string,
  prev: FileState | undefined,
  onBatch: (entries: UsageEntry[]) => void,
  yieldEvery = 2000,
): Promise<{ offset: number; size: number; mtimeMs: number; count: number } | null> {
  const st = await stat(file);
  const start = prev && st.size >= prev.offset ? prev.offset : 0;
  if (prev && st.size === prev.size && st.mtimeMs === prev.mtimeMs && start === prev.offset) return null;
  if (start >= st.size) return { offset: start, size: st.size, mtimeMs: st.mtimeMs, count: 0 };

  let offset = start;
  let carry: Buffer = Buffer.alloc(0);
  let batch: UsageEntry[] = [];
  let lines = 0;
  let count = 0;
  const stream = createReadStream(file, { start, end: st.size - 1, highWaterMark: 256 * 1024 });
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    let buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    let pos = 0;
    for (;;) {
      const nl = buf.indexOf(10, pos);
      if (nl < 0) break;
      const line = buf.toString("utf8", pos, nl).trim();
      offset += nl + 1 - pos;
      pos = nl + 1;
      if (line) {
        const e = parseUsageLine(line, logProject);
        if (e) batch.push(e);
      }
      if (++lines % yieldEvery === 0) {
        if (batch.length) {
          count += batch.length;
          onBatch(batch);
          batch = [];
        }
        await yieldNow();
      }
    }
    carry = pos < buf.length ? Buffer.from(buf.subarray(pos)) : Buffer.alloc(0);
    buf = Buffer.alloc(0);
  }
  if (batch.length) {
    count += batch.length;
    onBatch(batch);
  }
  // A partial last line (no newline yet) is not consumed; it's re-read once it's complete.
  return { offset, size: st.size, mtimeMs: st.mtimeMs, count };
}
