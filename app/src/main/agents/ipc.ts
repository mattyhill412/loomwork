import { BrowserWindow, ipcMain } from "electron";
import { AgentChannels, type AgentEventMessage, type ClaudeInfo, type SignInStatus } from "@shared/ipc";
import { checkSignedIn } from "./auth";
import { findClaude } from "./findClaude";
import { AgentRegistry } from "./registry";

export interface AgentIpcDeps {
  logsDir: string;
  registry?: AgentRegistry;
  ipc?: Pick<typeof ipcMain, "handle">;
  broadcast?: (channel: string, msg: AgentEventMessage) => void;
  find?: () => Promise<ClaudeInfo>;
  signedIn?: (path: string) => Promise<SignInStatus>;
}

export interface AgentIpc {
  registry: AgentRegistry;
  logsDir: string;
}

const broadcastToWindows = (channel: string, msg: AgentEventMessage): void => {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, msg);
};

/** Registers the agents:* IPC handlers and forwards registry events on agents:event. */
export function registerAgentIpc(deps: AgentIpcDeps): AgentIpc {
  const registry = deps.registry ?? new AgentRegistry();
  const ipc = deps.ipc ?? ipcMain;
  const broadcast = deps.broadcast ?? broadcastToWindows;
  const find = deps.find ?? (() => findClaude());
  const signedIn = deps.signedIn ?? ((path: string) => checkSignedIn({ path }));

  ipc.handle(AgentChannels.findClaude, () => find());
  ipc.handle(AgentChannels.checkSignedIn, async (): Promise<SignInStatus> => {
    const info = await find();
    if (!info.found) return { status: "unknown", detail: "claude not found" };
    return signedIn(info.path);
  });
  ipc.handle(AgentChannels.list, () => registry.list());
  registry.onEvent((msg) => broadcast(AgentChannels.event, msg));
  return { registry, logsDir: deps.logsDir };
}
