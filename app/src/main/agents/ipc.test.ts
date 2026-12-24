import { describe, expect, it, vi } from "vitest";
import { AgentChannels, type AgentEventMessage } from "@shared/ipc";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() }, BrowserWindow: { getAllWindows: () => [] } }));

const { registerAgentIpc } = await import("./ipc");
const { AgentRegistry } = await import("./registry");

describe("registerAgentIpc", () => {
  it("registers handlers and forwards registry events", async () => {
    const handlers = new Map<string, (...a: unknown[]) => unknown>();
    const sent: [string, AgentEventMessage][] = [];
    const listeners: ((m: AgentEventMessage) => void)[] = [];
    const registry = new AgentRegistry();
    vi.spyOn(registry, "onEvent").mockImplementation((l) => {
      listeners.push(l);
      return () => true;
    });
    registerAgentIpc({
      logsDir: "C:\\l",
      registry,
      ipc: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => void handlers.set(ch, fn) } as never,
      broadcast: (ch, m) => sent.push([ch, m]),
      find: async () => ({ found: true, path: "C:\\claude.exe", version: "1" }),
      signedIn: async () => ({ status: "signed-in" }),
    });
    expect([...handlers.keys()].sort()).toEqual([AgentChannels.checkSignedIn, AgentChannels.findClaude, AgentChannels.list].sort());
    expect(await handlers.get(AgentChannels.checkSignedIn)!()).toEqual({ status: "signed-in" });
    expect(await handlers.get(AgentChannels.list)!()).toEqual([]);
    listeners.forEach((l) => l({ agentId: "a", event: { kind: "text", text: "hi" } }));
    expect(sent).toEqual([[AgentChannels.event, { agentId: "a", event: { kind: "text", text: "hi" } }]]);
  });
});
