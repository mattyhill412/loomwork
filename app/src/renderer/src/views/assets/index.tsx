// Assets: the game's art grouped by part of the game, with a 3D viewer for models, a 2D viewer for images, material
// swatches and a sound player. Models the game builds in code come from a Unity export (see docs/asset-export.md).
import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactElement, type RefObject } from "react";
import { Pane, SplitPane } from "../../shell/layout";
import { PageHeader } from "../../shell/PageHeader";
import "./assets.css";
import type { AssetExportResult, AssetFile, AssetIndex, AssetInfo } from "@shared/wave6";
import { plainError } from "../../lib/format";
import { useIsMac } from "../../lib/platform";
import { UnityOnMacNote } from "../../shell/UnityOnMacNote";
import { useProjects } from "../../state/projects";
import {
  ALL_AREAS,
  areaCounts,
  dataFileCount,
  EXPORT_SOURCE_LABEL,
  formatBytes,
  formatWhen,
  KIND_FILTERS,
  KIND_LABEL,
  kindLine,
  SHOW_DATA_FILES_KEY,
  SOURCE_FILTERS,
  sourceOf,
  visibleAssets,
  type KindFilter,
  type SourceFilter,
} from "./filters";
import { blobUrl, BROWSER_IMAGE_EXTS, forgetThumbs, requestThumb, THUMB_MAX_BYTES } from "./thumbs";
import { CoverageNotice, ExportFailures, useCoverage } from "./coverage";
import { VirtualList } from "./VirtualList";
import ImageViewer from "./ImageViewer";
import { ChangeCard, ChangePanel, ChangesInProgress, changeKind, useQuickChanges, type QuickChanges } from "./changes";
import { useView } from "../../shell/useView";
import { useStoredFlag } from "../../shell/layout/useStoredFlag";
import { PRODUCT_NAME } from "@shared/wave14";
import { MODEL_EXPORT_ON_MAC_NOTE, SHOW_MODELS_TARGET } from "@shared/wave17";
import { type Draft, draftSize, type EditView, type ModelInfo, partAt, partLabel } from "./editModel"; // asset-editor
import { readDraft, writeDraft } from "./drafts";

// three.js is big: the 3D viewer loads the first time a model is opened.
const ModelViewer = lazy(() => import("./ModelViewer"));
// asset-editor: the controls load the first time a model is edited.
const EditPanel = lazy(() => import("./EditPanel"));
export const EDIT_EXPORT_AGAIN = "This model was exported before parts could be edited. Export again to edit parts.";
export const EDIT_FILES_NOTE = "Only models built in code, prefabs and scenes can be edited part by part. This one is a model file made in another program, so describe the change instead.";
const MODEL_EXTS = new Set(["glb", "gltf", "obj", "fbx", "dae"]);

export const EXPORT_PROMPT = "Your game builds some models in code. Export them to see them here.";

/** A row and the gap under it, in px (.virtual-row in assets.css). */
const ROW_HEIGHT = 74;

const isImage = (a: AssetInfo): boolean => a.kind === "texture" || a.kind === "sprite";

function useAssetIndex(projectId: string | null): { index: AssetIndex | null; error: string | null; reload: () => void } {
  const [index, setIndex] = useState<AssetIndex | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    setError(null);
    window.greenlight.assetsIndex(projectId).then(
      (i) => live && setIndex(i),
      (e: unknown) => live && setError(plainError(e)),
    );
    return () => {
      live = false;
    };
  }, [projectId, tick]);
  useEffect(() => setIndex(null), [projectId]);
  return { index, error, reload: useCallback(() => setTick((t) => t + 1), []) };
}

