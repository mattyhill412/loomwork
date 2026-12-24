// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installBridge, type MockBridge } from "../../test/mockBridge";
import { UnityCard } from "./UnityCard";

let api: MockBridge;
beforeEach(() => {
  api = installBridge();
});
afterEach(() => cleanup());

const card = async (): Promise<HTMLElement> => {
  render(<UnityCard />);
  const c = await screen.findByTestId("unity-settings");
  await act(async () => {});
  return c;
};
const SECOND = "Run PlayMode tests in a second copy at the same time";
const box = (c: HTMLElement, name: string) => within(c).getByRole("textbox", { name }) as HTMLInputElement;

describe("Unity card", () => {
  it("shows the defaults as placeholders, empty boxes and the second copy on", async () => {
    const c = await card();
    expect(within(c).getByText("If Unity takes longer than this, Loomwork stops it and tells you.")).toBeTruthy();
    expect(box(c, "Compile check").placeholder).toBe("20");
    expect(box(c, "Tests (per platform)").placeholder).toBe("45");
    expect(box(c, "Build").placeholder).toBe("60");
    expect(box(c, "Build").value).toBe("");
    expect((within(c).getByRole("checkbox", { name: SECOND }) as HTMLInputElement).checked).toBe(true);
    expect(within(c).getByText(/uses about twice the memory/)).toBeTruthy();
    expect((within(c).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows stored limits", async () => {
    api.unitySettingsGet.mockResolvedValue({ timeoutMinutes: { compile: 5, tests: null, build: 90 }, parallelTests: false });
    const c = await card();
    expect(box(c, "Compile check").value).toBe("5");
    expect(box(c, "Build").value).toBe("90");
    expect((within(c).getByRole("checkbox", { name: SECOND }) as HTMLInputElement).checked).toBe(false);
  });

  it("validates whole minutes from 1 to 600, inline, and blocks Save", async () => {
    const c = await card();
    const save = within(c).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    for (const [bad, msg] of [["0", /1 to 600/], ["601", /1 to 600/], ["2.5", /whole minutes/], ["abc", /whole minutes/]] as const) {
      fireEvent.change(box(c, "Tests (per platform)"), { target: { value: bad } });
      expect(within(c).getByTestId("unity-timeout-error-tests").textContent).toMatch(msg);
      expect(save.disabled).toBe(true);
    }
    fireEvent.change(box(c, "Tests (per platform)"), { target: { value: "600" } });
    expect(within(c).queryByTestId("unity-timeout-error-tests")).toBeNull();
    expect(save.disabled).toBe(false);
  });

  it("saves typed limits, empty ones as the default", async () => {
    const c = await card();
    fireEvent.change(box(c, "Compile check"), { target: { value: "30" } });
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Save" })));
    expect(api.unitySettingsSave).toHaveBeenCalledWith({ timeoutMinutes: { compile: 30, tests: null, build: null }, parallelTests: true });
    expect(within(c).getByText("Time limits saved.")).toBeTruthy();
  });

  it("resets to defaults", async () => {
    api.unitySettingsGet.mockResolvedValue({ timeoutMinutes: { compile: 5, tests: 7, build: 90 }, parallelTests: false });
    const c = await card();
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Reset to defaults" })));
    expect(api.unitySettingsSave).toHaveBeenCalledWith({ timeoutMinutes: { compile: null, tests: null, build: null }, parallelTests: false });
    expect(box(c, "Compile check").value).toBe("");
    expect(box(c, "Build").value).toBe("");
  });

  it("turning the second copy off saves it straight away", async () => {
    const c = await card();
    await act(async () => fireEvent.click(within(c).getByRole("checkbox", { name: SECOND })));
    expect(api.unitySettingsSave).toHaveBeenCalledWith({ timeoutMinutes: { compile: null, tests: null, build: null }, parallelTests: false });
    expect((within(c).getByRole("checkbox", { name: SECOND }) as HTMLInputElement).checked).toBe(false);
  });

  it("shows a save error", async () => {
    api.unitySettingsSave.mockRejectedValue(new Error("Time limits must be whole minutes from 1 to 600."));
    const c = await card();
    await act(async () => fireEvent.click(within(c).getByRole("checkbox", { name: SECOND })));
    expect(within(c).getAllByRole("alert").some((a) => /whole minutes/.test(a.textContent ?? ""))).toBe(true);
  });

  // unity-light
  const lowBox = (c: HTMLElement) => within(c).getByRole("checkbox", { name: "Run Unity and workers at lower priority" }) as HTMLInputElement;
  const threads = (c: HTMLElement) => within(c).getByRole("combobox", { name: "Limit Unity's worker threads" }) as HTMLSelectElement;

  it("shows lower priority on and Auto threads by default, with the explanation", async () => {
    const c = await card();
    expect(within(c).getByText("Run Unity and workers at lower priority (keeps your PC responsive)")).toBeTruthy();
    expect(lowBox(c).checked).toBe(true);
    expect(threads(c).value).toBe("auto");
    expect([...threads(c).options].map((o) => o.textContent)).toEqual(["Auto", "2", "4", "8"]);
    expect(within(c).getByText("Fewer threads = slower Unity runs, less load.")).toBeTruthy();
  });

  it("shows stored light settings", async () => {
    api.unityLightGet.mockResolvedValue({ lowPriority: false, jobWorkers: 4 });
    const c = await card();
    expect(lowBox(c).checked).toBe(false);
    expect(threads(c).value).toBe("4");
  });

  it("saves lower priority and the thread limit straight away, without touching the time limits", async () => {
    const c = await card();
    await act(async () => fireEvent.click(lowBox(c)));
    expect(api.unityLightSave).toHaveBeenLastCalledWith({ lowPriority: false, jobWorkers: null });
    expect(lowBox(c).checked).toBe(false);
    expect(within(c).getByText("Lower priority off.")).toBeTruthy();
    await act(async () => fireEvent.change(threads(c), { target: { value: "2" } }));
    expect(api.unityLightSave).toHaveBeenLastCalledWith({ lowPriority: false, jobWorkers: 2 });
    expect(threads(c).value).toBe("2");
    await act(async () => fireEvent.change(threads(c), { target: { value: "auto" } }));
    expect(api.unityLightSave).toHaveBeenLastCalledWith({ lowPriority: false, jobWorkers: null });
    expect(api.unitySettingsSave).not.toHaveBeenCalled();
  });

  it("shows a light settings save error", async () => {
    api.unityLightSave.mockRejectedValue(new Error("Could not save."));
    const c = await card();
    await act(async () => fireEvent.click(lowBox(c)));
    expect(within(c).getAllByRole("alert").some((a) => /Could not save/.test(a.textContent ?? ""))).toBe(true);
    expect(lowBox(c).checked).toBe(true);
  });
});
