// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CodeExplanation, CodeFile, CodeTree } from "@shared/wave6";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { highlightLines, splitHtmlLines } from "./highlight";
import { openCodeFile } from "./openCode";
import { filterFiles, fuzzyMatch, groupByFolder } from "./tree";

let api: MockBridge;

const TREE: CodeTree = {
  projectId: "p1",
  truncated: false,
  files: [
    { path: "README.md", sizeBytes: 10, language: "markdown" },
    { path: "Assets/Plugins/Tween.cs", sizeBytes: 10, language: "csharp" },
    { path: "Assets/_Project/Shaders/Water.shader", sizeBytes: 10, language: "shader" },
    { path: "Assets/_Project/Scripts/Enemies/Frog.cs", sizeBytes: 10, language: "csharp" },
    { path: "Assets/_Project/Scripts/Enemies/Crab.cs", sizeBytes: 10, language: "csharp" },
    { path: "Assets/_Project/Scripts/Player/PlayerController.cs", sizeBytes: 10, language: "csharp" },
  ],
};

const FROG = [
  "using UnityEngine;",
  "",
  "/* Hops",
  "   around */",
  "public class Frog : MonoBehaviour {",
  '  string name = "Ribbit";',
  "  void Update() { Hop(3); }",
  "}",
  "",
].join("\n");

const frogFile = (over: Partial<CodeFile> = {}): CodeFile => ({
  path: "Assets/_Project/Scripts/Enemies/Frog.cs",
  language: "csharp",
  text: FROG,
  truncated: false,
  ...over,
});

const EXPLAINED: CodeExplanation = {
  path: "Assets/_Project/Scripts/Enemies/Frog.cs",
  summary: "This makes the **frog** hop around.",
  highlights: [
    { startLine: 1, endLine: 1, note: "Brings in Unity." },
    { startLine: 5, endLine: 7, note: "The frog itself." },
    { startLine: 7, endLine: 7, note: "Every frame it hops." },
  ],
  cached: false,
};

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
  api.codeTree.mockResolvedValue(TREE);
  api.codeFile.mockResolvedValue(frogFile());
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => cleanup());

const openCode = async (): Promise<void> => {
  render(<Shell initialView="code" />);
  await screen.findByTestId("code-count");
};
const files = (): string[] =>
  within(screen.getByRole("complementary", { name: "Files" }))
    .queryAllByRole("button")
    .filter((b) => b.className.includes("code-file"))
    .map((b) => b.textContent ?? "");
const folders = (): string[] => [...document.querySelectorAll(".code-folder-name")].map((e) => e.textContent ?? "");

describe("code tree helpers", () => {
  it("groups by folder with feature scripts first and open", () => {
    const g = groupByFolder(TREE.files);
    expect(g.map((x) => [x.label, x.files.length, x.open])).toEqual([
      ["Enemies", 2, true],
      ["Player", 1, true],
      ["_Project/Shaders", 1, false],
      ["Plugins", 1, false],
      ["Project folder", 1, false],
    ]);
    expect(g[0]!.files.map((f) => f.path)).toEqual(["Assets/_Project/Scripts/Enemies/Crab.cs", "Assets/_Project/Scripts/Enemies/Frog.cs"]);
  });
  it("fuzzy-matches names", () => {
    expect(fuzzyMatch("plctl", "Assets/X/PlayerController.cs")).toBe(true);
    expect(fuzzyMatch("frog", "Assets/X/PlayerController.cs")).toBe(false);
    expect(fuzzyMatch("enemies/", "Assets/_Project/Scripts/Enemies/Frog.cs")).toBe(true);
    expect(fuzzyMatch("enemies", "Assets/_Project/Scripts/Enemies/Frog.cs")).toBe(false); // names only
    expect(filterFiles(TREE.files, " ").length).toBe(TREE.files.length);
  });
});

describe("highlighting", () => {
  it("keeps spans balanced across lines", () => {
    expect(splitHtmlLines('<span class="a">x\ny</span>z')).toEqual(['<span class="a">x</span>', '<span class="a">y</span>z']);
  });
  it("highlights C# per line and escapes", () => {
    const lines = highlightLines(FROG, "csharp");
    expect(lines).toHaveLength(8);
    expect(lines[0]).toContain('class="hljs-keyword"');
    expect(lines[3]).toContain("hljs-comment"); // the block comment's second line
    expect(highlightLines("a < b\n", "text")).toEqual(["a &lt; b"]);
  });
  it("is fast enough for a 3k-line file", () => {
    const big = Array.from({ length: 3000 }, (_, i) => `    var x${i} = Mathf.Max(${i}, 2); // note ${i}`).join("\n");
    const t = performance.now();
    expect(highlightLines(big, "csharp")).toHaveLength(3000);
    expect(performance.now() - t).toBeLessThan(2000);
  });
});