export default function AssetsView(): ReactElement {
  const { current } = useProjects();
  const projectId = current?.id ?? null;
  const { index, error, reload } = useAssetIndex(projectId);
  const [area, setArea] = useState(ALL_AREAS);
  const [kind, setKind] = useState<KindFilter>("all");
  const [source, setSource] = useState<SourceFilter>("any");
  const [text, setText] = useState("");
  const query = useDeferredValue(text); // typing stays smooth while a big list is filtered
  const [selected, setSelected] = useState<string | null>(null);
  const [showData, setShowData] = useStoredFlag(SHOW_DATA_FILES_KEY, false);
  const changes = useQuickChanges(projectId);
  const unity = current?.engine === "unity";
  const { coverage, error: coverageError } = useCoverage(unity ? projectId : null, index);

  useEffect(() => {
    setArea(ALL_AREAS);
    setSource("any");
    setSelected(null);
  }, [projectId]);

  const assets = index?.assets ?? [];
  const counts = useMemo(() => areaCounts(assets, kind, query, showData, source), [assets, kind, query, showData, source]);
  const list = useMemo(() => visibleAssets(assets, area, kind, query, showData, source), [assets, area, kind, query, showData, source]);
  const dataFiles = useMemo(() => dataFileCount(assets), [assets]);
  const sources = useMemo(() => new Set(assets.map(sourceOf)), [assets]);
  const total = useMemo(() => [...counts.values()].reduce((a, b) => a + b, 0), [counts]);
  const asset = assets.find((a) => a.path === selected) ?? null;

  const mac = useIsMac();
  if (!current) return <section className="view" />;

  const exportModels = (): void => {
    void window.greenlight
      .assetsExport(current.id)
      .catch(() => null)
      .then(() => {
        forgetThumbs(current.id);
        reload();
      });
  };

  return (
    <section className="view assets-page" aria-labelledby="view-title-assets">
      <div className="view-strip">
        <PageHeader
          eyebrow={current.name}
          title="Art and models"
          titleId="view-title-assets"
          actions={
            current.engine === "unity" && mac ? (
              <div>
                <p className="small" style={{ margin: 0 }}>{MODEL_EXPORT_ON_MAC_NOTE}</p>
                <UnityOnMacNote />
              </div>
            ) : current.engine === "unity" ? (
              <ExportBanner
                projectId={current.id}
                index={index}
                onDone={() => {
                  forgetThumbs(current.id);
                  reload();
                }}
              />
            ) : null
          }
        />
      </div>
      {unity ? (
        <div className="assets-notices">
          <CoverageNotice
            key={current.id}
            projectId={current.id}
            coverage={coverage}
            error={coverageError}
            changes={changes}
            readOnly={mac}
            onMerged={reload}
            onExport={exportModels}
          />
          <ExportFailures failures={index?.exportFailures ?? []} />
        </div>
      ) : null}
      {error ? (
        <p className="error assets-pad" role="alert">
          Couldn't load the assets. {error}
        </p>
      ) : null}
      {!index && !error ? (
        <p className="muted assets-pad">Loading the assets</p>
      ) : index && index.hasAssetsFolder === false && assets.length === 0 ? (
        <div className="assets-pad">
          <div className="empty">
            <b style={{ color: "var(--fg)" }}>No Assets folder</b>
            <span>
              {PRODUCT_NAME} looks for art in <span className="mono">{index.root}{mac ? "/" : "\\"}Assets</span>, and this project doesn't have one.
            </span>
          </div>
        </div>
      ) : index && assets.length === 0 ? (
        <div className="assets-pad">
          <div className="empty">
            <b style={{ color: "var(--fg)" }}>No art found yet</b>
            <span>Add models, images, materials or sounds under Assets{mac ? "" : ", or export the models your game builds in code"}.</span>
          </div>
        </div>
      ) : index ? (
        <div className="assets-view">
          <SplitPane storageKey="assets" className="assets-split">
          <Pane id="areas" title="Parts of the game" defaultSize={200} minSize={150} collapsible>
          <aside className="areas" aria-label="Parts of the game">
            <span className="label">Part of the game</span>
            <AreaButton name="Everything" count={total} active={area === ALL_AREAS} onClick={() => setArea(ALL_AREAS)} />
            {index.areas.map((a) => (
              <AreaButton key={a} name={a} count={counts.get(a) ?? 0} active={area === a} onClick={() => setArea(a)} />
            ))}
          </aside>
          </Pane>
          <Pane id="list" title="Assets" defaultSize={290} minSize={220} collapsible>
          <div className="asset-col">
            <div className="asset-filters">
              <input
                className="chat-search"
                type="search"
                placeholder="Filter by name"
                aria-label="Filter by name"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <div className="kind-chips" role="group" aria-label="Kind">
                {KIND_FILTERS.map((k) => (
                  <button key={k.id} type="button" className={`kind-chip${kind === k.id ? " active" : ""}`} aria-pressed={kind === k.id} onClick={() => setKind(k.id)}>
                    {k.label}
                  </button>
                ))}
              </div>
              {sources.size > 1 || source !== "any" ? (
                <select className="source-filter" aria-label="Where it comes from" value={source} onChange={(e) => setSource(e.target.value as SourceFilter)}>
                  {SOURCE_FILTERS.filter((s) => s.id === "any" || s.id === source || sources.has(s.id)).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              ) : null}
              {dataFiles > 0 ? (
                <label className="data-files-toggle muted small">
                  <input type="checkbox" checked={showData} onChange={(e) => setShowData(e.target.checked)} />
                  Show data files ({dataFiles})
                </label>
              ) : null}
            </div>
            <div className="asset-list" aria-label="Assets" data-testid="asset-list">
              <span className="label">
                {area === ALL_AREAS ? "Everything" : area} · {list.length} {list.length === 1 ? "asset" : "assets"}
              </span>
              {list.length === 0 ? <p className="muted small">Nothing here matches.</p> : null}
              <VirtualList
                items={list}
                rowHeight={ROW_HEIGHT}
                keyOf={(a) => a.path}
                label="Matching assets"
                resetKey={`${current.id}|${area}|${kind}|${source}|${query}`}
                render={(a) => <AssetRow projectId={current.id} asset={a} active={a.path === selected} onSelect={() => setSelected(a.path)} />}
              />
              {index.truncated ? <p className="muted small">Showing the first {assets.length.toLocaleString()} files; this project has more.</p> : null}
            </div>
          </div>
          </Pane>
          <Pane id="viewer" minSize={360}>
          <Viewer
            key={asset?.path ?? "none"}
            projectId={current.id}
            asset={asset}
            sourceFile={asset ? sourceFileOf(asset, assets) : undefined}
            changes={changes}
            // The card for "Show models built in code" is always at the top of the view.
            onOpen={(path) => path !== SHOW_MODELS_TARGET && setSelected(path)}
            onMerged={reload}
            onExportAgain={exportModels}
          />
          </Pane>
          </SplitPane>
        </div>
      ) : null}
    </section>
  );
}

function AreaButton({ name, count, active, onClick }: { name: string; count: number; active: boolean; onClick: () => void }): ReactElement {
  return (
    <button type="button" className={`area-btn${active ? " active" : ""}`} aria-pressed={active} onClick={onClick}>
      <span>{name}</span>
      <span>{count}</span>
    </button>
  );
}

// ---------- export banner ----------

function ExportBanner({ projectId, index, onDone }: { projectId: string; index: AssetIndex | null; onDone: () => void }): ReactElement {
  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [result, setResult] = useState<AssetExportResult | null>(null);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  useEffect(() => {
    setRunning(false);
    setStage(null);
    setResult(null);
  }, [projectId]);
  useEffect(() => {
    if (index?.exporting) setRunning(true);
  }, [index?.exporting]);

  useEffect(
    () =>
      window.greenlight.onAssetsExportUpdate((u) => {
        if (u.projectId !== projectId) return;
        if (u.stage) {
          setRunning(true);
          setStage(u.stage);
        }
        if (u.done) {
          setRunning(false);
          setStage(null);
          setResult(u.done);
          doneRef.current();
        }
      }),
    [projectId],
  );

  const start = async (): Promise<void> => {
    setRunning(true);
    setResult(null);
    try {
      const r = await window.greenlight.assetsExport(projectId);
      setResult(r);
    } catch (e) {
      setResult({ ok: false, count: 0, error: plainError(e) });
    }
    setRunning(false);
    setStage(null);
    doneRef.current();
  };

  const last = result ?? index?.lastExport ?? null;
  const everExported = !!(index?.lastExport?.ok || result?.ok || index?.assets.some((a) => a.source === "export"));
  return (
    <div className={`export-banner${everExported ? " compact" : ""}`} data-testid="export-banner">
      <div className="grow">
        {!everExported ? <b>{EXPORT_PROMPT}</b> : null}
        {running ? (
          <span className="export-stage" role="status">
            {stage ?? "Starting the export…"}
          </span>
        ) : last ? (
          last.ok ? (
            <span className="muted small">
              Last export {formatWhen(last.finishedAt)} · {last.count} {last.count === 1 ? "model" : "models"}
              {last.failed ? ` · ${last.failed} failed` : ""}
              {last.note ? <span> · {last.note}</span> : null}
            </span>
          ) : (
            <span className="error" role="alert">
              The export didn't work. {last.error}
              {last.logPath ? (
                <>
                  {" "}
                  Log: <span className="mono">{last.logPath}</span>
                </>
              ) : null}
            </span>
          )
        ) : (
          <span className="muted small">{PRODUCT_NAME} runs Unity in the background, away from your open editor. It can take a few minutes.</span>
        )}
      </div>
      <button type="button" className={`btn${everExported ? " small" : " primary"}`} disabled={running} onClick={() => void start()}>
        {everExported ? "Export again" : "Export models"}
      </button>
    </div>
  );
}

// ---------- the thumbnail list ----------

function useVisible(ref: RefObject<Element | null>): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setVisible(true);
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return visible;
}

