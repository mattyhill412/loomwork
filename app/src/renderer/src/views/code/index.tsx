// Code view: the game's scripts. Files on the left, the code in the middle, and on the right a plain-English
// explanation from the user's own Claude, with numbered highlights that jump to their lines.
// Edit mode: the user changes files by hand on the edit's own copy (a manual edit), then Greenlight tests it
// (compile the copy, then the integration test-merge) and merges into dev only when everything passes.
import { useTestLevel } from "../testing"; // test-speed
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { Pane, SplitPane } from "../../shell/layout";
import { PageHeader } from "../../shell/PageHeader";
import "./code.css";
import type { CodeExplanation, CodeFile, CodeTree } from "@shared/wave6";
import type { ManualEdit, ManualEditError } from "@shared/wave7";
import { formatDate, plainError } from "../../lib/format";
import { useProjects } from "../../state/projects";
import { mergeBlockedBy, useMergeStatus } from "../../state/mergeStatus";
import { Markdown } from "../chat/Markdown";
import { ConfirmModal, EditBar, MergedCard, ResumeOffer, StartEditModal, TestStepper } from "./EditBar";
import { BUSY_TIP, compileErrors, defaultTitle, isBusy, isOpen } from "./editSupport";
import type { EditorFocus } from "./editorTypes";
import { highlightLines } from "./highlight";
import { useOpenCode } from "./openCode";
import { filterFiles, groupByFolder, nameOf } from "./tree";
import { PRODUCT_NAME } from "@shared/wave14";

// CodeMirror is only loaded the first time the user edits, in its own chunk.
const CodeEditor = lazy(() => import("./CodeEditor"));

/** How long typing pauses before the edit is saved to its copy. */
export const AUTOSAVE_MS = 800;

type Dialog = { kind: "start" } | { kind: "discard" } | { kind: "revert"; path: string } | null;
type SaveState = "idle" | "unsaved" | "saving" | "saved" | "error";

interface Draft {
  workerId: number;
  path: string;
  text: string;
  dirty: boolean;
}

/** A test has run (or is running) on this edit, so its stepper shows. */
const ranTest = (m: ManualEdit): boolean => m.state !== "editing";

type ExplainState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; error: string }
  | { kind: "done"; explanation: CodeExplanation };

const lineRange = (a: number, b: number): string => (a === b ? `Line ${a}` : `Lines ${a}–${b}`);

interface RowProps {
  ln: number;
  html: string;
  tinted: boolean;
  marker: number | null;
}

const CodeRow = memo(function CodeRow({ ln, html, tinted, marker }: RowProps): ReactElement {
  return (
    <div className={`cl${tinted ? " hl" : ""}`} data-ln={ln}>
      <span className="ln">{ln}</span>
      <span className="mk">{marker !== null ? <span>{marker}</span> : null}</span>
      <span className="tx" dangerouslySetInnerHTML={{ __html: html || " " }} />
    </div>
  );
});

