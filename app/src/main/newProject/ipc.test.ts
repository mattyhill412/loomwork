import { describe, expect, it, vi } from "vitest";
import { NewProjectChannels, type NewProjectRun } from "@shared/wave12";
import { registerNewProjectIpc } from "./ipc";
import type { NewProjectService } from "./service";

function setup() {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
  let push: ((r: NewProjectRun) => void) | null = null;
  const svc = {
    options: vi.fn().mockResolvedValue({ defaultLocation: "D:/games" }),
    templates: vi.fn().mockResolvedValue([]),
    checkPath: vi.fn().mockResolvedValue({ ok: true }),
    create: vi.fn().mockImplementation(async (r) => ({ id: "r", request: r })),
    retry: vi.fn().mockResolvedValue({}),
    deleteFolder: vi.fn().mockResolvedValue({}),
    get: vi.fn(),
    settled: vi.fn(),
    onUpdate: vi.fn().mockImplementation((l) => {
      push = l;
      return () => {};
    }),
  } as unknown as NewProjectService;
  const sent: unknown[] = [];
  const win = { isDestroyed: () => false, webContents: { send: (c: string, p: unknown) => sent.push([c, p]) } };
  const pick = vi.fn().mockResolvedValue("E:/picked");
  registerNewProjectIpc({ handle: (c, l) => handlers.set(c, l) }, svc, { getAllWindows: () => [win] }, pick);
  const call = async (c: string, ...a: unknown[]) => handlers.get(c)!(null, ...a);
  return { svc, call, sent, pick, push: (r: NewProjectRun) => push!(r) };
}

describe("newProject ipc", () => {
  it("validates the request and passes it on", async () => {
    const { svc, call } = setup();
    await expect(call(NewProjectChannels.create, null)).rejects.toThrow(/missing/);
    await expect(call(NewProjectChannels.create, { name: "a", location: "b", engine: "unity", editorVersion: "6", template: 3 })).rejects.toThrow(/template/);
    await call(NewProjectChannels.create, { name: "a", location: "b", engine: "unity", editorVersion: "6", template: null, designDoc: "d", extra: 1 });
    expect(svc.create).toHaveBeenCalledWith({ name: "a", location: "b", engine: "unity", editorVersion: "6", template: null, designDoc: "d" });
    await expect(call(NewProjectChannels.retry, "")).rejects.toThrow(/non-empty/);
  });

  it("opens the picker at the default location and pushes updates to windows", async () => {
    const { call, pick, push, sent } = setup();
    expect(await call(NewProjectChannels.pickLocation)).toBe("E:/picked");
    expect(pick).toHaveBeenCalledWith(null, "D:/games");
    push({ id: "r" } as NewProjectRun);
    expect(sent).toEqual([[NewProjectChannels.update, { id: "r" }]]);
  });
});
