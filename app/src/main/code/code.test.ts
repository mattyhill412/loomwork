import { mkdirSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CodeChannels } from "@shared/wave6";
import { AgentRegistry } from "../agents/registry";
import { fakeClaude, tempDir } from "../agents/testkit";
import type { ClaudeCommand } from "../agents/exec";
import {
  createCodeService,
  EXPLAIN_TOOLS,
  languageOf,
  lineCountOf,
  normaliseRelPath,
  parseExplanation,
  readText,
  registerCodeIpc,
  resolveCodePath,
  walkCode,
  UnsafePathError,
} from "./index";

const put = (root: string, rel: string, text = "x"): void => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
};

function project(): string {
  const root = tempDir();
  put(root, "Assets/_Project/Scripts/Enemies/Frog.cs", "class Frog {}\n");
  put(root, "Assets/_Project/Scripts/Enemies/Frog.cs.meta", "guid");
  put(root, "Assets/_Project/Shaders/Water.shader", "Shader {}");
  put(root, "Assets/_Project/Shaders/Lib.hlsl", "float4 x;");
  put(root, "Assets/_Project/UI/Main.uss", ".a{}");
  put(root, "Assets/_Project/UI/Main.uxml", "<ui/>");
  put(root, "Assets/_Project/Input/Game.inputactions", "{}");
  put(root, "Assets/_Project/Game.asmdef", "{}");
  put(root, "Assets/_Project/Art/Frog.fbx", "binary");
  put(root, "Assets/_Project/Art/Frog.png", "binary");
  put(root, "Assets/Samples~/Hidden.cs", "x");
  put(root, "Assets/Plugins/obj/Gen.cs", "x");
  put(root, "Library/Cache.cs", "x");
  put(root, "Temp/T.cs", "x");
  put(root, "Logs/log.txt", "x");
  put(root, "Packages/manifest.json", "{}");
  put(root, "node_modules/a/b.json", "{}");
  put(root, ".git/config.yml", "x");
  put(root, "README.md", "# Hi");
  put(root, "ProjectSettings/ProjectVersion.txt", "x");
  put(root, "docs/plan.md", "plan");
  put(root, "ci.yml", "on: push");
  put(root, ".mcp.json", "{}");
  return root;
}

describe("code tree", () => {
  it("lists Assets code and top-level docs, skipping caches, .meta and binaries", async () => {
    const root = project();
    const { files, truncated } = await walkCode(root);
    expect(truncated).toBe(false);
    expect(files.map((f) => f.path)).toEqual([
      "Assets/_Project/Game.asmdef",
      "Assets/_Project/Input/Game.inputactions",
      "Assets/_Project/Scripts/Enemies/Frog.cs",
      "Assets/_Project/Shaders/Lib.hlsl",
      "Assets/_Project/Shaders/Water.shader",
      "Assets/_Project/UI/Main.uss",
      "Assets/_Project/UI/Main.uxml",
      "README.md",
      "ci.yml",
      "docs/plan.md",
    ]);
    const frog = files.find((f) => f.path.endsWith("Frog.cs"))!;
    expect(frog).toEqual({ path: "Assets/_Project/Scripts/Enemies/Frog.cs", sizeBytes: 14, language: "csharp" });
  });

  it("stops at the file limit and says so", async () => {
    const root = tempDir();
    for (let i = 0; i < 30; i++) put(root, `Assets/S/F${i}.cs`);
    const r = await walkCode(root, 10);
    expect(r.files).toHaveLength(10);
    expect(r.truncated).toBe(true);
  });

  it("walks ~1000 files quickly", async () => {
    const root = tempDir();
    for (let d = 0; d < 40; d++) for (let i = 0; i < 25; i++) put(root, `Assets/_Project/Scripts/F${d}/C${i}.cs`, "class C {}");
    const t = Date.now();
    const r = await walkCode(root);
    expect(r.files).toHaveLength(1000);
    expect(Date.now() - t).toBeLessThan(5000);
  });

  it("maps extensions to languages", () => {
    expect(languageOf("a/B.cs")).toBe("csharp");
    expect(languageOf("a/B.SHADER")).toBe("shader");
    expect(languageOf("a/B.hlsl")).toBe("shader");
    expect(languageOf("a/B.compute")).toBe("shader");
    expect(languageOf("a/B.uss")).toBe("css");
    expect(languageOf("a/B.uxml")).toBe("xml");
    expect(languageOf("a/B.asmdef")).toBe("json");
    expect(languageOf("a/B.inputactions")).toBe("json");
    expect(languageOf("a/B.json")).toBe("json");
    expect(languageOf("B.md")).toBe("markdown");
    expect(languageOf("B.txt")).toBe("text");
    expect(languageOf("B.yml")).toBe("yaml");
    expect(languageOf("B.yaml")).toBe("yaml");
    expect(languageOf("B.cs.meta")).toBeNull();
    expect(languageOf("B.png")).toBeNull();
    expect(languageOf(".cs")).toBeNull();
  });
});

