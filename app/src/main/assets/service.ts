// The Assets view's main side: scan the project (read-only), read one asset, and export the models the game builds
// through a batch Unity run in Greenlight's own `<worktreeRoot>/<projectId>/_assets` worktree (a detached dev; not the
// main checkout, and not `_integrate`, which merges and builds use).
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { AssetExportResult, AssetExportUpdate, AssetFile, AssetIndex } from "@shared/wave6";
import type { AssetChangePreview } from "@shared/wave7";
import { ensureIntegrationWorktreeAt, integrationPathFor } from "../commander";
import type { EnginePack } from "../contracts";
import { exportUnityModels, createUnityBatchRunner, readFailures, readManifest, type ManifestEntry, type ModelExportResult } from "../engines/unity/assetExport";
import { git as realGit, type GitClient } from "../git";
import type { Project, Store, Worker } from "../store";
import { AssetPathError, readAssetFile, resolveAssetPath } from "./file";
import { missingModels, scanModelCode } from "./codeScan";
import { scanAssets } from "./scan";
import { PRODUCT_NAME } from "@shared/wave14";
import type { ModelCoverage } from "@shared/wave17";

export const STAGE_PREPARING = "Getting the project ready…";
export const STAGE_EXPORTING = "Exporting models…";

/** `<worktreeRoot>/<projectId>/_assets`. */
export const assetsWorktreeFor = (worktreeRoot: string, projectId: string): string => resolve(worktreeRoot, projectId, "_assets");

/** Exports models from a prepared Unity project into `outDir`; `only` limits it to one model (key, name or file stem). */
export type ModelExporter = (projectPath: string, outDir: string, signal?: AbortSignal, only?: string) => Promise<ModelExportResult>;

export interface AssetsServiceDeps {
  store: Pick<Store, "projects" | "workers">;
  enginePackFor: (p: Project) => EnginePack | null;
  /** Worktrees live under `<worktreeRoot>/<projectId>/` (`_integrate`, `_assets`). */
  worktreeRoot: string;
  /** `<userData>/assets`. Exports go in `<assetsDir>/<projectId>/export/`. */
  assetsDir: string;
  git?: (repoPath: string) => GitClient;
  exporter?: ModelExporter;
  emit?: (u: AssetExportUpdate) => void;
  now?: () => Date;
}

export interface AssetsService {
  index(projectId: string): Promise<AssetIndex>;
  file(projectId: string, relPath: string): Promise<AssetFile>;
  /** Starts (or joins) the project's export; resolves when it finishes. Never rejects. */
  export(projectId: string): Promise<AssetExportResult>;
  exportDir(projectId: string): string;
  /**
   * Before/after copies of one asset for a quick change (asset-edit): files are copied from dev and the worker's copy;
   * exported models are exported again, one model only, from the worker's worktree (and from dev when not exported yet).
   * Outputs go under `<assetsDir>/<projectId>/preview/<workerId>/`. Unity failures come back as `error`.
   */
  previewChange(projectId: string, workerId: number, assetPath: string): Promise<AssetChangePreview>;
  previewDir(projectId: string): string;
  /** What the game's C# seems to build that the exported models don't show. Reads files only: no Unity, no changes. */
  coverage(projectId: string): Promise<ModelCoverage>;
}

/** Worker states whose copy can be previewed (the worker has stopped changing it). */
const PREVIEWABLE: ReadonlySet<Worker["state"]> = new Set(["done", "merged", "failed"]);

