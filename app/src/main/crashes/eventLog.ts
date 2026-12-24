// crash-history: unexpected restarts from the Windows System log. Reads only event ids, times and the bugcheck code.
// Nothing here is ever sent anywhere.
import { execFile } from "node:child_process";

/** Kernel-Power 41 (rebooted without a clean shutdown), BugCheck 1001 (blue screen), EventLog 6008 (unexpected shutdown). */
export const CRASH_EVENT_IDS = [41, 1001, 6008] as const;
export const WEVTUTIL_ARGS = [
  "qe",
  "System",
  "/q:*[System[(EventID=41 or EventID=1001 or EventID=6008)]]",
  "/c:20",
  "/rd:true",
  "/f:xml",
];

export interface SystemRestartEvent {
  id: number;
  /** ISO time. */
  at: string;
  /** For 1001 only: the bugcheck code, like "0x1A". */
  bugcheck?: string;
}

/** Runs wevtutil with these args and resolves its stdout. Injected so tests never run the real one. */
export type WevtutilRunner = (args: string[]) => Promise<string>;

export const realWevtutil: WevtutilRunner = (args) =>
  new Promise((resolve, reject) => {
    execFile("wevtutil", args, { windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout)),
    );
  });

/** "0x0000001a" -> "0x1A". */
function normalizeCode(hex: string): string | undefined {
  const n = Number.parseInt(hex, 16);
  return Number.isFinite(n) ? `0x${n.toString(16).toUpperCase()}` : undefined;
}

function bugcheckOf(eventXml: string): string | undefined {
  const param1 = /<Data\s+Name=["']param1["']\s*>\s*(?:0x)?([0-9a-fA-F]+)/.exec(eventXml);
  if (param1?.[1]) return normalizeCode(param1[1]);
  const said = /bugcheck was:\s*0x([0-9a-fA-F]+)/i.exec(eventXml);
  return said?.[1] ? normalizeCode(said[1]) : undefined;
}

/** Parses wevtutil's XML into id, time and (for 1001) the bugcheck code. Everything else is dropped. */
export function parseSystemEvents(xml: string): SystemRestartEvent[] {
  const out: SystemRestartEvent[] = [];
  for (const m of xml.matchAll(/<Event[\s>][\s\S]*?<\/Event>/g)) {
    const ev = m[0];
    const idM = /<EventID(?:\s[^>]*)?>\s*(\d+)\s*<\/EventID>/.exec(ev);
    const timeM = /<TimeCreated\s+SystemTime=["']([^"']+)["']/.exec(ev);
    if (!idM?.[1] || !timeM?.[1]) continue;
    const id = Number(idM[1]);
    if (!(CRASH_EVENT_IDS as readonly number[]).includes(id)) continue;
    const t = Date.parse(timeM[1]);
    if (!Number.isFinite(t)) continue;
    const e: SystemRestartEvent = { id, at: new Date(t).toISOString() };
    if (id === 1001) {
      const code = bugcheckOf(ev);
      if (code) e.bugcheck = code;
    }
    out.push(e);
  }
  return out;
}

/** The System log's recent unexpected restarts, or null when it can't be read (not Windows, wevtutil failed or denied). */
export async function readSystemRestarts(run: WevtutilRunner, platform: string): Promise<SystemRestartEvent[] | null> {
  if (platform !== "win32") return null;
  try {
    return parseSystemEvents(await run(WEVTUTIL_ARGS));
  } catch {
    return null;
  }
}
