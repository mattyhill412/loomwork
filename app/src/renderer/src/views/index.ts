import type { ComponentType } from "react";
import type { ViewId } from "../shell/views";
import DesignDocView from "./doc";
import WorkersView from "./workers";
import HistoryView from "./history";
import ChatView from "./chat";
import GitView from "./git";
import BuildsView from "./builds";
import CodeView from "./code";
import AssetsView from "./assets";
import PublishView from "./publish";
import UsageView from "./usage";
import EngineView from "./engine";
import SettingsView from "./settings";

/** Which component renders each view. Each folder default-exports its view. */
export const VIEW_COMPONENTS: Record<ViewId, ComponentType> = {
  doc: DesignDocView,
  workers: WorkersView,
  history: HistoryView,
  chat: ChatView,
  git: GitView,
  builds: BuildsView,
  code: CodeView,
  assets: AssetsView,
  publish: PublishView,
  usage: UsageView,
  engine: EngineView,
  settings: SettingsView,
};