export class AssetsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssetsError";
  }
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function createAssetsService(deps: AssetsServiceDeps): AssetsService {
  const now = deps.now ?? (() => new Date());
  const gitFor = deps.git ?? ((p: string) => realGit(p));
  const run = createUnityBatchRunner();
  const exporter: ModelExporter =
    deps.exporter ?? ((projectPath, outDir, signal, only) => exportUnityModels(projectPath, outDir, run, { signal, only }));
  const running = new Map<string, Promise<AssetExportResult>>();
  const previews = new Map<number, Promise<AssetChangePreview>>();
  // One user of the `_assets` worktree at a time (a full export or a preview's "before").
  const assetsLocks = new Map<string, Promise<unknown>>();
  const withAssetsLock = <T>(projectId: string, fn: () => Promise<T>): Promise<T> => {
    const prev = assetsLocks.get(projectId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tail = next.catch(() => {});
    assetsLocks.set(projectId, tail);
    void tail.then(() => {
      if (assetsLocks.get(projectId) === tail) assetsLocks.delete(projectId);
    });
    return next;
  };

  const project = (id: string): Project => {
    const p = deps.store.projects.get(id);
    if (!p) throw new AssetsError(`Project ${id} not found.`);
    return p;
  };
  const projectDir = (id: string): string => join(deps.assetsDir, id);
  const exportDir = (id: string): string => join(projectDir(id), "export");
  const previewDir = (id: string): string => join(projectDir(id), "preview");
  const lastExportFile = (id: string): string => join(projectDir(id), "last-export.json");

  const emit = (u: AssetExportUpdate): void => {
    try {
      deps.emit?.(u);
    } catch {
      // a closed window must not break the export
    }
  };

  async function lastExport(id: string): Promise<AssetExportResult | null> {
    try {
      const r = JSON.parse(await readFile(lastExportFile(id), "utf8")) as AssetExportResult;
      return typeof r?.ok === "boolean" ? r : null;
    } catch {
      return null;
    }
  }

  const unityPack = (p: Project): EnginePack => {
    const pack = deps.enginePackFor(p);
    if (!pack || p.engine !== "unity") throw new AssetsError(`${PRODUCT_NAME} can only export models from Unity projects.`);
    const refusal = pack.runRefusal?.(); // mac-core: before any copy is made
    if (refusal) throw new AssetsError(refusal);
    return pack;
  };

  /** Seeds Library/ (the slow part of a first Unity open): from the merge copy when it has one, else the main checkout. */
  async function seedLibrary(p: Project, pack: EnginePack, worktree: string): Promise<void> {
    if (existsSync(join(worktree, "Library"))) return;
    const integrate = integrationPathFor(deps.worktreeRoot, p.id);
    await pack.prepareWorktree(existsSync(join(integrate, "Library")) ? integrate : p.path, worktree);
  }

  /** The `_assets` worktree on a clean detached dev, seeded. */
  async function prepareAssetsWorktree(p: Project, pack: EnginePack): Promise<string> {
    const path = assetsWorktreeFor(deps.worktreeRoot, p.id);
    // A previous run can leave tracked changes behind (Unity touches files): drop them so dev checks out cleanly.
    if (existsSync(path)) await gitFor(path).run(["reset", "-q", "--hard"]).catch(() => {});
    const worktree = await ensureIntegrationWorktreeAt(gitFor, p, null, path);
    await seedLibrary(p, pack, worktree);
    return worktree;
  }

  async function resetAssetsWorktree(worktree: string): Promise<void> {
    try {
      const g = gitFor(worktree);
      await g.run(["reset", "-q", "--hard"]);
      await g.run(["checkout", "-q", "--detach", "-f", "dev"]);
    } catch {
      // the next export resets it again
    }
  }

  async function exportNow(p: Project): Promise<AssetExportResult> {
    const stage = (s: string): void => emit({ projectId: p.id, stage: s });
    let worktree: string | null = null;
    let result: AssetExportResult;
    try {
      const pack = unityPack(p);
      stage(STAGE_PREPARING);
      worktree = await prepareAssetsWorktree(p, pack);

      stage(STAGE_EXPORTING);
      const fresh = join(projectDir(p.id), "export-new");
      await rm(fresh, { recursive: true, force: true });
      await mkdir(fresh, { recursive: true });
      const r = await exporter(worktree, fresh, undefined);
      if (!r.ok) {
        await rm(fresh, { recursive: true, force: true });
        result = { ok: false, count: 0, error: r.error ?? "Unity couldn't export the models.", logPath: r.logPath, finishedAt: now().toISOString(), ...(r.note ? { note: r.note } : {}) };
      } else {
        // Keep Unity's log next to the export: the worktree's copy is overwritten by the next run.
        if (r.logPath && existsSync(r.logPath)) {
          await writeFile(join(fresh, "unity-export.log"), await readFile(r.logPath)).catch(() => {});
        }
        await rm(exportDir(p.id), { recursive: true, force: true });
        await rename(fresh, exportDir(p.id));
        const kept = join(exportDir(p.id), "unity-export.log");
        result = { ok: true, count: r.count, ...(r.failed ? { failed: r.failed } : {}), logPath: existsSync(kept) ? kept : r.logPath, finishedAt: now().toISOString(), ...(r.note ? { note: r.note } : {}) };
      }
    } catch (e) {
      result = { ok: false, count: 0, error: e instanceof AssetsError ? e.message : `Something went wrong while exporting: ${message(e)}`, finishedAt: now().toISOString() };
    } finally {
      if (worktree) await resetAssetsWorktree(worktree);
    }
    try {
      await mkdir(projectDir(p.id), { recursive: true });
      await writeFile(lastExportFile(p.id), JSON.stringify(result), "utf8");
    } catch {
      // the result still reaches the window
    }
    emit({ projectId: p.id, done: result });
    return result;
  }

  // ---------- change previews (asset-edit) ----------

  /** Tracked files with changes in a worktree (porcelain paths). */
  async function changedTracked(worktree: string): Promise<Set<string>> {
    try {
      const out = await gitFor(worktree).run(["status", "--porcelain", "--untracked-files=no"]);
      return new Set(out.split(/\r?\n/).filter((l) => l.length > 3).map((l) => l.slice(3).trim()));
    } catch {
      return new Set();
    }
  }

  /** The exported entry matching the dev model: same provider key, else same file, else the only one. */
  function pickEntry(entries: ManifestEntry[] | null, dev: ManifestEntry | undefined, file: string): ManifestEntry | undefined {
    if (!entries?.length) return undefined;
    return (
      (dev?.providerKey ? entries.find((e) => e.providerKey === dev.providerKey) : undefined) ??
      entries.find((e) => e.file.toLowerCase() === file.toLowerCase()) ??
      (entries.length === 1 ? entries[0] : undefined)
    );
  }

  const isFile = async (path: string): Promise<boolean> => {
    try {
      return (await stat(path)).isFile();
    } catch {
      return false;
    }
  };

  async function previewFiles(p: Project, w: Worker, worktree: string, assetPath: string, out: string, rel: string): Promise<AssetChangePreview> {
    const before = resolveAssetPath(p.path, null, assetPath);
    const after = resolveAssetPath(worktree, null, assetPath);
    const name = basename(after);
    const result: AssetChangePreview = { ok: true, count: 0, finishedAt: now().toISOString() };
    for (const [side, src] of [["before", before], ["after", after]] as const) {
      if (!(await isFile(src))) continue;
      await mkdir(join(out, side), { recursive: true });
      await copyFile(src, join(out, side, name));
      result[side] = `${rel}/${side}/${name}`;
      result.count++;
    }
    if (!result.after) return { ...result, ok: false, error: `${w.slug} doesn't have this file any more. It may have been moved or deleted.` };
    return result;
  }

  async function previewModel(p: Project, w: Worker, worktree: string, assetPath: string, out: string, rel: string): Promise<AssetChangePreview> {
    const file = assetPath.slice("export/".length);
    if (!/^[^/\\]+\.glb$/i.test(file)) throw new AssetPathError();
    const refusal = deps.enginePackFor(p)?.runRefusal?.();
    if (refusal) return { ok: false, count: 0, error: refusal, finishedAt: now().toISOString() };
    const pack = unityPack(p);
    const dev = (await readManifest(exportDir(p.id)))?.find((e) => e.file.toLowerCase() === file.toLowerCase());
    const only = dev?.providerKey || (dev ? `${dev.area}/${dev.name}` : file.replace(/\.glb$/i, ""));
    const finishedAt = (): string => now().toISOString();

    // After: the worker's own copy. Workers get Library/ seeded when they start; seed it here if it's missing.
    await seedLibrary(p, pack, worktree);
    const touched = await changedTracked(worktree);
    const afterDir = join(out, "after");
    let r: ModelExportResult;
    try {
      r = await exporter(worktree, afterDir, undefined, only);
    } finally {
      // Unity can rewrite tracked files (settings, package locks): put back any the export changed in the worker's copy.
      const changed = [...(await changedTracked(worktree))].filter((f) => !touched.has(f));
      if (changed.length) await gitFor(worktree).run(["checkout", "-q", "HEAD", "--", ...changed]).catch(() => {});
    }
    if (!r.ok) return { ok: false, count: 0, error: r.error ?? "Unity couldn't export the model.", logPath: r.logPath, finishedAt: finishedAt() };
    const picked = pickEntry(await readManifest(afterDir), dev, file);
    if (!picked) {
      const failure = (await readFailures(afterDir)).find((f) => f.key === only);
      return {
        ok: false,
        count: 0,
        error: failure
          ? `Unity couldn't build this model in ${w.slug}'s copy: ${failure.reason}`
          : `Unity didn't find this model in ${w.slug}'s copy. It may have been renamed.`,
        logPath: r.logPath,
        finishedAt: finishedAt(),
      };
    }
    const result: AssetChangePreview = { ok: true, count: 1, after: `${rel}/after/${picked.file}`, logPath: r.logPath, finishedAt: finishedAt() };

    // Before: the model as dev has it: the last export when it has this file, else a one-model export of dev in _assets.
    const exported = join(exportDir(p.id), file);
    if (await isFile(exported)) {
      await mkdir(join(out, "before"), { recursive: true });
      await copyFile(exported, join(out, "before", file));
      result.before = `${rel}/before/${file}`;
      result.count++;
    } else {
      const beforeDir = join(out, "before");
      const b = await withAssetsLock(p.id, async () => {
        const wt = await prepareAssetsWorktree(p, pack);
        try {
          return await exporter(wt, beforeDir, undefined, only);
        } finally {
          await resetAssetsWorktree(wt);
        }
      });
      const bp = b.ok ? pickEntry(await readManifest(beforeDir), dev, file) : undefined;
      if (bp) {
        result.before = `${rel}/before/${bp.file}`;
        result.count++;
      }
    }
    return result;
  }

  async function previewNow(p: Project, w: Worker, assetPath: string): Promise<AssetChangePreview> {
    const worktree = w.worktree;
    if (!worktree || !existsSync(worktree)) throw new AssetsError(`${w.slug}'s copy isn't there any more, so there's nothing to preview.`);
    const parts = assetPath.replace(/\\/g, "/").split("/");
    if (parts[0] !== "Assets" && parts[0] !== "export") throw new AssetPathError();
    const out = join(previewDir(p.id), String(w.id));
    const rel = `preview/${w.id}`;
    await rm(out, { recursive: true, force: true });
    await mkdir(out, { recursive: true });
    return parts[0] === "Assets" ? previewFiles(p, w, worktree, assetPath, out, rel) : previewModel(p, w, worktree, assetPath, out, rel);
  }

  return {
    async index(projectId) {
      const p = project(projectId);
      const idx = await scanAssets({ projectId: p.id, projectRoot: p.path, exportDir: exportDir(p.id), now });
      return { ...idx, lastExport: await lastExport(p.id), exporting: running.has(p.id), exportFailures: await readFailures(exportDir(p.id)) };
    },

    async coverage(projectId) {
      const p = project(projectId);
      if (p.engine !== "unity") return { projectId: p.id, missing: [], aboutMissing: 0, hasProvider: false, readyToExport: false, truncated: false };
      const [scan, manifest] = await Promise.all([scanModelCode(p.path), readManifest(exportDir(p.id))]);
      const failed = await readFailures(exportDir(p.id));
      const exported = manifest ?? [];
      // A model that failed isn't missing from the provider: the view lists it with its reason instead.
      const names = [...exported.map((m) => m.name), ...failed.map((f) => f.key.split("/").at(-1) ?? f.key)];
      const fromCode = exported.some((m) => m.source === "code") || failed.some((f) => f.source === "code");
      return {
        projectId: p.id,
        ...missingModels(scan, names),
        hasProvider: scan.hasProvider,
        readyToExport: scan.hasProvider && !fromCode,
        truncated: scan.truncated,
      };
    },

    async file(projectId, relPath) {
      const p = project(projectId);
      return readAssetFile(p.path, exportDir(p.id), relPath, undefined, previewDir(p.id));
    },

    export(projectId) {
      let p: Project;
      try {
        p = project(projectId);
      } catch (e) {
        return Promise.resolve({ ok: false, count: 0, error: message(e) });
      }
      const existing = running.get(p.id);
      if (existing) return existing;
      const job = withAssetsLock(p.id, () => exportNow(p)).finally(() => running.delete(p.id));
      running.set(p.id, job);
      return job;
    },

    exportDir,
    previewDir,

    async previewChange(projectId, workerId, assetPath) {
      const p = project(projectId);
      const w = deps.store.workers.get(workerId);
      if (!w || w.project !== p.id) throw new AssetsError(`Change ${workerId} isn't part of this project.`);
      if (w.state === "removed") throw new AssetsError(`${w.slug} was thrown away, so there's nothing to preview.`);
      if (!PREVIEWABLE.has(w.state)) throw new AssetsError("Your Claude is still working on this change. Preview it when it's done.");
      const existing = previews.get(w.id);
      if (existing) return existing;
      const job = previewNow(p, w, assetPath).finally(() => previews.delete(w.id));
      previews.set(w.id, job);
      return job;
    },

  };
}
