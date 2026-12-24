// The Code view's editor: CodeMirror 6, loaded lazily (its own chunk) the first time the user edits.
// Everything is bundled (no remote loads) and CodeMirror only injects <style> tags, so it works under the CSP
// (style-src 'unsafe-inline'). Colours come from the same --syn-* tokens as the read-only highlighting.
import { useEffect, useRef, type ReactElement } from "react";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, HighlightStyle, indentOnInput, StreamLanguage, syntaxHighlighting, type StreamParser } from "@codemirror/language";
import { csharp, shader } from "@codemirror/legacy-modes/mode/clike";
import { css } from "@codemirror/legacy-modes/mode/css";
import { json } from "@codemirror/legacy-modes/mode/javascript";
import { xml } from "@codemirror/legacy-modes/mode/xml";
import { yaml } from "@codemirror/legacy-modes/mode/yaml";
import { lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, StateEffect, StateField, type Extension, type Text } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, type DecorationSet } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { CodeEditorProps, EditorError } from "./editorTypes";

const PARSERS: Record<string, StreamParser<unknown>> = {
  csharp: csharp as StreamParser<unknown>,
  shader: shader as StreamParser<unknown>,
  json: json as StreamParser<unknown>,
  css: css as StreamParser<unknown>,
  xml: xml as StreamParser<unknown>,
  yaml: yaml as StreamParser<unknown>,
};

/** CodeFileInfo.language → a CodeMirror language (none for Markdown and plain text). */
export function languageFor(language: string): Extension {
  const p = PARSERS[language];
  return p ? StreamLanguage.define(p) : [];
}

/** Compile errors on this file → lint diagnostics (a whole-line range when there's no column). */
export function toDiagnostics(doc: Text, errors: EditorError[]): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const e of errors) {
    if (!e.line || e.line < 1) continue;
    const line = doc.line(Math.min(e.line, doc.lines));
    const from = e.column && e.column > 0 ? Math.min(line.from + e.column - 1, line.to) : line.from;
    out.push({ from, to: Math.max(from, line.to), severity: "error", message: e.message });
  }
  return out;
}

const highlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.meta, t.atom, t.bool], color: "var(--syn-kw)" },
  { tag: [t.string, t.special(t.string), t.regexp, t.attributeValue], color: "var(--syn-str)" },
  { tag: [t.number], color: "var(--syn-num)" },
  { tag: [t.typeName, t.className, t.tagName, t.propertyName, t.attributeName, t.heading], color: "var(--syn-type)" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--syn-com)", fontStyle: "italic" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--inset)", color: "var(--fg)", fontSize: "12.5px" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.6" },
  ".cm-content": { caretColor: "var(--fg)" },
  ".cm-cursor": { borderLeftColor: "var(--fg)" },
  ".cm-gutters": { backgroundColor: "var(--inset)", color: "var(--muted)", border: "none" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "color-mix(in srgb, var(--hl) 45%, transparent)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--sel) !important" },
  ".cm-gl-hl": { backgroundColor: "var(--hl)" },
  "&.cm-focused": { outline: "none" },
  ".cm-panels": { backgroundColor: "var(--panel-2)", color: "var(--fg)" },
  ".cm-tooltip": { backgroundColor: "var(--panel)", border: "1px solid var(--line)" },
});

/** Tints a range of lines (an error the user clicked, or an Explain highlight). */
const setTint = StateEffect.define<{ from: number; to: number } | null>();
const tintField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setTint)) continue;
      if (!e.value) {
        deco = Decoration.none;
        continue;
      }
      const doc = tr.state.doc;
      const a = Math.max(1, Math.min(e.value.from, doc.lines));
      const b = Math.max(a, Math.min(e.value.to, doc.lines));
      const marks = [];
      for (let n = a; n <= b; n++) marks.push(Decoration.line({ class: "cm-gl-hl" }).range(doc.line(n).from));
      deco = Decoration.set(marks);
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export default function CodeEditor({ path, text, language, readOnly, errors, focus, onChange }: CodeEditorProps): ReactElement {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const lang = useRef(new Compartment());
  const ro = useRef(new Compartment());

  // One view per open file: a new path (or a reload of it) starts a fresh document and undo history.
  useEffect(() => {
    if (!host.current) return;
    const v = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: text,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          search({ top: true }),
          lintGutter(),
          tintField,
          syntaxHighlighting(highlightStyle),
          theme,
          lang.current.of(languageFor(language)),
          ro.current.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current(u.state.doc.toString());
          }),
          EditorView.contentAttributes.of({ "aria-label": `Editing ${path}` }),
        ],
      }),
    });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
    // `text` is only the starting document; later typing lives in the view. The parent remounts on reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => {
    view.current?.dispatch({ effects: lang.current.reconfigure(languageFor(language)) });
  }, [language]);

  useEffect(() => {
    view.current?.dispatch({ effects: ro.current.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]) });
  }, [readOnly]);

  useEffect(() => {
    const v = view.current;
    if (v) v.dispatch(setDiagnostics(v.state, toDiagnostics(v.state.doc, errors)));
  }, [errors, path]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    if (!focus) {
      v.dispatch({ effects: setTint.of(null) });
      return;
    }
    const doc = v.state.doc;
    const line = doc.line(Math.max(1, Math.min(focus.line, doc.lines)));
    v.dispatch({
      selection: { anchor: line.from },
      effects: [setTint.of({ from: focus.line, to: focus.endLine ?? focus.line }), EditorView.scrollIntoView(line.from, { y: "center" })],
    });
    if (!readOnly) v.focus();
    // focus.seq makes a second click on the same line jump again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.seq, path]);

  return <div className="code-editor" ref={host} data-testid="code-editor" />;
}
