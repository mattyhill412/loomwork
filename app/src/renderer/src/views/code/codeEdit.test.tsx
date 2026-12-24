// @vitest-environment jsdom
// Edit mode of the Code view. CodeMirror is swapped for a textarea (its own test is CodeEditor.test.tsx).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CodeFile, CodeTree } from "@shared/wave6";
import type { IntegrateOutcome } from "@shared/wave";
import type { ManualEdit } from "@shared/wave7";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import type { CodeEditorProps } from "./editorTypes";
import { BUSY_TIP, errorLabel, integrationProblem, testCounts } from "./editSupport";

vi.mock("./CodeEditor", () => ({
  default: (p: CodeEditorProps) => (
    <textarea
      data-testid="fake-editor"
      aria-label={`Editing ${p.path}`}
      defaultValue={p.text}
      readOnly={p.readOnly}
      data-errors={p.errors.map((e) => `${e.line}:${e.message}`).join("|")}
      data-focus={p.focus ? String(p.focus.line) : ""}
      onChange={(e) => p.onChange(e.target.value)}
    />
  ),
}));

const FROG = "Assets/_Project/Scripts/Enemies/Frog.cs";
const CRAB = "Assets/_Project/Scripts/Enemies/Crab.cs";
const NEW = "Assets/_Project/Scripts/Enemies/Toad.cs";

const TREE: CodeTree = {
  projectId: "p1",
  truncated: false,
  files: [
    { path: FROG, sizeBytes: 10, language: "csharp" },
    { path: CRAB, sizeBytes: 10, language: "csharp" },
  ],
};

const devFile = (path: string): CodeFile => ({ path, language: "csharp", text: `// dev ${path}\n`, truncated: false });
const copyFile = (path: string, text = `// copy ${path}\n`): CodeFile => ({ path, language: "csharp", text, truncated: false });

const edit = (over: Partial<ManualEdit> = {}): ManualEdit => ({
  workerId: 7,
  projectId: "p1",
  title: "Make frogs faster",
  slug: "edit-make-frogs-faster",
  branch: "task/edit-make-frogs-faster",
  worktree: "D:/wt/edit-make-frogs-faster",
  state: "editing",
  changedFiles: [],
  startedAt: "2026-11-20T10:00:00.000Z",
  ...over,
});

const summary = (passed: number, failed: number) => ({ ok: failed === 0, headline: failed ? `${failed} failed` : "All passed", errors: [], tests: { passed, failed, skipped: 0 } });

let api: MockBridge;
let emit: (m: ManualEdit) => void;

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
  api.codeTree.mockResolvedValue(TREE);
  api.codeFile.mockImplementation(async (_p: string, path: string) => devFile(path));
  api.manualEditRead.mockImplementation(async (_w: number, path: string) => copyFile(path));
  api.manualEditWrite.mockImplementation(async (_w: number, path: string) => edit({ changedFiles: [path] }));
  api.onManualEditUpdate.mockImplementation((fn: (m: ManualEdit) => void) => {
    emit = fn;
    return () => {};
  });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

const openCode = async (): Promise<void> => {
  render(<Shell initialView="code" />);
  await screen.findByTestId("code-count");
};
const openFrog = async (): Promise<void> => {
  fireEvent.click(screen.getByRole("button", { name: "Frog.cs" }));
  await waitFor(() => expect(document.querySelectorAll(".cl").length).toBeGreaterThan(0));
};
const editor = async (path = FROG): Promise<HTMLTextAreaElement> => (await screen.findByLabelText(`Editing ${path}`)) as HTMLTextAreaElement;
const button = (name: string | RegExp): HTMLButtonElement => screen.getByRole("button", { name }) as HTMLButtonElement;

/** Open the Code view, open Frog.cs and start an edit through the dialog. */
const startEditing = async (started: ManualEdit = edit()): Promise<HTMLTextAreaElement> => {
  api.manualEditStart.mockResolvedValue(started);
  await openCode();
  await openFrog();
  fireEvent.click(button("Edit"));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Start editing" }));
  return editor();
};

