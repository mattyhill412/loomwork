// Pure helpers for the Assets view: kind groups, filtering, area counts, labels.
import type { AssetInfo, AssetKind } from "@shared/wave6";

export type KindFilter = "all" | "models" | "images" | "materials" | "audio";

export const KIND_FILTERS: { id: KindFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "models", label: "Models" },
  { id: "images", label: "Images" },
  { id: "materials", label: "Materials" },
  { id: "audio", label: "Audio" },
];

const GROUP: Record<AssetKind, KindFilter | null> = {
  model: "models",
  texture: "images",
  sprite: "images",
  material: "materials",
  audio: "audio",
  prefab: null,
  scene: null,
  other: null,
};

/** Where an asset comes from: a model exported from code, a prefab or a scene, or a file in Assets/. */
export type SourceFilter = "any" | "code" | "prefab" | "scene" | "file";

export const SOURCE_FILTERS: { id: SourceFilter; label: string }[] = [
  { id: "any", label: "From anywhere" },
  { id: "code", label: "Built in code" },
  { id: "prefab", label: "From a prefab" },
  { id: "scene", label: "From a scene" },
  { id: "file", label: "Files" },
];

export const sourceOf = (a: AssetInfo): Exclude<SourceFilter, "any"> => (a.source === "export" ? (a.exportSource ?? "code") : "file");

export const ALL_AREAS = "__all__";

/** Unity data files (.asset ScriptableObjects): game data, not art. Hidden unless "Show data files" is on. */
export const isDataFile = (a: AssetInfo): boolean => a.source !== "export" && a.ext.toLowerCase() === "asset";

/** Remembered (per machine) under greenlight.layout.<key>. */
export const SHOW_DATA_FILES_KEY = "assets.showDataFiles";

export function matches(a: AssetInfo, kind: KindFilter, text: string, showData = true, source: SourceFilter = "any"): boolean {
  if (!showData && isDataFile(a)) return false;
  if (kind !== "all" && GROUP[a.kind] !== kind) return false;
  if (source !== "any" && sourceOf(a) !== source) return false;
  if (!text.trim()) return true;
  // Every word has to be somewhere in the name, path or area: "frog enem" finds Enemies/Frog Boss.
  const all = `${a.name}\n${a.path}\n${a.area}`.toLowerCase();
  return text.toLowerCase().split(/\s+/).every((w) => all.includes(w));
}

const byText = new Intl.Collator().compare;

/** Assets passing the kind, text and source filters (and the data-file toggle), in one area (or all). Exported models first, then by name. */
export function visibleAssets(assets: AssetInfo[], area: string, kind: KindFilter, text: string, showData = true, source: SourceFilter = "any"): AssetInfo[] {
  return assets
    .filter((a) => (area === ALL_AREAS || a.area === area) && matches(a, kind, text, showData, source))
    .sort((x, y) => Number(y.source === "export") - Number(x.source === "export") || byText(x.name, y.name) || byText(x.path, y.path));
}

/** How many assets pass the filters in each area. */
export function areaCounts(assets: AssetInfo[], kind: KindFilter, text: string, showData = true, source: SourceFilter = "any"): Map<string, number> {
  const counts = new Map<string, number>();
  for (const a of assets) if (matches(a, kind, text, showData, source)) counts.set(a.area, (counts.get(a.area) ?? 0) + 1);
  return counts;
}

export const KIND_LABEL: Record<AssetKind, string> = {
  model: "Model",
  texture: "Image",
  sprite: "Sprite",
  material: "Material",
  audio: "Sound",
  prefab: "Prefab",
  scene: "Scene",
  other: "File",
};

/** How many data files a scan holds (the toggle only shows when there are some). */
export const dataFileCount = (assets: AssetInfo[]): number => assets.reduce((n, a) => n + (isDataFile(a) ? 1 : 0), 0);

export const EXPORT_SOURCE_LABEL = { code: "Built in code", prefab: "From a prefab", scene: "From a scene" } as const;

export function kindLine(a: AssetInfo): string {
  if (a.source === "export") return `Model · ${a.exportSource ? EXPORT_SOURCE_LABEL[a.exportSource].toLowerCase() : "exported"}`;
  if (isDataFile(a)) return `Data file · .${a.ext}`;
  return `${KIND_LABEL[a.kind]} · .${a.ext}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

export function formatWhen(iso: string | undefined | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