function AssetRow({ projectId, asset, active, onSelect }: { projectId: string; asset: AssetInfo; active: boolean; onSelect: () => void }): ReactElement {
  return (
    <button type="button" className={`asset${active ? " active" : ""}`} aria-pressed={active} onClick={onSelect} data-testid={`asset-${asset.path}`}>
      <Thumb projectId={projectId} asset={asset} />
      <span style={{ minWidth: 0 }}>
        <b>{asset.name}</b>
        <small>{kindLine(asset)}</small>
      </span>
    </button>
  );
}

function Thumb({ projectId, asset }: { projectId: string; asset: AssetInfo }): ReactElement {
  const ref = useRef<HTMLSpanElement>(null);
  const visible = useVisible(ref);
  const [url, setUrl] = useState<string | null>(null);
  const small = asset.sizeBytes <= THUMB_MAX_BYTES;
  const wantsImage = isImage(asset) && BROWSER_IMAGE_EXTS.has(asset.ext) && small;
  const wantsModel = asset.kind === "model" && MODEL_EXTS.has(asset.ext) && small;

  useEffect(() => {
    if (!visible || (!wantsImage && !wantsModel)) return;
    let live = true;
    const t = requestThumb(wantsImage ? "image" : "model", { projectId, path: asset.path, ext: asset.ext, stamp: asset.modifiedAt });
    void t.promise.then((u) => live && setUrl(u));
    return () => {
      live = false;
      t.release();
    };
  }, [visible, wantsImage, wantsModel, projectId, asset.path, asset.ext, asset.modifiedAt]);

  if (asset.kind === "material") {
    return <span ref={ref} className="thumb swatch" style={{ background: asset.color ?? "var(--panel-2)" }} aria-hidden="true" />;
  }
  return (
    <span ref={ref} className={`thumb${wantsImage ? " checker" : ""}`} aria-hidden="true">
      {url ? <img src={url} alt="" /> : <KindIcon kind={asset.kind} />}
    </span>
  );
}