describe("edit helpers", () => {
  it("labels errors and explains failed integration tests plainly", () => {
    expect(errorLabel({ file: FROG, line: 12, message: "CS1002: ; expected" })).toBe(`${FROG}:12: CS1002: ; expected`);
    expect(errorLabel({ message: "Unity crashed" })).toBe("Unity crashed");
    const out: IntegrateOutcome = {
      slug: "edit-x",
      review: "",
      merged: false,
      tests: [
        { mode: "edit", summary: summary(12, 0), flaky: [], failing: [] },
        { mode: "play", summary: summary(3, 2), flaky: [], failing: ["Game.Tests.Frog.Hops", "Game.Tests.Frog.Swims"] },
      ],
    };
    expect(testCounts(out).map((t) => [t.label, t.passed, t.failed])).toEqual([
      ["EditMode", 12, 0],
      ["PlayMode", 3, 2],
    ]);
    expect(integrationProblem(out)).toBe("2 PlayMode tests failed: Hops, Swims. Your change wasn't merged.");
    expect(integrationProblem({ slug: "x", review: "", merged: false, conflicts: [FROG] })).toBe(
      "Your change clashes with newer changes on dev in 1 file: Frog.cs. Your change wasn't merged.",
    );
    expect(integrationProblem({ slug: "x", review: "", merged: false, check: { ok: false, headline: "3 compile errors", errors: [] } })).toBe(
      "The merged copy didn't compile (3 compile errors). Your change wasn't merged.",
    );
  });
});