describe("code file safety", () => {
  it("rejects escapes, absolute paths and non-code files", async () => {
    const root = project();
    for (const bad of ["../x.cs", "Assets/../../x.cs", "C:\\Windows\\x.cs", "/etc/x.cs", "\\\\server\\x.cs", "", "Assets/./a.cs", "Assets//a.cs", "Assets/_Project/Art/Frog.png", 42]) {
      await expect(resolveCodePath(root, bad)).rejects.toBeInstanceOf(UnsafePathError);
    }
    expect(normaliseRelPath("Assets\\_Project\\Game.asmdef")).toBe("Assets/_Project/Game.asmdef");
    const ok = await resolveCodePath(root, "Assets\\_Project\\Scripts\\Enemies\\Frog.cs");
    expect(ok.rel).toBe("Assets/_Project/Scripts/Enemies/Frog.cs");
    expect(ok.language).toBe("csharp");
    await expect(resolveCodePath(root, "Assets/Missing.cs")).rejects.toThrow(/isn't there/);
  });

  it("rejects links that point outside the project", async () => {
    const root = project();
    const outside = tempDir();
    put(outside, "Secret.cs", "secret");
    try {
      symlinkSync(join(outside, "Secret.cs"), join(root, "Assets", "Link.cs"));
    } catch {
      return; // no symlink rights on this machine
    }
    await expect(resolveCodePath(root, "Assets/Link.cs")).rejects.toBeInstanceOf(UnsafePathError);
  });

  it("strips a BOM and truncates big files at a whole line", async () => {
    const root = tempDir();
    writeFileSync(join(root, "bom.cs"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("class A {}\n")]));
    const a = await readText(join(root, "bom.cs"));
    expect(a.text).toBe("class A {}\n");
    expect(a.truncated).toBe(false);

    writeFileSync(join(root, "big.cs"), "line one\nline two\nline three\n");
    const b = await readText(join(root, "big.cs"), 14);
    expect(b.truncated).toBe(true);
    expect(b.text).toBe("line one\n");
    expect(b.size).toBe(29);
  });

  it("counts lines like an editor", () => {
    expect(lineCountOf("")).toBe(1);
    expect(lineCountOf("a")).toBe(1);
    expect(lineCountOf("a\nb\n")).toBe(2);
    expect(lineCountOf("a\nb")).toBe(2);
  });
});

describe("parseExplanation", () => {
  it("accepts strict JSON, a fenced reply and clamps line numbers", () => {
    const e = parseExplanation(
      '```json\n{"summary":"It moves the frog.","highlights":[{"startLine":9,"endLine":2,"note":"b"},{"startLine":-4,"endLine":0,"note":"a"},{"startLine":3,"endLine":999,"note":"c"},{"startLine":"x","note":"skip"},{"startLine":1,"endLine":1,"note":"  "}]}\n```',
      "A.cs",
      10,
    );
    expect(e.summary).toBe("It moves the frog.");
    expect(e.highlights).toEqual([
      { startLine: 1, endLine: 1, note: "a" },
      { startLine: 2, endLine: 9, note: "b" },
      { startLine: 3, endLine: 10, note: "c" },
    ]);
  });
  it("throws a plain error for anything else", () => {
    expect(() => parseExplanation("Sure! This file moves the frog.", "A.cs", 3)).toThrow(/expected shape/);
    expect(() => parseExplanation('{"summary":"","highlights":[]}', "A.cs", 3)).toThrow(/expected shape/);
    expect(() => parseExplanation('{"summary":"x"}', "A.cs", 3)).toThrow(/expected shape/);
  });
});