function KindIcon({ kind }: { kind: AssetInfo["kind"] }): ReactElement {
  const path =
    kind === "model" || kind === "prefab"
      ? "M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9"
      : kind === "texture" || kind === "sprite"
        ? "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4"
        : kind === "audio"
          ? "M9 18V6l10-2v12M9 18a3 3 0 1 1-3-3 3 3 0 0 1 3 3zM19 16a3 3 0 1 1-3-3 3 3 0 0 1 3 3z"
          : kind === "scene"
            ? "M3 20h18M5 20l5-9 4 6 2-3 3 6"
            : "M6 3h9l4 4v14H6zM14 3v5h5";
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d={path} />
    </svg>
  );
}

// ---------- the viewer ----------

interface Loaded {
  file: AssetFile;
  url: string | null;
}

function useAssetBytes(projectId: string, asset: AssetInfo | null, wanted: boolean): { loaded: Loaded | null; error: string | null } {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!asset || !wanted) return;
    let live = true;
    let url: string | null = null;
    window.greenlight.assetsFile(projectId, asset.path).then(
      (file) => {
        if (!live) return;
        url = file.bytes && asset.kind !== "model" ? blobUrl(file.bytes, file.mime) : null;
        setLoaded({ file, url });
      },
      (e: unknown) => live && setError(plainError(e)),
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [projectId, asset, wanted]);
  return { loaded, error };
}