describe("Code view edit mode", () => {
  it("Edit asks for a title (default 'Edit <file>'), starts the edit and opens the file from the edit's copy", async () => {
    api.manualEditStart.mockResolvedValue(edit({ title: "Edit Frog.cs" }));
    await openCode();
    await openFrog();
    fireEvent.click(button("Edit"));
    const dialog = screen.getByRole("dialog", { name: "Edit the code" });
    const input = within(dialog).getByRole("textbox", { name: "What are you changing?" }) as HTMLInputElement;
    expect(input.placeholder).toBe("Edit Frog.cs");
    expect(within(dialog).getByText(/its own copy of the game/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Start editing" }));
    expect(api.manualEditStart).toHaveBeenCalledWith("p1", "Edit Frog.cs");

    const ed = await editor();
    expect(api.manualEditRead).toHaveBeenCalledWith(7, FROG);
    expect(ed.value).toBe(`// copy ${FROG}\n`);
    expect(screen.queryByRole("dialog")).toBeNull();
    const bar = screen.getByRole("region", { name: "Your edit" });
    expect(within(bar).getByText("Edit Frog.cs")).toBeTruthy();
    expect(within(bar).getByText("0 files changed")).toBeTruthy();
    expect(screen.getByText("Explains the saved version on dev")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("uses the typed title", async () => {
    api.manualEditStart.mockResolvedValue(edit());
    await openCode();
    fireEvent.click(button("Edit"));
    const dialog = screen.getByRole("dialog");
    expect((within(dialog).getByRole("textbox") as HTMLInputElement).placeholder).toBe("Edit code");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "  Make frogs faster " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Start editing" }));
    expect(api.manualEditStart).toHaveBeenCalledWith("p1", "Make frogs faster");
    await screen.findByRole("region", { name: "Your edit" });
  });

  it("marks changed files in the tree (new ones too) and lists them from the bar", async () => {
    await startEditing(edit({ changedFiles: [FROG, NEW] }));
    const frog = button("Frog.cs");
    expect(frog.getAttribute("data-changed")).toBe("true");
    expect(frog.querySelector(".code-dot")).toBeTruthy();
    expect(button("Crab.cs").getAttribute("data-changed")).toBeNull();
    expect(button("Toad.cs").getAttribute("data-changed")).toBe("true");

    fireEvent.click(button("2 files changed"));
    const list = screen.getByRole("list", { name: "Files changed" });
    fireEvent.click(within(list).getByRole("button", { name: NEW }));
    await editor(NEW);
    expect(api.manualEditRead).toHaveBeenCalledWith(7, NEW);
  });

  it("autosaves after a pause in typing and shows Saved", async () => {
    const ed = await startEditing();
    vi.useFakeTimers();
    fireEvent.change(ed, { target: { value: "// faster frogs\n" } });
    expect(screen.getByTestId("code-save").textContent).toBe("Unsaved changes");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(api.manualEditWrite).not.toHaveBeenCalled();
    fireEvent.change(ed, { target: { value: "// faster frogs!\n" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(api.manualEditWrite).toHaveBeenCalledTimes(1);
    expect(api.manualEditWrite).toHaveBeenCalledWith(7, FROG, "// faster frogs!\n");
    vi.useRealTimers();
    await waitFor(() => expect(screen.getByTestId("code-save").textContent).toBe("Saved"));
    expect(screen.getByText("1 file changed")).toBeTruthy();
  });

  it("Ctrl+S saves straight away", async () => {
    const ed = await startEditing();
    fireEvent.change(ed, { target: { value: "// now\n" } });
    fireEvent.keyDown(ed, { key: "s", ctrlKey: true });
    await waitFor(() => expect(api.manualEditWrite).toHaveBeenCalledWith(7, FROG, "// now\n"));
    await waitFor(() => expect(screen.getByTestId("code-save").textContent).toBe("Saved"));
  });

  it("saves unsaved typing before switching files", async () => {
    const ed = await startEditing();
    fireEvent.change(ed, { target: { value: "// frog edit\n" } });
    fireEvent.click(button("Crab.cs"));
    await editor(CRAB);
    expect(api.manualEditWrite).toHaveBeenCalledWith(7, FROG, "// frog edit\n");
    const writeAt = api.manualEditWrite.mock.invocationCallOrder[0]!;
    const crabRead = api.manualEditRead.mock.calls.findIndex((c) => c[1] === CRAB);
    expect(writeAt).toBeLessThan(api.manualEditRead.mock.invocationCallOrder[crabRead]!);
  });

  it("reverts one file after a confirm, then reloads it from the copy", async () => {
    await startEditing(edit({ changedFiles: [FROG] }));
    api.manualEditRevert.mockResolvedValue(edit({ changedFiles: [] }));
    api.manualEditRead.mockClear();

    fireEvent.click(button("Revert file"));
    const dialog = screen.getByRole("dialog", { name: "Revert Frog.cs?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(api.manualEditRevert).not.toHaveBeenCalled();

    fireEvent.click(button("Revert file"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Revert file" }));
    await waitFor(() => expect(api.manualEditRevert).toHaveBeenCalledWith(7, FROG));
    await waitFor(() => expect(api.manualEditRead).toHaveBeenCalledWith(7, FROG));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("0 files changed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Revert file" })).toBeNull();
  });

  it("tests the change: compile ✗ with clickable errors, Test again, compile ✓, integration ✗ with counts, then merged", async () => {
    const finishes: Array<(m: ManualEdit) => void> = [];
    api.manualEditFinish.mockImplementation(() => new Promise<ManualEdit>((r) => finishes.push(r)));
    const ed = await startEditing(edit({ changedFiles: [FROG, CRAB] }));
    fireEvent.change(ed, { target: { value: "// broken\n" } });

    fireEvent.click(button("Test my changes"));
    await waitFor(() => expect(api.manualEditFinish).toHaveBeenCalledWith(7));
    expect(api.manualEditWrite).toHaveBeenCalledWith(7, FROG, "// broken\n"); // saved first
    const step = (n: number): HTMLElement => screen.getByTestId(`code-step-${n}`);
    expect(step(1).getAttribute("data-status")).toBe("running");

    // While compiling: nothing can change.
    act(() => emit(edit({ changedFiles: [FROG, CRAB], state: "compiling", stage: "Compiling your copy…" })));
    expect(within(step(1)).getByText("Compiling your copy…")).toBeTruthy();
    expect((await editor()).readOnly).toBe(true);
    expect(button("Discard edit").disabled).toBe(true);
    expect(button("Discard edit").title).toBe(BUSY_TIP);
    expect(button("Testing…").disabled).toBe(true);
    expect(button("Revert file").disabled).toBe(true);

    // 1. compile fails
    const failed = edit({
      changedFiles: [FROG, CRAB],
      state: "compile-failed",
      compile: {
        ok: false,
        headline: "2 compile errors",
        errors: [
          { file: CRAB, line: 3, column: 5, message: "CS1002: ; expected" },
          { message: "Assembly has errors" },
        ],
      },
    });
    await act(async () => finishes[0]!(failed));
    expect(step(1).getAttribute("data-status")).toBe("failed");
    expect(within(step(1)).getByText(/2 compile errors/)).toBeTruthy();
    expect(within(step(1)).getByText("Assembly has errors")).toBeTruthy();
    expect((await editor()).readOnly).toBe(false);
    expect(button("Test again").disabled).toBe(false);

    fireEvent.click(within(step(1)).getByRole("button", { name: `${CRAB}:3: CS1002: ; expected` }));
    const crab = await editor(CRAB);
    expect(api.manualEditRead).toHaveBeenCalledWith(7, CRAB);
    expect(crab.getAttribute("data-focus")).toBe("3");
    expect(crab.getAttribute("data-errors")).toBe("3:CS1002: ; expected");

    // 2. Test again: compile passes, integration fails
    fireEvent.click(button("Test again"));
    await waitFor(() => expect(finishes).toHaveLength(2));
    act(() => emit(edit({ changedFiles: [FROG, CRAB], state: "testing", stage: "Running PlayMode tests…", compile: { ok: true, headline: "Compile OK", errors: [] } })));
    expect(step(1).getAttribute("data-status")).toBe("done");
    expect(step(2).getAttribute("data-status")).toBe("running");
    expect(within(step(2)).getByText("Running PlayMode tests…")).toBeTruthy();
    expect(button("Testing…").disabled).toBe(true);

    await act(async () =>
      finishes[1]!(
        edit({
          changedFiles: [FROG, CRAB],
          state: "test-failed",
          compile: { ok: true, headline: "Compile OK", errors: [] },
          integrate: {
            slug: "edit-make-frogs-faster",
            review: "The change looks **fine**.",
            merged: false,
            heldBack: true,
            tests: [
              { mode: "edit", summary: summary(12, 0), flaky: [], failing: [] },
              { mode: "play", summary: summary(3, 2), flaky: [], failing: ["Game.Tests.FrogTests.Hops", "Game.Tests.FrogTests.Swims"] },
            ],
          },
        }),
      ),
    );
    expect(step(2).getAttribute("data-status")).toBe("failed");
    expect(screen.getByTestId("code-tests-EditMode").textContent).toBe("EditMode: 12 passed, 0 failed");
    expect(screen.getByTestId("code-tests-PlayMode").textContent).toBe("PlayMode: 3 passed, 2 failed");
    expect(within(step(2)).getByText("2 PlayMode tests failed: Hops, Swims. Your change wasn't merged.")).toBeTruthy();
    expect(within(step(2)).getByText("fine").tagName).toBe("STRONG");
    expect((await editor(CRAB)).readOnly).toBe(false);
    expect((await editor(CRAB)).getAttribute("data-errors")).toBe(""); // compile errors are gone

    // 3. Test again: merged
    api.codeTree.mockClear();
    api.codeFile.mockClear();
    fireEvent.click(button("Test again"));
    await waitFor(() => expect(finishes).toHaveLength(3));
    await act(async () => finishes[2]!(edit({ changedFiles: [FROG, CRAB], state: "merged", integrate: { slug: "x", review: "", merged: true } })));
    expect(screen.getByText("Your change is in dev. It will go out with the next release.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Your edit" })).toBeNull();
    expect(api.codeTree).toHaveBeenCalledWith("p1");
    await waitFor(() => expect(api.codeFile).toHaveBeenCalledWith("p1", CRAB));
    await waitFor(() => expect(document.querySelectorAll(".cl").length).toBeGreaterThan(0));
    expect(screen.getByText("Read-only")).toBeTruthy();
    expect(button("Frog.cs").getAttribute("data-changed")).toBeNull();
  });

  it("shows a plain error and stays editable when the test can't start", async () => {
    api.manualEditFinish.mockRejectedValue(new Error("Error invoking remote method 'manualEdit:finish': Error: A merge is already running for this project."));
    api.manualEditGet.mockResolvedValue(edit({ changedFiles: [FROG] }));
    await startEditing(edit({ changedFiles: [FROG] }));
    fireEvent.click(button("Test my changes"));
    expect((await screen.findByRole("alert")).textContent).toBe("A merge is already running for this project.");
    expect(button("Test my changes").disabled).toBe(false);
    expect((await editor()).readOnly).toBe(false);
  });

  it("merge-status: Test my changes waits while another merge runs, then comes back by itself", async () => {
    await startEditing(edit({ changedFiles: [FROG] }));
    expect(button("Test my changes").disabled).toBe(false);
    act(() => api.emitMergeStatus({ projectId: "p1", status: { running: true, workerId: 99, startedAt: new Date().toISOString() } }));
    expect(button("Test my changes").disabled).toBe(true);
    expect(button("Test my changes").title).toMatch(/^A merge is already running for this project \(started \d{1,2}:\d\d [AP]M\)\.$/);
    expect(button("Discard edit").disabled).toBe(false);
    act(() => api.emitMergeStatus({ projectId: "p1", status: { running: false } }));
    expect(button("Test my changes").disabled).toBe(false);
    expect(button("Test my changes").title).toBe("");
  });

  it("discards the edit after a confirm and goes back to dev's files", async () => {
    await startEditing(edit({ changedFiles: [FROG] }));
    fireEvent.click(button("Discard edit"));
    let dialog = screen.getByRole("dialog", { name: "Discard this edit?" });
    expect(within(dialog).getByText("Throw away all changes in this edit?")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(api.manualEditDiscard).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Your edit" })).toBeTruthy();

    fireEvent.click(button("Discard edit"));
    dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard edit" }));
    await waitFor(() => expect(api.manualEditDiscard).toHaveBeenCalledWith(7));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Your edit" })).toBeNull());
    await waitFor(() => expect(screen.getByText("Read-only")).toBeTruthy());
    expect(button("Edit")).toBeTruthy();
  });

  it("offers to continue an open edit", async () => {
    api.manualEditList.mockResolvedValue([edit({ changedFiles: [FROG] })]);
    await openCode();
    await openFrog();
    expect(api.manualEditList).toHaveBeenCalledWith("p1");
    fireEvent.click(await screen.findByRole("button", { name: "Continue your edit 'Make frogs faster'" }));
    expect(await screen.findByRole("region", { name: "Your edit" })).toBeTruthy();
    await editor();
    expect(api.manualEditRead).toHaveBeenCalledWith(7, FROG);
    expect(button("Frog.cs").getAttribute("data-changed")).toBe("true");
    expect(screen.queryByRole("button", { name: /Continue your edit/ })).toBeNull();
  });

  it("lets the user pick one of several open edits; one still testing comes back read-only", async () => {
    api.manualEditList.mockResolvedValue([
      edit({ workerId: 8, title: "Crab tweak", changedFiles: [CRAB] }),
      edit({ workerId: 7, title: "Make frogs faster", changedFiles: [FROG], state: "testing", stage: "Running EditMode tests…" }),
    ]);
    await openCode();
    await openFrog();
    expect(await screen.findByText("You have 2 edits in progress. Pick one to continue:")).toBeTruthy();
    fireEvent.click(button("Continue your edit 'Make frogs faster'"));
    const ed = await editor();
    expect(api.manualEditRead).toHaveBeenCalledWith(7, FROG);
    expect(ed.readOnly).toBe(true);
    expect(screen.getByTestId("code-step-2").getAttribute("data-status")).toBe("running");
    expect(screen.getByText("Running EditMode tests…")).toBeTruthy();
    expect(button("Discard edit").disabled).toBe(true);
    expect(button("Testing…").disabled).toBe(true);

    // The other open edit is still offered once this one is done.
    act(() => emit(edit({ workerId: 7, state: "merged", changedFiles: [FROG] })));
    expect(await screen.findByRole("button", { name: "Continue your edit 'Crab tweak'" })).toBeTruthy();
  });
});
