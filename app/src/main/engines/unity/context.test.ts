import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  BEGIN_MARKER,
  CHECK_SCRIPT,
  CHECK_SCRIPT_PATH,
  checkScriptFor,
  contextStatusOf,
  END_MARKER,
  installUnityContext,
  LEGACY_BEGIN_MARKER,
  LEGACY_CHECK_SCRIPT,
  LEGACY_CHECK_SCRIPT_PATH,
  LEGACY_END_MARKER,
  UNITY_CONTEXT_MARKDOWN,
  upsertMarkedSection,
} from "./context";

const temp = (): string => mkdtempSync(join(tmpdir(), "loomwork-unity-ctx-"));
/** process.env without either Unity override, so each test sets exactly the one it means. */
const cleanEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  delete env.LOOMWORK_UNITY_EXE;
  delete env.GREENLIGHT_UNITY_EXE;
  return env;
};

describe("context markdown", () => {
  it("covers the worker contract and Unity rules", () => {
    const md = UNITY_CONTEXT_MARKDOWN;
    for (const s of [
      ".task/BRIEF.md",
      ".task/REPORT.md",
      "**Version impact**",
      "**Commander editor steps**",
      "**Blocked**",
      "no MCP",
      "Unity Editor GUI",
      CHECK_SCRIPT_PATH,
      "CHECK OK",
      ".meta",
      "top-level folders",
      "only when the brief explicitly says so",
      "**Checkpoints:**",
      "`wip: `",
      "Your **final** commit must pass the check",
      "must not start with `wip:`",
      "Never amend or rebase",
    ]) {
      expect(md).toContain(s);
    }
  });

  it("check script is plain ASCII and mirrors compile-check.ps1", () => {
    expect(/^[\x00-\x7f]*$/.test(CHECK_SCRIPT)).toBe(true);
    expect(CHECK_SCRIPT).toContain("[IO.File]::Open($lock, 'Open', 'ReadWrite', 'None')");
    expect(CHECK_SCRIPT).toContain("-batchmode -quit -nographics -projectPath $project -logFile $log");
    expect(CHECK_SCRIPT).toContain("'error CS\\d+'");
    expect(CHECK_SCRIPT).toContain('"CHECK OK');
    expect(CHECK_SCRIPT).toContain("C:\\Program Files\\Git\\cmd;");
  });
});

describe("check script syntax", () => {
  it.skipIf(process.platform !== "win32")("parses cleanly in PowerShell", async () => {
    const dir = temp();
    await installUnityContext(dir);
    const script = join(dir, "tools", "loomwork", "check.ps1");
    const r = spawnSync(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", `$e=$null; [void][Management.Automation.Language.Parser]::ParseFile('${script}',[ref]$null,[ref]$e); $e.Count`],
      { encoding: "utf8", windowsHide: true },
    );
    expect(r.stdout.trim()).toBe("0");
  }, 20_000);

  // project-contract: LOOMWORK_UNITY_EXE, and the old GREENLIGHT_UNITY_EXE still works when it's the only one set.
  it.skipIf(process.platform !== "win32").each(["LOOMWORK_UNITY_EXE", "GREENLIGHT_UNITY_EXE"])("runs end to end against the fake Unity (OK and errors) via %s", async (envVar) => {
    const dir = temp();
    mkdirSync(join(dir, "ProjectSettings"));
    writeFileSync(join(dir, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 6000.0.1f1\n");
    await installUnityContext(dir);
    const fake = join(dir, "fake-unity.cmd");
    writeFileSync(fake, `@"${process.execPath}" "${join(__dirname, "fixtures", "fake-unity.mjs")}" %*\r\n`);
    const run = (log: string, exit: string) =>
      spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(dir, "tools", "loomwork", "check.ps1")], {
        encoding: "utf8",
        windowsHide: true,
        env: { ...cleanEnv(), [envVar]: fake, FAKE_UNITY_LOG: join(__dirname, "fixtures", log), FAKE_UNITY_EXIT: exit },
      });
    const ok = run("compile-ok.txt", "0");
    expect(ok.stdout).toContain("CHECK OK (2 warnings)");
    expect(ok.stdout).toContain("loomwork-check.log");
    expect(ok.status).toBe(0);
    const bad = run("compile-errors.txt", "1");
    expect(bad.stdout).toContain("CHECK FAILED: 3 compile errors");
    expect(bad.stdout).not.toContain("CHECK OK");
    expect(bad.status).toBe(1);
  }, 30_000);
});