/** The prefab or scene an exported model comes from, when exactly one file fits. */
export function sourceFileOf(a: AssetInfo, all: readonly AssetInfo[]): string | undefined {
  if (a.exportSource !== "prefab" && a.exportSource !== "scene") return undefined;
  const name = a.exportSource === "scene" ? a.area : a.name; // a scene's models are grouped under its name
  const fits = all.filter((f) => f.kind === a.exportSource && f.name === name && (a.exportSource === "scene" || f.area === a.area));
  return fits.length === 1 ? fits[0].path : undefined;
}

interface ViewerProps {
  projectId: string;
  asset: AssetInfo | null;
  sourceFile?: string;
  changes: QuickChanges;
  /** Selects an asset by path (from "Changes in progress"). */
  onOpen: (path: string) => void;
  onMerged: () => void;
  onExportAgain: () => void;
}

function Viewer({ projectId, asset, sourceFile, changes, onOpen, onMerged, onExportAgain }: ViewerProps): ReactElement {
  const viewable =
    !!asset &&
    ((asset.kind === "model" && MODEL_EXTS.has(asset.ext)) || (isImage(asset) && BROWSER_IMAGE_EXTS.has(asset.ext)) || asset.kind === "audio");
  const mac = useIsMac();
  const { loaded, error } = useAssetBytes(projectId, asset, viewable);
  const [stats, setStats] = useState<{ triangles: number; materials: number } | null>(null);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);

  // asset-editor: the panel owns the edits; this only passes them to the 3D view, and clicks in it back.
  const [info, setInfo] = useState<{ model: ModelInfo; n: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const [editView, setEditView] = useState<EditView | null>(null);
  const [pick, setPick] = useState<{ index: string; n: number } | null>(null);
  const [barHost, setBarHost] = useState<HTMLElement | null>(null);
  const workRef = useRef<HTMLDivElement>(null);
  const onModel = useCallback((model: ModelInfo) => setInfo((i) => ({ model, n: (i?.n ?? 0) + 1 })), []);
  const onPick = useCallback((index: string) => setPick((p) => ({ index, n: (p?.n ?? 0) + 1 })), []);
  const picked = editView && editView.selected !== null && info ? partAt(info.model, editView.selected) : undefined;

  const bar = <ChangesInProgress changes={changes} onOpen={onOpen} />;

  if (!asset) {
    return (
      <div className="viewer">
        {bar}
        <div className="viewer-stage">
          <div className="viewer-message muted">Pick something on the left to look at it.</div>
        </div>
      </div>
    );
  }

  let stage: ReactElement;
  if (error) stage = <div className="viewer-message error">{error}</div>;
  else if (asset.kind === "material") stage = <MaterialSwatch projectId={projectId} asset={asset} />;
  else if (!viewable) stage = <div className="viewer-message muted">{noPreview(asset, mac)}</div>;
  else if (!loaded) stage = <div className="viewer-message muted">Loading</div>;
  else if (loaded.file.tooLarge) stage = <div className="viewer-message muted">This file is too big to preview ({formatBytes(loaded.file.sizeBytes)}).</div>;
  else if (asset.kind === "model" && loaded.file.bytes)
    stage = (
      <Suspense fallback={<div className="viewer-message muted">Starting the 3D viewer</div>}>
        <ModelViewer bytes={loaded.file.bytes} ext={asset.ext} name={asset.name} onStats={setStats} onModel={asset.source === "export" ? onModel : undefined} edit={editing ? editView : null} onPick={onPick} />
      </Suspense>
    );
  else if (isImage(asset) && loaded.url) stage = <ImageViewer src={loaded.url} name={asset.name} onSize={(w, h) => setDims({ w, h })} />;
  else if (asset.kind === "audio" && loaded.url)
    stage = (
      <div className="viewer-message">
        <audio controls src={loaded.url} aria-label={`Play ${asset.name}`} />
      </div>
    );
  else stage = <div className="viewer-message muted">{noPreview(asset, mac)}</div>;

  const triangles = asset.triangles ?? stats?.triangles;
  const materials = asset.materialCount ?? stats?.materials;
  return (
    <div className="viewer" data-testid="viewer">
      {bar}
      <div className={`viewer-work${editing ? " editing" : ""}`} ref={workRef} tabIndex={editing ? -1 : undefined}>
        {editing ? <div className="edit-bar" ref={setBarHost} /> : null}
        <div className="viewer-stage" key="stage">
          {stage}
          {editing ? (
            <span className="edit-tag" data-testid="edit-tag">
              {editView?.original ? "Original" : picked ? partLabel(picked) : asset.name}
            </span>
          ) : (
            <div className="viewer-title">
              <b>{asset.name}</b>
              <span className="muted small">{kindLine(asset)}</span>
            </div>
          )}
        </div>
        {editing && info ? (
          <Suspense fallback={<div className="edit-side muted">Loading the controls</div>}>
            <EditPanel
              key={info.n}
              projectId={projectId}
              asset={asset}
              info={info.model}
              pick={pick}
              root={workRef}
              bar={barHost}
              sourceFile={sourceFile}
              onView={setEditView}
              onClose={() => setEditing(false)}
              onSaved={(w, title, edits, description) => {
                changes.record(w.id, {
                  assetPath: asset.path,
                  assetName: asset.name,
                  title,
                  asked: { edits, ...(description ? { description } : {}), ...(asset.exportSource ? { exportSource: asset.exportSource } : {}) },
                });
                changes.upsert(w);
                setEditing(false);
              }}
            />
          </Suspense>
        ) : null}
      </div>
      {editing ? null : (
      <div className="viewer-info">
        <dl>
          <dt>File</dt>
          <dd className="mono">{asset.path}</dd>
          <dt>Size</dt>
          <dd>{formatBytes(asset.sizeBytes)}</dd>
          <dt>Part of the game</dt>
          <dd>{asset.area}</dd>
          {asset.source === "export" && asset.exportSource ? (
            <>
              <dt>Where it comes from</dt>
              <dd>{EXPORT_SOURCE_LABEL[asset.exportSource]}, exported from Unity</dd>
            </>
          ) : null}
          {asset.kind === "model" && triangles !== undefined ? (
            <>
              <dt>Triangles</dt>
              <dd>{triangles.toLocaleString()}</dd>
            </>
          ) : null}
          {asset.kind === "model" && materials !== undefined ? (
            <>
              <dt>Materials</dt>
              <dd>{materials}</dd>
            </>
          ) : null}
          {isImage(asset) && dims ? (
            <>
              <dt>Dimensions</dt>
              <dd>
                {dims.w} × {dims.h} px
              </dd>
            </>
          ) : null}
          {asset.kind === "material" ? (
            <>
              <dt>Colour</dt>
              <dd className="mono">{asset.color ?? "None set"}</dd>
              <dt>Texture</dt>
              <dd className="mono">{asset.texture ?? "None"}</dd>
            </>
          ) : null}
          <dt>Changed</dt>
          <dd>{formatWhen(asset.modifiedAt)}</dd>
        </dl>
        <ChangeArea
          projectId={projectId}
          asset={asset}
          changes={changes}
          onMerged={onMerged}
          onExportAgain={onExportAgain}
          parts={info ? info.model.parts.length : null}
          onEdit={() => {
            setPick(null);
            setEditing(true);
          }}
        />
      </div>
      )}
    </div>
  );
}

