// @vitest-environment jsdom
// The real CodeMirror editor, mounted in jsdom: typing reports changes, read-only blocks them, errors become markers.
import { act, cleanup, render } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { Text } from "@codemirror/state";
import { forEachDiagnostic } from "@codemirror/lint";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import CodeEditor, { languageFor, toDiagnostics } from "./CodeEditor";
import type { CodeEditorProps } from "./editorTypes";

beforeAll(() => {
  // jsdom has no layout; CodeMirror measures ranges for scrolling and the cursor.
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
});
afterEach(() => cleanup());

const DOC = "using UnityEngine;\npublic class Frog {\n  void Hop() { }\n}\n";

const props = (over: Partial<CodeEditorProps> = {}): CodeEditorProps => ({
  path: "Assets/Frog.cs",
  text: DOC,
  language: "csharp",
  readOnly: false,
  errors: [],
  focus: null,
  onChange: vi.fn(),
  ...over,
});

const viewOf = (el: HTMLElement): EditorView => EditorView.findFromDOM(el.querySelector(".cm-editor") as HTMLElement)!;

describe("CodeEditor helpers", () => {
  it("maps errors to line diagnostics, clamping lines and columns", () => {
    const doc = Text.of(DOC.split("\n"));
    const d = toDiagnostics(doc, [{ line: 3, column: 3, message: "bad" }, { line: 99, message: "past the end" }, { message: "no line" }]);
    expect(d).toHaveLength(2);
    expect(d[0]).toMatchObject({ from: doc.line(3).from + 2, to: doc.line(3).to, severity: "error", message: "bad" });
    expect(d[1]!.from).toBe(doc.line(doc.lines).from);
  });
  it("has a language for C#, shaders and JSON, and none for plain text", () => {
    expect(languageFor("csharp")).not.toEqual([]);
    expect(languageFor("shader")).not.toEqual([]);
    expect(languageFor("json")).not.toEqual([]);
    expect(languageFor("text")).toEqual([]);
  });
});

describe("CodeEditor", () => {
  it("shows the text and reports edits", () => {
    const onChange = vi.fn();
    const { container } = render(<CodeEditor {...props({ onChange })} />);
    const view = viewOf(container);
    expect(view.state.doc.toString()).toBe(DOC);
    expect(container.querySelector(".cm-content")!.getAttribute("aria-label")).toBe("Editing Assets/Frog.cs");
    act(() => view.dispatch({ changes: { from: 0, insert: "// hi\n" } }));
    expect(onChange).toHaveBeenCalledWith(`// hi\n${DOC}`);
  });

  it("is read-only when asked", () => {
    const { container, rerender } = render(<CodeEditor {...props({ readOnly: true })} />);
    const view = viewOf(container);
    expect(view.state.readOnly).toBe(true);
    expect(container.querySelector(".cm-content")!.getAttribute("contenteditable")).toBe("false");
    rerender(<CodeEditor {...props({ readOnly: false })} />);
    expect(view.state.readOnly).toBe(false);
  });

  it("shows compile errors as markers and jumps to a line, tinting it", () => {
    const { container, rerender } = render(<CodeEditor {...props()} />);
    const view = viewOf(container);
    rerender(<CodeEditor {...props({ errors: [{ line: 3, message: "CS1002: ; expected" }], focus: { line: 3, seq: 1 } })} />);
    const found: string[] = [];
    forEachDiagnostic(view.state, (d) => found.push(d.message));
    expect(found).toEqual(["CS1002: ; expected"]);
    expect(view.state.selection.main.head).toBe(view.state.doc.line(3).from);
    expect(container.querySelectorAll(".cm-gl-hl")).toHaveLength(1);
    expect(container.querySelector(".cm-gl-hl")!.textContent).toBe("  void Hop() { }");
  });
});