describe("Code view", () => {
  it("lists files by folder, with counts, and filters by name", async () => {
    await openCode();
    expect(api.codeTree).toHaveBeenCalledWith("p1");
    expect(screen.getByTestId("code-count").textContent).toBe("6 files");
    expect(folders()).toEqual(["Enemies", "Player", "_Project/Shaders", "Plugins", "Project folder"]);
    expect(files()).toEqual(["Crab.cs", "Frog.cs", "PlayerController.cs"]); // only feature folders start open

    fireEvent.click(screen.getByRole("button", { name: /Plugins/ }));
    expect(files()).toContain("Tween.cs");

    fireEvent.change(screen.getByRole("searchbox", { name: "Find a file" }), { target: { value: "wtr" } });
    expect(screen.getByTestId("code-count").textContent).toBe("1 of 6 files");
    expect(files()).toEqual(["Water.shader"]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a file" }), { target: { value: "zzz" } });
    expect(screen.getByText("No file names match.")).toBeTruthy();
  });

  it("opens a file with line numbers and highlighting", async () => {
    await openCode();
    fireEvent.click(screen.getByRole("button", { name: "Frog.cs" }));
    await waitFor(() => expect(document.querySelectorAll(".cl")).toHaveLength(8));
    expect(api.codeFile).toHaveBeenCalledWith("p1", "Assets/_Project/Scripts/Enemies/Frog.cs");
    expect(document.querySelector(".code-path")!.textContent).toBe("Assets/_Project/Scripts/Enemies/Frog.cs");
    const row6 = document.querySelector('.cl[data-ln="6"]')!;
    expect(row6.querySelector(".ln")!.textContent).toBe("6");
    expect(row6.querySelector(".hljs-string")!.textContent).toBe('"Ribbit"');
    expect(document.querySelectorAll(".code-lines .hljs-keyword").length).toBeGreaterThan(2);
    expect(screen.getByRole("button", { name: "Frog.cs" }).getAttribute("aria-current")).toBe("true");
  });

  it("explains: loading, then the summary and highlights; a highlight scrolls and tints", async () => {
    let resolve!: (e: CodeExplanation) => void;
    api.codeExplain.mockImplementation(() => new Promise((r) => (resolve = r)));
    await openCode();
    fireEvent.click(screen.getByRole("button", { name: "Frog.cs" }));
    await waitFor(() => expect(document.querySelectorAll(".cl")).toHaveLength(8));
    expect(screen.getByText("Uses your Claude")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Explain" }));
    expect(api.codeExplain).toHaveBeenCalledWith("p1", "Assets/_Project/Scripts/Enemies/Frog.cs");
    expect((screen.getByRole("button", { name: "Explaining…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("reading Frog.cs");

    await act(async () => resolve(EXPLAINED));
    const panel = screen.getByTestId("code-explanation");
    expect(within(panel).getByText("frog").tagName).toBe("STRONG");
    expect(within(panel).queryByText("Explained earlier")).toBeNull();
    expect(within(panel).getAllByRole("listitem")).toHaveLength(3);
    expect(document.querySelector('.cl[data-ln="5"] .mk')!.textContent).toBe("2");

    fireEvent.click(within(panel).getByRole("button", { name: "lines 5–7" }));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    const scrolled = (Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>).mock.contexts.at(-1) as Element;
    expect(scrolled.getAttribute("data-ln")).toBe("5");
    const tinted = [...document.querySelectorAll(".cl.hl")].map((r) => r.getAttribute("data-ln"));
    expect(tinted).toEqual(["5", "6", "7"]);

    fireEvent.click(screen.getByRole("button", { name: "Clear highlight" }));
    expect(document.querySelectorAll(".cl.hl")).toHaveLength(0);
  });

  it("shows a saved explanation straight away with the Explained earlier badge", async () => {
    api.codeFile.mockResolvedValue(frogFile({ explanation: { ...EXPLAINED, cached: true, explainedAt: "2026-11-19T10:00:00.000Z" } }));
    await openCode();
    fireEvent.click(screen.getByRole("button", { name: "Frog.cs" }));
    const panel = await screen.findByTestId("code-explanation");
    expect(within(panel).getByText("Explained earlier")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Explain" })).toBeNull();
    expect(api.codeExplain).not.toHaveBeenCalled();
  });

  it("shows a plain error when Claude can't explain", async () => {
    api.codeExplain.mockRejectedValue(new Error("Error invoking remote method 'code:explain': Error: Your Claude isn't signed in. Open PowerShell, run claude and sign in, then try Explain again."));
    await openCode();
    fireEvent.click(screen.getByRole("button", { name: "Frog.cs" }));
    await waitFor(() => expect(document.querySelectorAll(".cl")).toHaveLength(8));
    fireEvent.click(screen.getByRole("button", { name: "Explain" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Your Claude isn't signed in. Open PowerShell, run claude and sign in, then try Explain again.");
    expect((screen.getByRole("button", { name: "Explain" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("opens a file asked for from elsewhere", async () => {
    await openCode();
    const setView = vi.fn();
    act(() => openCodeFile("Assets/_Project/Scripts/Enemies/Frog.cs", setView));
    expect(setView).toHaveBeenCalledWith("code");
    await waitFor(() => expect(document.querySelectorAll(".cl")).toHaveLength(8));
    expect(api.codeFile).toHaveBeenCalledWith("p1", "Assets/_Project/Scripts/Enemies/Frog.cs");
  });
});