/** asset-editor: the "Edit" button, or why there isn't one. */
function EditStart({ asset, parts, draft, mac, onEdit, onExportAgain }: { asset: AssetInfo; parts: number | null; draft: Draft | null; mac: boolean; onEdit: () => void; onExportAgain: () => void }): ReactElement | null {
  const n = draftSize(draft);
  if (parts === null) return null; // still loading, or it can't be shown
  if (parts === 0) {
    return mac ? (
      <p className="muted small">{MODEL_EXPORT_ON_MAC_NOTE}</p>
    ) : (
      <div className="worker-actions">
        <span className="muted small">{EDIT_EXPORT_AGAIN}</span>
        <button type="button" className="btn small" onClick={onExportAgain}>
          Export again
        </button>
      </div>
    );
  }
  return (
    <>
      <button type="button" className="btn primary small" onClick={onEdit}>
        Edit
      </button>
      {n ? <span className="muted small">{n === 1 ? "1 unsaved change is" : `${n} unsaved changes are`} kept for this model.</span> : null}
    </>
  );
}

/** The "Change this…" button, its panel, and the card for this asset's latest quick change. */
function ChangeArea({
  projectId,
  asset,
  changes,
  onMerged,
  onExportAgain,
  parts,
  onEdit,
}: {
  projectId: string;
  asset: AssetInfo;
  changes: QuickChanges;
  onMerged: () => void;
  onExportAgain: () => void;
  /** Parts the loaded model has: 0 for older exports, null until it's loaded. */
  parts: number | null;
  onEdit: () => void;
}): ReactElement | null {
  const mac = useIsMac();
  const [panel, setPanel] = useState(false);
  const [thrown, setThrown] = useState(false);
  const w = changes.forAsset(asset.path);
  // asset-editor: edits kept for this model. Once the change made from them is merged, they're done with.
  const [draft, setDraft] = useState<Draft | null>(null);
  const editable = asset.kind === "model" && asset.source === "export";
  const workers = changes.workers;
  useEffect(() => {
    if (!editable) return;
    let live = true;
    void readDraft(projectId, asset).then((d) => {
      if (!live) return;
      const done = d?.savedAs !== undefined && workers.some((x) => x.id === d.savedAs && x.state === "merged");
      if (done) void writeDraft(projectId, asset, null);
      setDraft(done ? null : d);
    });
    return () => {
      live = false;
    };
  }, [editable, projectId, asset, workers]);
  if (!changeKind(asset)) return null;
  const busy = !!w && w.state !== "merged" && w.state !== "failed";
  return (
    <div className="change-area">
      {w ? (
        <ChangeCard
          projectId={projectId}
          asset={asset}
          worker={w}
          title={changes.targets[w.id]?.title || w.slug}
          asked={changes.targets[w.id]?.asked}
          onDismiss={() => {
            changes.dismiss(w.id);
            if (w.state !== "merged") setThrown(true);
          }}
          onMerged={onMerged}
          onExportAgain={onExportAgain}
        />
      ) : null}
      {thrown && !w ? (
        <p className="muted small" role="status">
          Thrown away. Nothing changed in your game.{draftSize(draft) ? " Your edits are still here: press Edit to try again." : ""}
        </p>
      ) : null}
      {panel ? (
        <ChangePanel
          projectId={projectId}
          asset={asset}
          onCancel={() => setPanel(false)}
          onLaunched={(nw, title) => {
            changes.record(nw.id, { assetPath: asset.path, assetName: asset.name, title });
            changes.upsert(nw);
            setPanel(false);
            setThrown(false);
          }}
        />
      ) : !busy ? (
        <div className="worker-actions change-start">
          {asset.kind === "model" && asset.source === "export" ? <EditStart asset={asset} parts={parts} draft={draft} mac={mac} onEdit={onEdit} onExportAgain={onExportAgain} /> : null}
          <button type="button" className="btn small change-this" onClick={() => setPanel(true)}>
            Change this…
          </button>
        </div>
      ) : null}
      {asset.kind === "model" && asset.source !== "export" && !panel && !busy ? <p className="muted small">{EDIT_FILES_NOTE}</p> : null}
    </div>
  );
}

