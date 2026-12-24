// Listing processes (Unity, claude) and working out what each one is for. The lister is injectable for tests.
import { execFile } from "node:child_process";
import { resolve } from "node:path";

/** One row from Win32_Process. */
export interface RawProcess {
  pid: number;
  parentPid: number | null;
  name: string;
  commandLine: string | null;
  /** ISO time, or null when Windows didn't say. */
  startedAt: string | null;
}

export type ProcessLister = () => Promise<RawProcess[]>;

/** Which of this worker's folders a process works in. */
export type ProcessPlace = "worktree" | "integrate" | "main" | "other";

export interface UnityProcessInfo {
  projectPath: string | null;
  logFile: string | null;
  batchmode: boolean;
  /** "PlayMode tests", "EditMode tests", "player build", "compile check", "import worker", "editor", "batch run". */
  kind: string;
}

/** Same folder? Case-insensitive on Windows, ignores trailing slashes and / vs \. */
export function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const norm = (p: string): string => {
    const r = resolve(p.trim()).replace(/[\\/]+$/, "").replace(/\//g, "\\");
    return process.platform === "win32" || /^[a-z]:/i.test(r) ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

/** Splits a Windows command line into arguments (double quotes group; good enough for Unity's). */
export function splitCommandLine(cmd: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  let has = false;
  for (const ch of cmd) {
    if (ch === '"') {
      quoted = !quoted;
      has = true;
    } else if (!quoted && /\s/.test(ch)) {
      if (has) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (has) out.push(cur);
  return out;
}

/** Reads the flags Loomwork cares about from a Unity command line. Flags are case-insensitive (-batchMode, -batchmode). */
export function parseUnityCommandLine(cmd: string): UnityProcessInfo {
  const args = splitCommandLine(cmd);
  const lower = args.map((a) => a.toLowerCase());
  const value = (flag: string): string | null => {
    const i = lower.indexOf(flag.toLowerCase());
    return i >= 0 && i + 1 < args.length && !args[i + 1]!.startsWith("-") ? args[i + 1]! : null;
  };
  const has = (flag: string): boolean => lower.includes(flag.toLowerCase());
  const batchmode = has("-batchmode");
  let kind: string;
  const name = value("-name");
  if (name && /^assetimportworker/i.test(name)) kind = "import worker";
  else if (!batchmode) kind = "editor";
  else if (has("-runTests")) {
    const platform = (value("-testPlatform") ?? "EditMode").toLowerCase();
    kind = platform === "playmode" ? "PlayMode tests" : "EditMode tests";
  } else if (has("-executeMethod")) kind = /build/i.test(value("-executeMethod") ?? "") ? "player build" : "batch run";
  else if (has("-quit")) kind = "compile check";
  else kind = "batch run";
  return { projectPath: value("-projectPath"), logFile: value("-logFile"), batchmode, kind };
}

const KIND_TEXT: Record<string, string> = {
  "PlayMode tests": "Unity PlayMode tests",
  "EditMode tests": "Unity EditMode tests",
  "player build": "Unity player build",
  "compile check": "Unity compile check",
  "import worker": "Unity import worker",
  editor: "Unity Editor",
  "batch run": "Unity batch run",
};

const PLACE_TEXT: Record<ProcessPlace, string> = {
  worktree: "in the worker's copy",
  integrate: "in the merge copy",
  main: "in your main project",
  other: "in another folder",
};

/** e.g. "Unity PlayMode tests in the merge copy". */
export const unityRole = (kind: string, place: ProcessPlace): string => `${KIND_TEXT[kind] ?? "Unity"} ${PLACE_TEXT[place]}`;

const PS_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue';",
  "Get-CimInstance Win32_Process -Filter \"Name='Unity.exe' OR Name='claude.exe'\" |",
  "ForEach-Object { [pscustomobject]@{ pid=$_.ProcessId; parentPid=$_.ParentProcessId; name=$_.Name; commandLine=$_.CommandLine;",
  "startedAt=$(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { $null }) } } |",
  "ConvertTo-Json -Compress",
].join(" ");

/** Parses the lister's JSON (one object, an array, or nothing). */
export function parseProcessJson(text: string): RawProcess[] {
  const t = text.trim();
  if (!t) return [];
  const data = JSON.parse(t) as unknown;
  const rows = Array.isArray(data) ? data : [data];
  return rows
    .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
    .map((r) => ({
      pid: Number(r["pid"]),
      parentPid: r["parentPid"] === null || r["parentPid"] === undefined ? null : Number(r["parentPid"]),
      name: String(r["name"] ?? ""),
      commandLine: typeof r["commandLine"] === "string" ? r["commandLine"] : null,
      startedAt: typeof r["startedAt"] === "string" ? r["startedAt"] : null,
    }))
    .filter((r) => Number.isInteger(r.pid) && r.pid > 0);
}

/** The real lister: PowerShell's Get-CimInstance. Resolves [] off Windows or if PowerShell fails. */
export const windowsProcessLister: ProcessLister = () =>
  new Promise((done) => {
    if (process.platform !== "win32") return done([]);
    execFile(
      "powershell.exe",
      // -EncodedCommand (UTF-16LE base64) so Windows argument quoting can't mangle the filter's quotes.
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(PS_SCRIPT, "utf16le").toString("base64")],
      { windowsHide: true, timeout: 8_000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err && !stdout) return done([]);
        try {
          done(parseProcessJson(String(stdout)));
        } catch {
          done([]);
        }
      },
    );
  });