describe("upsertMarkedSection", () => {
  it("creates a marked block from nothing", () => {
    expect(upsertMarkedSection(null, "hello\n")).toBe(`${BEGIN_MARKER}\nhello\n${END_MARKER}\n`);
  });

  it("appends after other content with a blank line", () => {
    expect(upsertMarkedSection("# Game\n", "x")).toBe(`# Game\n\n${BEGIN_MARKER}\nx\n${END_MARKER}\n`);
    expect(upsertMarkedSection("# Game", "x")).toBe(`# Game\n\n${BEGIN_MARKER}\nx\n${END_MARKER}\n`);
  });

  it("replaces only what is between the markers", () => {
    const doc = `before\n${BEGIN_MARKER}\nold stuff\n${END_MARKER}\nafter\n`;
    expect(upsertMarkedSection(doc, "new")).toBe(`before\n${BEGIN_MARKER}\nnew\n${END_MARKER}\nafter\n`);
  });

  it("keeps CRLF files CRLF", () => {
    const doc = `a\r\n${BEGIN_MARKER}\r\nold\r\n${END_MARKER}\r\nb\r\n`;
    expect(upsertMarkedSection(doc, "one\ntwo")).toBe(`a\r\n${BEGIN_MARKER}\r\none\r\ntwo\r\n${END_MARKER}\r\nb\r\n`);
  });

  it("refuses broken markers instead of clobbering", () => {
    expect(() => upsertMarkedSection(`${BEGIN_MARKER}\nno end`, "x")).toThrow(/broken/);
    expect(() => upsertMarkedSection(`${END_MARKER}\n${BEGIN_MARKER}`, "x")).toThrow(/broken/);
  });
});

describe("installUnityContext", () => {
  it("creates CLAUDE.md and the check script, then is idempotent", async () => {
    const dir = temp();
    expect(await installUnityContext(dir)).toEqual({ changed: ["CLAUDE.md", CHECK_SCRIPT_PATH] });
    const md = readFileSync(join(dir, "CLAUDE.md"), "utf8");
    expect(md.startsWith(BEGIN_MARKER)).toBe(true);
    expect(md).toContain("## Loomwork (Unity)");
    const script = readFileSync(join(dir, "tools", "loomwork", "check.ps1"), "utf8");
    expect(script).toContain("CHECK OK");
    expect(script.includes("\r\n")).toBe(true);

    expect(await installUnityContext(dir)).toEqual({ changed: [] });
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe(md);
  });

  it("leaves the user's content outside the markers untouched", async () => {
    const dir = temp();
    const before = "# My game\r\n\r\nHand-written rules.\r\n";
    const after = "\r\n## More notes\r\nKeep me.\r\n";
    writeFileSync(join(dir, "CLAUDE.md"), `${before}${BEGIN_MARKER}\r\nstale section\r\n${END_MARKER}${after}`);
    expect((await installUnityContext(dir)).changed).toEqual(["CLAUDE.md", CHECK_SCRIPT_PATH]);
    const md = readFileSync(join(dir, "CLAUDE.md"), "utf8");
    expect(md.startsWith(before + BEGIN_MARKER)).toBe(true);
    expect(md.endsWith(END_MARKER + after)).toBe(true);
    expect(md).not.toContain("stale section");
    expect(md).toContain("## Loomwork (Unity)");
    expect(await installUnityContext(dir)).toEqual({ changed: [] });
  });

  it("appends to an existing CLAUDE.md without markers, and rewrites a modified check script", async () => {
    const dir = temp();
    writeFileSync(join(dir, "CLAUDE.md"), "# Game\n");
    await installUnityContext(dir);
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8").startsWith(`# Game\n\n${BEGIN_MARKER}\n`)).toBe(true);
    writeFileSync(join(dir, "tools", "loomwork", "check.ps1"), "tampered");
    expect(await installUnityContext(dir)).toEqual({ changed: [CHECK_SCRIPT_PATH] });
    expect(existsSync(join(dir, "tools", "loomwork", "check.ps1"))).toBe(true);
  });
});