// ---------- explain with the fake claude ----------

const SESSION = "00000000-0000-4000-8000-00000000c0de";
function fixture(dir: string, result: string, isError = false): string {
  const lines = [
    { type: "system", subtype: "init", cwd: "<cwd>", session_id: SESSION, tools: ["Read"], mcp_servers: [], model: "claude-sonnet-5-5" },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: result }] }, session_id: SESSION },
    { type: "result", subtype: isError ? "error" : "success", is_error: isError, result, session_id: SESSION, total_cost_usd: 0.01 },
  ];
  const f = join(dir, `fx-${Math.random().toString(36).slice(2)}.jsonl`);
  writeFileSync(f, lines.map((l) => JSON.stringify(l)).join("\n"));
  return f;
}

const GOOD = JSON.stringify({
  summary: "This makes the **frog** hop.",
  highlights: [
    { startLine: 1, endLine: 2, note: "Sets up the frog." },
    { startLine: 3, endLine: 50, note: "The hop." },
    { startLine: 4, endLine: 4, note: "Lands." },
  ],
});

function rig(envs: Record<string, string>[]) {
  const root = project();
  put(root, "Assets/_Project/Scripts/Hop.cs", "a\nb\nc\nd\ne\n");
  const dir = tempDir();
  let i = 0;
  const claude = async (): Promise<ClaudeCommand> => {
    const n = i++;
    return fakeClaude({ ...envs[Math.min(n, envs.length - 1)]!, FAKE_CLAUDE_RECORD: join(dir, `record-${n}.json`) });
  };
  const registry = new AgentRegistry();
  const svc = createCodeService({
    getProject: (id) => (id === "p1" ? { path: root } : null),
    registry,
    claude,
    cacheDir: join(dir, "code-explain"),
    logsDir: join(dir, "logs"),
    now: () => new Date("2026-11-20T12:00:00Z"),
  });
  const records = () =>
    readdirSync(dir)
      .filter((f) => f.startsWith("record-"))
      .sort()
      .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as { argv: string[]; stdin: string });
  return { root, dir, svc, registry, records };
}

const flag = (argv: string[], f: string): string | undefined => {
  const i = argv.indexOf(f);
  return i >= 0 ? argv[i + 1] : undefined;
};