function noPreview(a: AssetInfo, mac: boolean): string {
  if (mac && (a.kind === "prefab" || a.kind === "scene")) return MODEL_EXPORT_ON_MAC_NOTE;
  if (a.kind === "prefab") return "Prefabs show up as models after you export them.";
  if (a.kind === "scene") return "Scenes show up as models after you export them.";
  if (a.kind === "model") return `${PRODUCT_NAME} can't preview .${a.ext} files yet.`;
  if (isImage(a)) return `${PRODUCT_NAME} can't preview .${a.ext} images yet.`;
  return `${KIND_LABEL[a.kind]} files have no preview.`;
}

function MaterialSwatch({ projectId, asset }: { projectId: string; asset: AssetInfo }): ReactElement {
  const [tex, setTex] = useState<string | null>(null);
  useEffect(() => {
    const ext = asset.texture?.split(".").pop()?.toLowerCase() ?? "";
    if (!asset.texture || !BROWSER_IMAGE_EXTS.has(ext)) return;
    let live = true;
    const t = requestThumb("image", { projectId, path: asset.texture, ext, stamp: "" });
    void t.promise.then((u) => live && setTex(u));
    return () => {
      live = false;
      t.release();
    };
  }, [projectId, asset.texture]);
  return (
    <div className="viewer-message">
      <div className="material-swatch" data-testid="material-swatch" style={{ background: asset.color ?? "var(--panel-2)" }}>
        {tex ? <img src={tex} alt={`Texture of ${asset.name}`} style={{ mixBlendMode: "multiply" }} /> : null}
      </div>
    </div>
  );
}
