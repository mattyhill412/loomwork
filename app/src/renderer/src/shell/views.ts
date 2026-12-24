// The views the rail can switch between, in rail order. Later waves replace each view's contents, not this list.
export const VIEW_IDS = ["doc", "workers", "history", "chat", "git", "builds", "code", "assets", "publish", "usage", "engine", "settings"] as const;

export type ViewId = (typeof VIEW_IDS)[number];

export interface ViewMeta {
  id: ViewId;
  /** Short rail label. */
  label: string;
  /** Full title (rail tooltip and view heading). */
  title: string;
  /** When the real view lands, from docs/build-plan.md. */
  comingIn: string;
  /** What the real view will do, in one line. */
  summary: string;
  /** Pinned to the bottom of the rail. */
  bottom?: boolean;
}

export const VIEWS: Record<ViewId, ViewMeta> = {
  doc: { id: "doc", label: "Design", title: "Design doc", comingIn: "wave 2", summary: "Waves, the doc editor and the commander's questions and plan." },
  workers: { id: "workers", label: "Workers", title: "Workers", comingIn: "wave 2", summary: "Live worker logs, Blocked questions, slots, memory and usage." },
  history: { id: "history", label: "History", title: "History", comingIn: "wave 2", summary: "Every wave and every merge, as a timeline." },
  chat: { id: "chat", label: "Research", title: "Research", comingIn: "wave 4", summary: "Research notes, questions and ideas outside the project, with web search, saved like any chat." },
  git: { id: "git", label: "Git", title: "Git and GitHub", comingIn: "wave 3", summary: "Branches, version branches, commits, uncommitted changes and GitHub sign-in." },
  builds: { id: "builds", label: "Builds", title: "Builds and play-tests", comingIn: "wave 3", summary: "Playable builds with size, test counts and screenshots." },
  code: { id: "code", label: "Code", title: "Code", comingIn: "wave 4", summary: "A read-only code editor with plain-English highlights and a detailed look." },
  assets: { id: "assets", label: "Assets", title: "Assets", comingIn: "wave 4", summary: "Browse meshes and sprites by part of the game in a 3D and 2D viewer." },
  publish: { id: "publish", label: "Release", title: "Release a version", comingIn: "a later wave", summary: "itch.io first, then Steam and Epic." },
  usage: { id: "usage", label: "Usage", title: "Usage", comingIn: "wave 8", summary: "How much of your AI plan you've used, by window, day, project and model." },
  engine: { id: "engine", label: "Engine", title: "Engine and editor", comingIn: "wave 2", summary: "The Unity engine pack: compile check, test runner and editor bridge." },
  settings: { id: "settings", label: "Settings", title: "Studio settings", comingIn: "wave 2", summary: "Worker limits, models, builds and Claude Code sign-in status.", bottom: true },
};

export function isViewId(value: unknown): value is ViewId {
  return typeof value === "string" && (VIEW_IDS as readonly string[]).includes(value);
}