// project-contract (v0.9.6): projects set up by 0.9.5 under the old name keep working and update in place.
describe("the old greenlight section and tools/greenlight", () => {
  const legacyDoc = (eol = "\n") =>
    [`# My game`, ``, `Mine.`, ``, LEGACY_BEGIN_MARKER, `## Greenlight (Unity)`, `Old rules.`, LEGACY_END_MARKER, ``, `Also mine.`, ``].join(eol);
  const writeLegacyScript = (dir: string, text = LEGACY_CHECK_SCRIPT.replace(/\r?\n/g, "\r\n")): string => {
    mkdirSync(join(dir, "tools", "greenlight"), { recursive: true });
    const p = join(dir, "tools", "greenlight", "check.ps1");
    writeFileSync(p, text);
    return p;
  };

  it("the kept 0.9.5 script is exactly the one 0.9.5 wrote", () => {
    expect(createHash("sha256").update(LEGACY_CHECK_SCRIPT.replace(/\r\n/g, "\n")).digest("hex")).toBe(
      "ac9953dc93de7e3aa7cf54d35c785cf45979d27bc13995bbfb075a923d3abf0d",
    );
  });

  it("a fresh install writes the new markers, heading and tools/loomwork, never the old names", async () => {
    const dir = temp();
    expect(await installUnityContext(dir)).toEqual({ changed: ["CLAUDE.md", CHECK_SCRIPT_PATH] });
    expect(CHECK_SCRIPT_PATH).toBe("tools/loomwork/check.ps1");
    const md = readFileSync(join(dir, "CLAUDE.md"), "utf8");
    expect(md.startsWith("<!-- loomwork:begin -->\n## Loomwork (Unity)")).toBe(true);
    expect(md).toContain("<!-- loomwork:end -->");
    expect(md).toContain("tools/loomwork/check.ps1");
    expect(md).not.toMatch(/greenlight/i);
    expect(existsSync(join(dir, "tools", "greenlight"))).toBe(false);
    const script = readFileSync(join(dir, "tools", "loomwork", "check.ps1"), "utf8");
    expect(script).toContain("LOOMWORK_UNITY_EXE");
    expect(script).toContain("Logs\\loomwork-check.log");
  });

  it("an old section counts as installed but out of date (not blocking), and the new one is current", () => {
    expect(contextStatusOf(legacyDoc(), UNITY_CONTEXT_MARKDOWN)).toEqual({ installed: true, upToDate: false, legacySection: true });
    const updated = upsertMarkedSection(legacyDoc(), UNITY_CONTEXT_MARKDOWN);
    expect(contextStatusOf(updated, UNITY_CONTEXT_MARKDOWN)).toEqual({ installed: true, upToDate: true });
    expect(contextStatusOf(`${LEGACY_BEGIN_MARKER}\nno end`, UNITY_CONTEXT_MARKDOWN)).toEqual({ installed: true, upToDate: false, legacySection: true });
    expect(contextStatusOf("# nothing\n", UNITY_CONTEXT_MARKDOWN)).toEqual({ installed: false, upToDate: false });
  });

  it.each(["\n", "\r\n"])("updating replaces the old section in place: one section, outside text unchanged (eol %j)", (eol) => {
    const out = upsertMarkedSection(legacyDoc(eol), "new rules");
    expect(out).toBe([`# My game`, ``, `Mine.`, ``, BEGIN_MARKER, `new rules`, END_MARKER, ``, `Also mine.`, ``].join(eol));
    expect(out.split(BEGIN_MARKER)).toHaveLength(2);
    expect(out).not.toContain(LEGACY_BEGIN_MARKER);
  });

  it("drops an old section left beside a new one, so there is only ever one", () => {
    const doc = `top\n${BEGIN_MARKER}\nx\n${END_MARKER}\n${LEGACY_BEGIN_MARKER}\nold\n${LEGACY_END_MARKER}\nbottom\n`;
    expect(upsertMarkedSection(doc, "x")).toBe(`top\n${BEGIN_MARKER}\nx\n${END_MARKER}\nbottom\n`);
    expect(contextStatusOf(doc, "x").upToDate).toBe(false);
  });

  it("refuses broken old markers instead of clobbering", () => {
    expect(() => upsertMarkedSection(`${LEGACY_BEGIN_MARKER}\nno end`, "x")).toThrow(/broken/);
  });

  it("install on a 0.9.5 project: updates CLAUDE.md in place and removes an untouched tools/greenlight", async () => {
    const dir = temp();
    writeFileSync(join(dir, "CLAUDE.md"), legacyDoc("\r\n"));
    writeLegacyScript(dir);
    expect(await installUnityContext(dir)).toEqual({ changed: ["CLAUDE.md", CHECK_SCRIPT_PATH, LEGACY_CHECK_SCRIPT_PATH] });
    const md = readFileSync(join(dir, "CLAUDE.md"), "utf8");
    expect(md.startsWith(`# My game\r\n\r\nMine.\r\n\r\n${BEGIN_MARKER}\r\n## Loomwork (Unity)`)).toBe(true);
    expect(md.endsWith(`${END_MARKER}\r\n\r\nAlso mine.\r\n`)).toBe(true);
    expect(md).not.toContain("Old rules.");
    expect(existsSync(join(dir, "tools", "greenlight"))).toBe(false);
    expect(existsSync(join(dir, "tools", "loomwork", "check.ps1"))).toBe(true);
    expect(await installUnityContext(dir)).toEqual({ changed: [] });
  });

  it("also removes the old script when git turned its line endings into LF", async () => {
    const dir = temp();
    writeLegacyScript(dir, LEGACY_CHECK_SCRIPT.replace(/\r\n/g, "\n"));
    expect((await installUnityContext(dir)).changed).toContain(LEGACY_CHECK_SCRIPT_PATH);
    expect(existsSync(join(dir, "tools", "greenlight"))).toBe(false);
  });

  it("keeps tools/greenlight when its script was edited, and says so", async () => {
    const dir = temp();
    const p = writeLegacyScript(dir, LEGACY_CHECK_SCRIPT + "# my tweak\r\n");
    const r = await installUnityContext(dir);
    expect(r.changed).toEqual(["CLAUDE.md", CHECK_SCRIPT_PATH]);
    expect(r.note).toMatch(/Kept tools\/greenlight\//);
    expect(readFileSync(p, "utf8")).toContain("# my tweak");
  });

  it("keeps tools/greenlight when it holds other files too", async () => {
    const dir = temp();
    writeLegacyScript(dir);
    writeFileSync(join(dir, "tools", "greenlight", "notes.txt"), "mine");
    const r = await installUnityContext(dir);
    expect(r.changed).not.toContain(LEGACY_CHECK_SCRIPT_PATH);
    expect(r.note).toMatch(/Kept/);
    expect(existsSync(join(dir, "tools", "greenlight", "check.ps1"))).toBe(true);
    expect(existsSync(join(dir, "tools", "greenlight", "notes.txt"))).toBe(true);
  });

  it("the check runs tools/loomwork/check.ps1, else falls back to tools/greenlight/check.ps1", async () => {
    const dir = temp();
    expect(checkScriptFor(dir)).toBeNull();
    writeLegacyScript(dir);
    expect(checkScriptFor(dir)).toBe(LEGACY_CHECK_SCRIPT_PATH);
    mkdirSync(join(dir, "tools", "loomwork"), { recursive: true });
    writeFileSync(join(dir, "tools", "loomwork", "check.ps1"), CHECK_SCRIPT);
    expect(checkScriptFor(dir)).toBe(CHECK_SCRIPT_PATH);
  });

  it("the new script prefers LOOMWORK_UNITY_EXE and falls back to GREENLIGHT_UNITY_EXE", () => {
    const line = CHECK_SCRIPT.split("\n").find((l) => l.startsWith("$unity = "))!;
    expect(line.indexOf("$env:LOOMWORK_UNITY_EXE")).toBeGreaterThan(-1);
    expect(line.indexOf("$env:LOOMWORK_UNITY_EXE")).toBeLessThan(line.indexOf("$env:GREENLIGHT_UNITY_EXE"));
  });

  it.skipIf(process.platform !== "win32")("an un-updated 0.9.5 project's old script still runs", () => {
    const dir = temp();
    mkdirSync(join(dir, "ProjectSettings"));
    writeFileSync(join(dir, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 6000.0.1f1\n");
    const p = writeLegacyScript(dir);
    const fake = join(dir, "fake-unity.cmd");
    writeFileSync(fake, `@"${process.execPath}" "${join(__dirname, "fixtures", "fake-unity.mjs")}" %*\r\n`);
    const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", p], {
      encoding: "utf8",
      windowsHide: true,
      env: { ...cleanEnv(), GREENLIGHT_UNITY_EXE: fake, FAKE_UNITY_LOG: join(__dirname, "fixtures", "compile-ok.txt"), FAKE_UNITY_EXIT: "0" },
    });
    expect(r.stdout).toContain("CHECK OK");
  }, 30_000);
});