describe("codeExplain (fake claude)", () => {
  it("runs read-only in the project, validates, clamps and caches", async () => {
    const dir = tempDir();
    const r = rig([{ FAKE_CLAUDE_FIXTURE: fixture(dir, GOOD) }]);
    const e = await r.svc.codeExplain("p1", "Assets/_Project/Scripts/Hop.cs");
    expect(e).toEqual({
      path: "Assets/_Project/Scripts/Hop.cs",
      summary: "This makes the **frog** hop.",
      highlights: [
        { startLine: 1, endLine: 2, note: "Sets up the frog." },
        { startLine: 3, endLine: 5, note: "The hop." },
        { startLine: 4, endLine: 4, note: "Lands." },
      ],
      explainedAt: "2026-11-20T12:00:00.000Z",
      cached: false,
    });
    const [rec] = r.records();
    expect(flag(rec!.argv, "--tools")).toBe(EXPLAIN_TOOLS.join(","));
    expect(flag(rec!.argv, "--allowedTools")).toBe("Read,Grep,Glob");
    expect(flag(rec!.argv, "--permission-mode")).toBe("dontAsk");
    expect(flag(rec!.argv, "--model")).toBe("sonnet");
    expect(rec!.argv).toContain("--strict-mcp-config");
    expect(rec!.stdin).toContain("Assets/_Project/Scripts/Hop.cs");
    expect(rec!.stdin).toContain("5 lines");
    expect(r.registry.list()[0]!.cwd).toBe(r.root);

    // Second call and a file open hit the cache: no second run.
    const again = await r.svc.codeExplain("p1", "Assets\\_Project\\Scripts\\Hop.cs");
    expect(again.cached).toBe(true);
    expect(again.highlights).toEqual(e.highlights);
    const file = await r.svc.codeFile("p1", "Assets/_Project/Scripts/Hop.cs");
    expect(file.explanation?.cached).toBe(true);
    expect(file.explanation?.explainedAt).toBe("2026-11-20T12:00:00.000Z");
    expect(r.svc.runs).toBe(1);
    expect(r.records()).toHaveLength(1);
  }, 30_000);

  it("runs again once the file changes", async () => {
    const dir = tempDir();
    const r = rig([{ FAKE_CLAUDE_FIXTURE: fixture(dir, GOOD) }]);
    await r.svc.codeExplain("p1", "Assets/_Project/Scripts/Hop.cs");
    const f = join(r.root, "Assets/_Project/Scripts/Hop.cs");
    writeFileSync(f, "a\nb\nc\nd\ne\nf\n");
    utimesSync(f, new Date(), new Date(Date.now() + 5000));
    expect((await r.svc.codeFile("p1", "Assets/_Project/Scripts/Hop.cs")).explanation).toBeUndefined();
    const e = await r.svc.codeExplain("p1", "Assets/_Project/Scripts/Hop.cs");
    expect(e.cached).toBe(false);
    expect(r.svc.runs).toBe(2);
  }, 30_000);

  it("turns a non-JSON reply into a plain error and caches nothing", async () => {
    const dir = tempDir();
    const r = rig([{ FAKE_CLAUDE_FIXTURE: fixture(dir, "Sure! This file makes the frog hop.") }]);
    await expect(r.svc.codeExplain("p1", "Assets/_Project/Scripts/Hop.cs")).rejects.toThrow(/expected shape/);
    expect(readdirSync(r.dir)).not.toContain("code-explain");
  }, 30_000);

  it("says plainly when Claude isn't signed in", async () => {
    const dir = tempDir();
    const r = rig([{ FAKE_CLAUDE_FIXTURE: fixture(dir, "Not logged in · Please run /login", true), FAKE_CLAUDE_EXIT: "1" }]);
    await expect(r.svc.codeExplain("p1", "Assets/_Project/Scripts/Hop.cs")).rejects.toThrow(/isn't signed in/);
  }, 30_000);

  it("says plainly when offline", async () => {
    const dir = tempDir();
    const r = rig([{ FAKE_CLAUDE_FIXTURE: fixture(dir, "API Error: getaddrinfo ENOTFOUND api.anthropic.com", true), FAKE_CLAUDE_EXIT: "1" }]);
    await expect(r.svc.codeExplain("p1", "Assets/_Project/Scripts/Hop.cs")).rejects.toThrow(/couldn't reach the internet/);
  }, 30_000);

  it("refuses unsafe paths and unknown projects without running claude", async () => {
    const r = rig([{}]);
    await expect(r.svc.codeExplain("p1", "../outside.cs")).rejects.toBeInstanceOf(UnsafePathError);
    await expect(r.svc.codeFile("p1", "Assets/_Project/Art/Frog.png")).rejects.toBeInstanceOf(UnsafePathError);
    await expect(r.svc.codeTree("nope")).rejects.toThrow(/isn't in Loomwork/);
    expect(r.svc.runs).toBe(0);
  });

  it("serves the tree and files over IPC", async () => {
    const r = rig([{}]);
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    registerCodeIpc({ handle: (c, l) => handlers.set(c, l) }, r.svc);
    expect([...handlers.keys()].sort()).toEqual(Object.values(CodeChannels).sort());
    const tree = (await handlers.get(CodeChannels.tree)!(null, "p1")) as { files: { path: string }[] };
    expect(tree.files.some((f) => f.path === "Assets/_Project/Scripts/Hop.cs")).toBe(true);
    const file = (await handlers.get(CodeChannels.file)!(null, "p1", "Assets/_Project/Scripts/Hop.cs")) as { text: string; language: string };
    expect(file).toMatchObject({ text: "a\nb\nc\nd\ne\n", language: "csharp", truncated: false });
    expect(() => handlers.get(CodeChannels.tree)!(null, "")).toThrow();
  });
});
