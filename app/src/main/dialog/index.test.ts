import { describe, expect, it, vi } from "vitest";
import { DialogChannels } from "@shared/ipc";
import { registerDialogIpc, type IpcMainLike, type ShowOpenDialog } from "./index";

function setup(show: ShowOpenDialog): (...args: unknown[]) => Promise<unknown> {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc: IpcMainLike = { handle: (ch, fn) => void handlers.set(ch, fn) };
  registerDialogIpc(ipc, show);
  const fn = handlers.get(DialogChannels.pickFolder)!;
  return async (...args) => fn({ sender: null }, ...args);
}

describe("dialog:pickFolder", () => {
  it("asks for a directory and returns the chosen path", async () => {
    const show = vi.fn<ShowOpenDialog>().mockResolvedValue({ canceled: false, filePaths: ["D:\games\demo"] });
    const call = setup(show);
    expect(await call()).toBe("D:\games\demo");
    expect(show.mock.calls[0]![1].properties).toEqual(["openDirectory"]);
  });

  it("returns null when cancelled or empty", async () => {
    expect(await setup(vi.fn<ShowOpenDialog>().mockResolvedValue({ canceled: true, filePaths: [] }))()).toBeNull();
    expect(await setup(vi.fn<ShowOpenDialog>().mockResolvedValue({ canceled: false, filePaths: [] }))()).toBeNull();
  });
});
