// Best-effort screenshots of a built game: launch the exe windowed at 1280x720, wait for it to draw, grab its
// window a few times with PowerShell (PrintWindow through user32), then close it. Injectable so tests never run this.
import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { execCapture, killTree } from "../agents/exec";

export interface CaptureOptions {
  signal?: AbortSignal;
  /** Appends a line to the build log. */
  log: (line: string) => void;
}

/** Captures PNGs of the running game into `outDir`. Resolves with the files written (may be empty). May throw; callers treat that as "no screenshots". */
export type ScreenshotCapturer = (exePath: string, outDir: string, opts: CaptureOptions) => Promise<string[]>;

export const GAME_ARGS = ["-screen-width", "1280", "-screen-height", "720", "-screen-fullscreen", "0"];

export interface RealCapturerOptions {
  /** How long the game gets to start and draw before the first capture. */
  startupMs?: number;
  count?: number;
  intervalMs?: number;
  /** Screenshots are Windows only: elsewhere the game isn't started (default: this machine's). */
  platform?: NodeJS.Platform;
}

/** PowerShell: waits for the process's main window, then saves `Count` PNGs of it. Prints each saved path. */
export const CAPTURE_SCRIPT = String.raw`param([int]$ProcessId, [string]$OutDir, [int]$Count = 3, [int]$IntervalMs = 1500)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class GlWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
'@
$deadline = (Get-Date).AddSeconds(20)
$h = [IntPtr]::Zero
while ((Get-Date) -lt $deadline) {
  $p = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
  if (-not $p) { throw 'The game closed before a screenshot could be taken.' }
  $p.Refresh()
  if ($p.MainWindowHandle -ne [IntPtr]::Zero) { $h = $p.MainWindowHandle; break }
  Start-Sleep -Milliseconds 250
}
if ($h -eq [IntPtr]::Zero) { throw 'The game never opened a window.' }
[void][GlWin]::SetForegroundWindow($h)
for ($i = 1; $i -le $Count; $i++) {
  $r = New-Object GlWin+RECT
  [void][GlWin]::GetWindowRect($h, [ref]$r)
  $w = $r.Right - $r.Left; $ht = $r.Bottom - $r.Top
  if ($w -le 0 -or $ht -le 0) { throw 'The game window has no size.' }
  $bmp = New-Object System.Drawing.Bitmap $w, $ht
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $hdc = $g.GetHdc()
  $ok = [GlWin]::PrintWindow($h, $hdc, 2)
  $g.ReleaseHdc($hdc)
  if (-not $ok) { $g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bmp.Size) }
  $g.Dispose()
  $file = Join-Path $OutDir ('shot-{0}.png' -f $i)
  $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Output $file
  if ($i -lt $Count) { Start-Sleep -Milliseconds $IntervalMs }
}
`;

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const t = setTimeout(done, ms);
    function done(): void {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });

export function createRealCapturer(o: RealCapturerOptions = {}): ScreenshotCapturer {
  const startupMs = o.startupMs ?? 8_000;
  const count = o.count ?? 3;
  const intervalMs = o.intervalMs ?? 1_500;
  return async (exePath, outDir, { signal, log }) => {
    if ((o.platform ?? process.platform) !== "win32") return [];
    await mkdir(outDir, { recursive: true });
    const script = join(outDir, "capture.ps1");
    await writeFile(script, CAPTURE_SCRIPT, "utf8");
    const game = spawn(exePath, GAME_ARGS, { cwd: dirname(exePath), stdio: "ignore", windowsHide: false });
    const exited = new Promise<void>((r) => {
      game.on("exit", () => r());
      game.on("error", () => r());
    });
    let gone = false;
    void exited.then(() => (gone = true));
    try {
      log(`Started the game for screenshots (pid ${game.pid ?? "?"}).`);
      await sleep(startupMs, signal);
      if (signal?.aborted) return [];
      if (gone) throw new Error("The game closed by itself before a screenshot could be taken.");
      const res = await execCapture(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
          "-ProcessId", String(game.pid), "-OutDir", outDir, "-Count", String(count), "-IntervalMs", String(intervalMs)],
        { timeoutMs: 60_000 },
      );
      const shots = res.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.toLowerCase().endsWith(".png"));
      if (res.code !== 0) log(`Screenshot script: ${(res.stderr || res.error || "").trim().split(/\r?\n/)[0] ?? "failed"}`);
      return shots;
    } finally {
      if (!gone) {
        killTree(game.pid, () => game.kill());
        await Promise.race([exited, sleep(5_000)]);
      }
      await rm(script, { force: true });
    }
  };
}