function FileTree({
  tree,
  selected,
  changed,
  onOpen,
}: {
  tree: CodeTree;
  selected: string | null;
  /** Files changed in the open edit: they get a dot. */
  changed?: ReadonlySet<string>;
  onOpen: (path: string) => void;
}): ReactElement {
  const [query, setQuery] = useState("");
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const shown = useMemo(() => filterFiles(tree.files, query), [tree.files, query]);
  const groups = useMemo(() => groupByFolder(shown), [shown]);
  const filtering = query.trim() !== "";
  const total = tree.files.length;

  return (
    <aside className="code-tree" aria-label="Files">
      <input
        className="chat-search"
        type="search"
        placeholder="Find a file"
        aria-label="Find a file"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <span className="muted small" data-testid="code-count">
        {filtering ? `${shown.length} of ${total} files` : `${total} ${total === 1 ? "file" : "files"}`}
        {tree.truncated ? " (only the first ones are listed)" : ""}
      </span>
      {groups.length === 0 ? (
        <p className="muted small code-tree-empty">{total === 0 ? "No scripts or text files in this project yet." : "No file names match."}</p>
      ) : (
        <ul className="code-folders">
          {groups.map((g) => {
            const open = filtering || (toggled[g.dir] ?? g.open);
            return (
              <li key={g.dir} className="code-folder">
                <button
                  type="button"
                  className="code-folder-head"
                  aria-expanded={open}
                  title={g.dir || "The project's top folder"}
                  onClick={() => setToggled((t) => ({ ...t, [g.dir]: !open }))}
                >
                  <span className="code-caret" aria-hidden="true">
                    {open ? "▾" : "▸"}
                  </span>
                  <span className="code-folder-name">{g.label}</span>
                  <span className="code-folder-count">{g.files.length}</span>
                </button>
                {open && (
                  <ul className="code-files">
                    {g.files.map((f) => (
                      <li key={f.path}>
                        <button
                          type="button"
                          className={`code-file${f.path === selected ? " active" : ""}`}
                          aria-current={f.path === selected ? "true" : undefined}
                          title={changed?.has(f.path) ? `${f.path} (changed in this edit)` : f.path}
                          data-changed={changed?.has(f.path) ? "true" : undefined}
                          onClick={() => onOpen(f.path)}
                        >
                          {nameOf(f.path)}
                          {changed?.has(f.path) && <span className="code-dot" aria-hidden="true" />}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}

function ExplainPanel({
  file,
  state,
  active,
  editing,
  onExplain,
  onPick,
}: {
  file: CodeFile | null;
  /** In edit mode the explanation is of dev's saved version, not the edit. */
  editing?: boolean;
  state: ExplainState;
  active: number | null;
  onExplain: () => void;
  onPick: (i: number) => void;
}): ReactElement {
  return (
    <aside className="code-explain" aria-label="What does this do?">
      <div className="code-explain-head">
        <span className="label">Explain</span>
        <h3>What does this do?</h3>
        {editing && <span className="muted small">Explains the saved version on dev</span>}
        {state.kind !== "done" && (
          <div className="code-explain-go">
            <button type="button" className="btn primary" onClick={onExplain} disabled={!file || state.kind === "loading"}>
              {state.kind === "loading" ? "Explaining…" : "Explain"}
            </button>
            <span className="muted small">Uses your Claude</span>
          </div>
        )}
      </div>
      <div className="code-explain-body">
        {!file && <p className="muted">Open a file, then press Explain for a plain-English tour of it.</p>}
        {file && state.kind === "idle" && (
          <p className="muted">Your Claude reads this file (it can't change anything) and explains it in plain English, with the important lines numbered.</p>
        )}
        {state.kind === "loading" && (
          <p className="muted" role="status">
            Your Claude is reading {nameOf(file?.path ?? "")}. This usually takes under a minute.
          </p>
        )}
        {state.kind === "error" && (
          <p className="code-explain-error" role="alert">
            {state.error}
          </p>
        )}
        {state.kind === "done" && (
          <div className="code-explain-result" data-testid="code-explanation">
            {state.explanation.cached && (
              <span className="chip plain idle" title={state.explanation.explainedAt ? `Explained on ${formatDate(state.explanation.explainedAt)}` : undefined}>
                Explained earlier
              </span>
            )}
            <Markdown text={state.explanation.summary} />
            {state.explanation.highlights.length > 0 && (
              <ol className="code-highlights">
                {state.explanation.highlights.map((h, i) => (
                  <li key={i} className={active === i ? "active" : undefined}>
                    <span className="code-hl-n">{i + 1}</span>
                    <span>
                      {h.note}{" "}
                      <button type="button" className="linkish" onClick={() => onPick(i)}>
                        {lineRange(h.startLine, h.endLine).toLowerCase()}
                      </button>
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}


export default function CodeView(): ReactElement {
  const { current } = useProjects();
  const projectId = current?.id ?? null;
  const testing = useTestLevel(projectId); // test-speed: testing level for "Test my changes"
  const [tree, setTree] = useState<CodeTree | null>(null);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [file, setFile] = useState<CodeFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [explain, setExplain] = useState<ExplainState>({ kind: "idle" });
  const [active, setActive] = useState<number | null>(null);
  const linesRef = useRef<HTMLDivElement>(null);
  /** Bumped on every file open, so late replies for an earlier file are dropped. */
  const openSeq = useRef(0);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected;

  // ---- edit mode ----
  const [edit, setEdit] = useState<ManualEdit | null>(null);
  const editRef = useRef<ManualEdit | null>(null);
  const [openEdits, setOpenEdits] = useState<ManualEdit[]>([]);
  /** The latest test run of the open edit (kept after it fails, so its errors stay while the user fixes them). */
  const [run, setRun] = useState<ManualEdit | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [merged, setMerged] = useState<ManualEdit | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [focus, setFocus] = useState<EditorFocus | null>(null);
  const focusSeq = useRef(0);
  /** Bumped when the editor must start over from a freshly read file. */
  const [docKey, setDocKey] = useState(0);
  const [dialog, setDialog] = useState<Dialog>(null);
  const draft = useRef<Draft | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));

  const keep = useCallback((m: ManualEdit) => {
    editRef.current = m;
    setEdit(m);
  }, []);

  /** Saves the open file now if it has unsaved changes. Resolves false if the save failed. */
  const flush = useCallback((): Promise<boolean> => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const d = draft.current;
    if (d?.dirty) {
      d.dirty = false;
      const { workerId, path, text } = d;
      setSaveState("saving");
      chain.current = chain.current.then(() =>
        window.greenlight.manualEditWrite(workerId, path, text).then(
          (m) => {
            if (editRef.current?.workerId === m.workerId) keep(m);
            if (!draft.current?.dirty) setSaveState("saved");
            setSaveError(null);
            return true;
          },
          (e: unknown) => {
            if (draft.current === d && !d.dirty) d.dirty = true;
            setSaveState("error");
            setSaveError(plainError(e));
            return false;
          },
        ),
      );
    }
    return chain.current;
  }, [keep]);

  const loadTree = useCallback((pid: string, live: () => boolean = () => true) => {
    window.greenlight.codeTree(pid).then(
      (t) => live() && setTree(t),
      (e) => live() && setTreeError(plainError(e)),
    );
  }, []);

  useEffect(() => {
    void flush();
    draft.current = null;
    editRef.current = null;
    setEdit(null);
    setRun(null);
    setMerged(null);
    setOpenEdits([]);
    setTree(null);
    setTreeError(null);
    setSelected(null);
    setFile(null);
    setExplain({ kind: "idle" });
    if (!projectId) return;
    let live = true;
    loadTree(projectId, () => live);
    window.greenlight.manualEditList(projectId).then(
      (list) => live && setOpenEdits(list.filter((e) => isOpen(e.state))),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projectId, loadTree, flush]);

  // Unsaved typing is saved when the view closes.
  useEffect(() => () => void flush(), [flush]);

  const openFile = useCallback(
    async (path: string, at?: { line: number }): Promise<void> => {
      if (!projectId) return;
      const seq = ++openSeq.current;
      const ed = editRef.current;
      if (ed) {
        const ok = await flush();
        if (!ok || seq !== openSeq.current) return;
        // Already open in the editor: just jump to the line.
        if (at && draft.current?.path === path) {
          setFocus({ line: at.line, seq: ++focusSeq.current });
          return;
        }
      }
      setSelected(path);
      setFileError(null);
      setActive(null);
      setFocus(null);
      setExplain({ kind: "idle" });
      const read = ed ? window.greenlight.manualEditRead(ed.workerId, path) : window.greenlight.codeFile(projectId, path);
      read.then(
        (f) => {
          if (seq !== openSeq.current) return;
          setFile(f);
          if (f.explanation) setExplain({ kind: "done", explanation: f.explanation });
          if (ed) {
            draft.current = { workerId: ed.workerId, path: f.path, text: f.text, dirty: false };
            setDocKey((k) => k + 1);
            setSaveState("idle");
            setSaveError(null);
            if (at) setFocus({ line: at.line, seq: ++focusSeq.current });
            // The Explain panel explains dev's saved version, so its saved explanation comes from there.
            window.greenlight.codeFile(projectId, path).then(
              (dev) => {
                if (seq === openSeq.current && dev.explanation) setExplain({ kind: "done", explanation: dev.explanation });
              },
              () => {},
            );
          } else {
            draft.current = null;
            linesRef.current?.scrollTo?.({ top: 0 });
          }
        },
        (e: unknown) => {
          if (seq !== openSeq.current) return;
          setFile(null);
          draft.current = null;
          setFileError(plainError(e));
        },
      );
    },
    [projectId, flush],
  );
  const openPath = useCallback((path: string) => void openFile(path), [openFile]);
  useOpenCode(openPath);

  const enterEdit = (m: ManualEdit): void => {
    keep(m);
    setRun(ranTest(m) ? m : null);
    setMerged(null);
    setEditError(null);
    setSaveState("idle");
    setOpenEdits((list) => list.filter((x) => x.workerId !== m.workerId));
    draft.current = null;
    const p = selectedRef.current;
    if (p) void openFile(p);
  };

  const leaveEdit = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    draft.current = null;
    editRef.current = null;
    setEdit(null);
    setRun(null);
    setFocus(null);
    setSaveState("idle");
    if (projectId) loadTree(projectId);
    const p = selectedRef.current;
    if (p) void openFile(p);
  }, [projectId, loadTree, openFile]);

  const applyUpdate = useCallback(
    (m: ManualEdit) => {
      if (m.state === "merged") {
        setMerged(m);
        leaveEdit();
        return;
      }
      if (m.state === "discarded") {
        leaveEdit();
        return;
      }
      keep(m);
      if (ranTest(m)) setRun(m);
    },
    [keep, leaveEdit],
  );

  useEffect(
    () =>
      window.greenlight.onManualEditUpdate((m) => {
        if (editRef.current?.workerId === m.workerId) applyUpdate(m);
        else setOpenEdits((list) => list.map((x) => (x.workerId === m.workerId ? m : x)).filter((x) => isOpen(x.state)));
      }),
    [applyUpdate],
  );

  const onEditorChange = useCallback(
    (text: string) => {
      const d = draft.current;
      if (!d) return;
      d.text = text;
      d.dirty = true;
      setSaveState("unsaved");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), AUTOSAVE_MS);
    },
    [flush],
  );

  const startEdit = async (title: string): Promise<void> => {
    if (!projectId) return;
    const m = await window.greenlight.manualEditStart(projectId, title);
    setDialog(null);
    enterEdit(m);
  };

  const testChanges = async (): Promise<void> => {
    const ed = editRef.current;
    if (!ed) return;
    setEditError(null);
    if (!(await flush())) {
      setEditError("Your last change couldn't be saved, so the test didn't start. Try again.");
      return;
    }
    setFinishing(true);
    setRun({ ...ed, state: "compiling", stage: undefined, compile: undefined, integrate: undefined });
    try {
      const final = await (testing.picked ? window.greenlight.manualEditFinish(ed.workerId, { testLevel: testing.picked }) : window.greenlight.manualEditFinish(ed.workerId));
      if (editRef.current?.workerId === final.workerId) applyUpdate(final);
    } catch (e) {
      setEditError(plainError(e));
      setRun(null);
      window.greenlight.manualEditGet(ed.workerId).then(
        (m) => {
          if (editRef.current?.workerId === m.workerId) applyUpdate(m);
        },
        () => {},
      );
    } finally {
      setFinishing(false);
    }
  };

  const discardEdit = async (): Promise<void> => {
    const ed = editRef.current;
    if (!ed) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (draft.current) draft.current.dirty = false;
    await window.greenlight.manualEditDiscard(ed.workerId);
    leaveEdit();
  };

  const revertFile = async (path: string): Promise<void> => {
    const ed = editRef.current;
    if (!ed) return;
    if (draft.current?.path === path) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      draft.current.dirty = false;
    }
    await chain.current;
    keep(await window.greenlight.manualEditRevert(ed.workerId, path));
    if (selectedRef.current === path) {
      draft.current = null;
      void openFile(path);
    }
  };

  const openError = (e: ManualEditError): void => {
    if (e.file) void openFile(e.file, e.line ? { line: e.line } : undefined);
  };

  const runExplain = (): void => {
    if (!projectId || !file) return;
    const seq = openSeq.current;
    setExplain({ kind: "loading" });
    setActive(null);
    window.greenlight.codeExplain(projectId, file.path).then(
      (explanation) => seq === openSeq.current && setExplain({ kind: "done", explanation }),
      (e) => seq === openSeq.current && setExplain({ kind: "error", error: plainError(e) }),
    );
  };

  const editing = edit !== null;
  const lines = useMemo(() => (file && !editing ? highlightLines(file.text, file.language) : []), [file, editing]);
  const highlights = explain.kind === "done" ? explain.explanation.highlights : [];
  const markers = useMemo(() => {
    const m = new Map<number, number>();
    highlights.forEach((h, i) => {
      if (!m.has(h.startLine)) m.set(h.startLine, i + 1);
    });
    return m;
  }, [highlights]);
  const tint = active !== null ? highlights[active] : undefined;

  const pick = (i: number): void => {
    setActive(i);
    const h = highlights[i];
    if (!h) return;
    if (editing) {
      setFocus({ line: h.startLine, endLine: h.endLine, seq: ++focusSeq.current });
      return;
    }
    const row = linesRef.current?.querySelector<HTMLElement>(`.cl[data-ln="${h.startLine}"]`);
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row?.scrollIntoView?.({ block: "center", behavior: reduce ? "auto" : "smooth" });
  };

  const busy = edit !== null && (finishing || isBusy(edit.state) || (run !== null && isBusy(run.state)));
  // merge-status: testing ends in a merge, and only one runs per project. Another one running blocks "Test my changes".
  const mergeStatus = useMergeStatus(projectId);
  const testBlocked = mergeStatus.running && mergeStatus.workerId !== edit?.workerId ? mergeBlockedBy(mergeStatus) : undefined;
  const changed = useMemo(() => new Set(edit?.changedFiles ?? []), [edit]);
  // Files new in the edit aren't on dev's list yet.
  const shownTree = useMemo<CodeTree | null>(() => {
    if (!tree || !edit) return tree;
    const have = new Set(tree.files.map((f) => f.path));
    const extra = edit.changedFiles.filter((p) => !have.has(p)).map((path) => ({ path, sizeBytes: 0, language: "text" }));
    return extra.length ? { ...tree, files: [...tree.files, ...extra] } : tree;
  }, [tree, edit]);
  const fileErrors = useMemo(
    () => (file && run?.state === "compile-failed" ? compileErrors(run).filter((e) => e.file === file.path) : []),
    [file, run],
  );

  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (!editing || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "s") return;
    e.preventDefault();
    void flush().then((ok) => {
      if (ok) setSaveState("saved");
    });
  };

  if (!current) return <section className="view" />;

  const saveText: Record<SaveState, string> = {
    idle: "",
    unsaved: "Unsaved changes",
    saving: "Saving…",
    saved: "Saved",
    error: `Couldn't save: ${saveError ?? "something went wrong"}`,
  };

  return (
    <section className="view code-view-real" aria-labelledby="view-title-code" onKeyDown={onKeyDown}>
      <div className="view-strip">
        <PageHeader eyebrow={current.name} title="Code" titleId="view-title-code" subtitle="Read any script, ask your Claude what it does, or change it by hand." />
      </div>
      <SplitPane storageKey="code" className="code-split">
      <Pane id="tree" title="Files" defaultSize={260} minSize={180} collapsible>
      {treeError ? (
        <div className="code-tree">
          <p className="code-explain-error" role="alert">
            {treeError}
          </p>
        </div>
      ) : shownTree ? (
        <FileTree tree={shownTree} selected={selected} changed={editing ? changed : undefined} onOpen={openPath} />
      ) : (
        <div className="code-tree">
          <p className="muted small">Finding the project's scripts…</p>
        </div>
      )}
      </Pane>

      <Pane id="code" minSize={360}>
      <div className={`codebox${editing ? " editing" : ""}`}>
        {edit && (
          <EditBar
            edit={edit}
            busy={busy}
            mergeBlocked={testBlocked}
            tested={run !== null}
            error={editError}
            onOpen={openPath}
            onTest={() => void testChanges()}
            testLevel={{ value: testing.level, levels: testing.levels, onChange: testing.setLevel }}
            onDiscard={() => setDialog({ kind: "discard" })}
          />
        )}
        {edit && run && (
          <div className="code-run">
            <TestStepper run={run} onOpenError={openError} />
          </div>
        )}
        {!edit && openEdits.length > 0 && <ResumeOffer edits={openEdits} onResume={enterEdit} />}
        {!edit && merged && <MergedCard edit={merged} onClose={() => setMerged(null)} />}
        <div className="code-tools">
          {file ? (
            <>
              <span className="mono code-path" title={file.path}>
                {file.path}
              </span>
              {editing ? (
                <span className={`code-save${saveState === "error" ? " error" : ""}`} role="status" data-testid="code-save">
                  {file.truncated ? "Too big to edit here" : busy ? "Editing is paused while your change is tested" : saveText[saveState]}
                </span>
              ) : (
                <span className="muted">Read-only</span>
              )}
              {file.truncated && <span className="chip plain warn">Only the first 1 MB is shown</span>}
            </>
          ) : (
            <span className="muted">{selected ? "Opening…" : "No file open"}</span>
          )}
          <span className="spacer" />
          {!editing && active !== null && file && (
            <button type="button" className="btn small" onClick={() => setActive(null)}>
              Clear highlight
            </button>
          )}
          {editing && file && changed.has(file.path) && (
            <button
              type="button"
              className="btn small"
              disabled={busy}
              title={busy ? BUSY_TIP : "Put this file back the way it is on dev"}
              onClick={() => setDialog({ kind: "revert", path: file.path })}
            >
              Revert file
            </button>
          )}
          {!editing && (
            <button type="button" className="btn small primary" onClick={() => setDialog({ kind: "start" })} title={`Change the code by hand. ${PRODUCT_NAME} tests it before it goes into dev.`}>
              Edit
            </button>
          )}
        </div>
        {editing && file ? (
          <div className="code-editor-wrap" title={busy ? BUSY_TIP : undefined}>
            <Suspense fallback={<p className="muted code-empty">Loading the editor…</p>}>
              <CodeEditor
                key={`${file.path}#${docKey}`}
                path={file.path}
                text={file.text}
                language={file.language}
                readOnly={busy || file.truncated}
                errors={fileErrors}
                focus={focus}
                onChange={onEditorChange}
              />
            </Suspense>
          </div>
        ) : (
          <div className="code-lines" ref={linesRef} aria-label="Code" data-testid="code-lines">
            {fileError && (
              <p className="code-explain-error" role="alert">
                {fileError}
              </p>
            )}
            {!file && !fileError && (
              <div className="empty code-empty">
                <b>Pick a file on the left</b>
                <span>
                  {editing ? "Open a file to change it. Your changes save as you type." : "You can look at any script in the game here. Nothing you do here changes it."}
                </span>
              </div>
            )}
            {file &&
              lines.map((html, i) => {
                const ln = i + 1;
                return (
                  <CodeRow
                    key={ln}
                    ln={ln}
                    html={html}
                    tinted={tint !== undefined && ln >= tint.startLine && ln <= tint.endLine}
                    marker={markers.get(ln) ?? null}
                  />
                );
              })}
          </div>
        )}
      </div>
      </Pane>

      <Pane id="explain" title="Explain" defaultSize={360} minSize={260} collapsible>
        <ExplainPanel file={file} state={explain} active={active} editing={editing} onExplain={runExplain} onPick={pick} />
      </Pane>
      </SplitPane>

      {dialog?.kind === "start" && <StartEditModal placeholder={defaultTitle(selected)} onStart={startEdit} onClose={() => setDialog(null)} />}
      {dialog?.kind === "discard" && (
        <ConfirmModal
          title="Discard this edit?"
          body="Throw away all changes in this edit?"
          confirm="Discard edit"
          onConfirm={discardEdit}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "revert" && (
        <ConfirmModal
          title={`Revert ${nameOf(dialog.path)}?`}
          body={`This puts ${nameOf(dialog.path)} back the way it is on dev. Your changes to it in this edit are lost.`}
          confirm="Revert file"
          onConfirm={() => revertFile(dialog.path)}
          onClose={() => setDialog(null)}
        />
      )}
    </section>
  );
}
