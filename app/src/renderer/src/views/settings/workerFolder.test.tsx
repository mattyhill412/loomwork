// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";

let api: MockBridge;
const DEF = "C:/Users/me/gl-worktrees";

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
  api.worktreeRootInfo.mockResolvedValue({ current: DEF, isDefault: true, defaultPath: DEF });
});
afterEach(() => cleanup());

const card = async (): Promise<HTMLElement> => {
  render(<Shell initialView="settings" />);
  const c = await screen.findByTestId("worker-folder");
  await act(async () => {});
  return c;
};

describe("Worker folder card", () => {
  it("shows the default folder with the Unity path note", async () => {
    const c = await card();
    expect(within(c).getByTestId("worker-folder-current").textContent).toContain(DEF);
    expect(within(c).getByText("Default")).toBeTruthy();
    expect(c.textContent).toContain("Short paths work best for Unity (long paths can break builds).");
    expect((within(c).getByRole("button", { name: "Reset to default" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Change… picks a folder and writes the setting", async () => {
    api.pickFolder.mockResolvedValue("E:/w");
    const c = await card();
    api.worktreeRootInfo.mockResolvedValue({ current: "E:/w", isDefault: false, defaultPath: DEF });
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Change…" })));
    expect(api.settingsSet).toHaveBeenCalledWith("worktreeRoot", "E:/w");
    expect(within(c).getByTestId("worker-folder-current").textContent).toBe("E:/w");
    expect(within(c).getByText(DEF)).toBeTruthy();
  });

  it("does nothing when the picker is cancelled", async () => {
    const c = await card();
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Change…" })));
    expect(api.settingsSet).not.toHaveBeenCalled();
  });

  it("Reset to default clears the setting", async () => {
    api.worktreeRootInfo.mockResolvedValue({ current: "E:/w", isDefault: false, defaultPath: DEF });
    const c = await card();
    api.worktreeRootInfo.mockResolvedValue({ current: DEF, isDefault: true, defaultPath: DEF });
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Reset to default" })));
    expect(api.settingsSet).toHaveBeenCalledWith("worktreeRoot", null);
    expect(within(c).getByTestId("worker-folder-current").textContent).toContain(DEF);
  });
});
