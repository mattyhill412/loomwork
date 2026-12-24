import type { ComponentType } from "react";
import { onDemand, type OnDemand } from "../lib/onDemand";
import type { ViewId } from "../shell/views";
import DesignDocView from "./doc";

// The Design view is what the window opens on, so it's in the startup bundle. The rest load when first opened,
// or while the window is idle (preloadViews).
const LAZY_VIEWS = {
  workers: onDemand(() => import("./workers")),
  history: onDemand(() => import("./history")),
  chat: onDemand(() => import("./chat")),
  git: onDemand(() => import("./git")),
  builds: onDemand(() => import("./builds")),
  code: onDemand(() => import("./code")),
  assets: onDemand(() => import("./assets")),
  publish: onDemand(() => import("./publish")),
  usage: onDemand(() => import("./usage")),
  engine: onDemand(() => import("./engine")),
  settings: onDemand(() => import("./settings")),
} satisfies Record<Exclude<ViewId, "doc">, OnDemand>;

/** Which component renders each view. Each folder default-exports its view. */
export const VIEW_COMPONENTS: Record<ViewId, ComponentType> = { doc: DesignDocView, ...LAZY_VIEWS };

/** Loads every view's code, one at a time so the window stays responsive. */
export async function preloadViews(): Promise<void> {
  for (const v of Object.values(LAZY_VIEWS)) await v.preload();
}
