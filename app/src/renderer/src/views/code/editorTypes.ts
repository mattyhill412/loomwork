// Props of the lazily loaded CodeMirror editor. Kept apart so the view (and tests) don't pull CodeMirror in.
export interface EditorError {
  line?: number;
  column?: number;
  message: string;
}

export interface EditorFocus {
  line: number;
  /** Tints line..endLine (defaults to just `line`). */
  endLine?: number;
  /** Bumped on every request, so asking for the same line again still scrolls to it. */
  seq: number;
}

export interface CodeEditorProps {
  /** Identity of the open document. A new path (or `key`) starts a fresh editor with `text`. */
  path: string;
  /** The starting text. Later typing lives in the editor and comes back through onChange. */
  text: string;
  language: string;
  readOnly: boolean;
  /** Compile errors in this file, shown as inline markers. */
  errors: EditorError[];
  focus: EditorFocus | null;
  onChange: (text: string) => void;
}
