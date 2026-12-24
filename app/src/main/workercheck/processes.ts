// Listing processes (Unity, claude) and working out what each one is for. The lister is injectable for tests.
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { realPathOf } from "../paths/realPath";

/** One row from Win32_Process, or from ps on a Mac. */
export interface RawProcess {
  pid: number;
  parentPid: number | null;
  name: string;
  commandLine: string | null;
  /** ISO time, or null when Windows didn't say. */
  startedAt: string | null;
  /** The folder it works in. Only the Mac lister fills this in. */
  cwd?: string;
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

/** Same folder? Case-insensitive on Windows, ignores trailing slashes and / vs \. Elsewhere links are resolved (/var on a Mac). */
export function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const norm = (p: string): string => {
    const windowsPath = process.platform === "win32" || /^[a-z]:/i.test(p.trim());
    if (!windowsPath) return realPathOf(p.trim());
    const r = resolve(p.trim()).replace(/[\\/]+$/, "").replace(/\//g, "\\");
    return r.toLowerCase();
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

// --- mac-core: the Mac lister. ps doesn't show the folder a process works in, so lsof adds it. ---

/** Whether a ps command line is Claude Code: the native binary, or node running the npm package. */
export function isClaudeCommand(command: string): boolean {
  const program = command.split(/\s-/)[0]!.trim(); // before the first flag
  return /(?:^|\/)claude$/.test(program) || program.includes("/@anthropic-ai/claude-code/");
}

/** The commander's own runs (its review works in the worker's folder too) ask for a JSON schema; workers' never do. */
export const isCommanderRun = (command: string): boolean => /\s--json-schema(?=[\s=]|$)/.test(command);

/** A run Loomwork starts for a worker: print mode with streamed JSON. */
export function isWorkerRun(command: string): boolean {
  return /\s(?:-p|--print)(?=\s|$)/.test(command) && /\s--output-format[ =]stream-json(?=\s|$)/.test(command) && !isCommanderRun(command);
}

/** Parses `ps` rows of pid, ppid, lstart, command, keeping only Claude's. */
export function parseClaudePs(text: string): RawProcess[] {
  const out: RawProcess[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*\S)\s*$/.exec(line);
    if (!m || !isClaudeCommand(m[4]!)) continue;
    const at = new Date(m[3]!.replace(/\s+/g, " "));
    out.push({ pid: Number(m[1]), parentPid: Number(m[2]), name: "claude", commandLine: m[4]!, startedAt: Number.isNaN(at.getTime()) ? null : at.toISOString() });
  }
  return out;
}

/** Parses `lsof -Fpn` output (a "p<pid>" line, then its "n<folder>") into pid -> folder. */
export function parseLsofCwds(text: string): Map<number, string> {
  const out = new Map<number, string>();
  let pid = 0;
  for (const line of text.split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n" && pid && line[1] === "/") out.set(pid, line.slice(1));
  }
  return out;
}

/** Runs a system tool and resolves with its output, "" if it failed. lsof exits 1 when one pid is gone but still prints the rest. */
export type ToolRunner = (file: string, args: string[]) => Promise<string>;

const runTool: ToolRunner = (file, args) =>
  new Promise((done) => {
    execFile(file, args, { timeout: 8_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } }, (_err, stdout) => done(String(stdout ?? "")));
  });

/** Every running Claude with the folder it works in. One whose folder can't be read is left out. */
export const macProcessLister =
  (run: ToolRunner = runTool): ProcessLister =>
  async () => {
    // One -o per column: in the Mac's ps, everything after "=" is the column's title.
    const found = parseClaudePs(await run("/bin/ps", ["-A", "-ww", "-o", "pid=", "-o", "ppid=", "-o", "lstart=", "-o", "command="]));
    if (found.length === 0) return [];
    const cwds = parseLsofCwds(await run("/usr/sbin/lsof", ["-a", "-d", "cwd", "-p", found.map((p) => p.pid).join(","), "-Fpn"]));
    return found.flatMap((p) => (cwds.has(p.pid) ? [{ ...p, cwd: cwds.get(p.pid)! }] : []));
  };

/** The lister for this computer. */
export const processListerFor = (platform: NodeJS.Platform): ProcessLister => (platform === "darwin" ? macProcessLister() : windowsProcessLister);
