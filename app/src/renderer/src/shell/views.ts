// The views the rail can switch between, in rail order. Each view's contents live in views/<id>.
export const VIEW_IDS = ["doc", "workers", "history", "chat", "git", "builds", "code", "assets", "publish", "usage", "engine", "settings"] as const;

export type ViewId = (typeof VIEW_IDS)[number];

export interface ViewMeta {
  id: ViewId;
  /** Short rail label. */
  label: string;
  /** Full title (rail tooltip and view heading). */
  title: string;
  /** Pinned to the bottom of the rail. */
  bottom?: boolean;
}

export const VIEWS: Record<ViewId, ViewMeta> = {
  doc: { id: "doc", label: "Design", title: "Design doc" },
  workers: { id: "workers", label: "Workers", title: "Workers" },
  history: { id: "history", label: "History", title: "History" },
  chat: { id: "chat", label: "Research", title: "Research" },
  git: { id: "git", label: "Git", title: "Git and GitHub" },
  builds: { id: "builds", label: "Builds", title: "Builds and play-tests" },
  code: { id: "code", label: "Code", title: "Code" },
  assets: { id: "assets", label: "Assets", title: "Assets" },
  publish: { id: "publish", label: "Release", title: "Release a version" },
  usage: { id: "usage", label: "Usage", title: "Usage" },
  engine: { id: "engine", label: "Engine", title: "Engine and editor" },
  settings: { id: "settings", label: "Settings", title: "Studio settings", bottom: true },
};

export function isViewId(value: unknown): value is ViewId {
  return typeof value === "string" && (VIEW_IDS as readonly string[]).includes(value);
}
