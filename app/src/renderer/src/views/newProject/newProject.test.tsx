// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NEW_PROJECT_STEPS, type NewProjectRun } from "@shared/wave12";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { resetSetupGate } from "../projectSetup/SetupGate";
import { formatElapsed, NewProjectDialog } from "./index";

let api: MockBridge;

beforeEach(() => {
  api = installBridge();
  resetSetupGate();
});
afterEach(() => cleanup());

const runWith = (states: NewProjectRun["steps"][number]["state"][], over: Partial<NewProjectRun> = {}): NewProjectRun => ({
  id: "run1",
  request: { name: "Tide Pool", location: "D:/games", engine: "unity", editorVersion: "6000.2.1f1", template: "urp.tgz" },
  path: "D:/games/Tide Pool",
  status: "running",
  steps: NEW_PROJECT_STEPS.map((s, i) => ({ ...s, state: states[i] ?? "pending" })),
  logTail: null,
  project: null,
  ...over,
});

async function openDialog(props: Partial<Parameters<typeof NewProjectDialog>[0]> = {}) {
  const onClose = vi.fn();
  const onOpenProject = vi.fn();
  render(<NewProjectDialog onClose={onClose} onOpenProject={onOpenProject} {...props} />);
  await screen.findByRole("option", { name: "3D (URP)" });
  return { onClose, onOpenProject };
}

const nameBox = (): HTMLInputElement => screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
const createBtn = (): HTMLButtonElement => screen.getByRole("button", { name: "Create" }) as HTMLButtonElement;

describe("New project dialog", () => {
  it("is enabled in the project switcher and opens the dialog", async () => {
    api.projectsList.mockResolvedValue([project()]);
    render(<Shell />);
    fireEvent.click(await screen.findByRole("button", { name: /Tide Pool/ }));
    const item = screen.getByRole("menuitem", { name: "+ New project…" }) as HTMLButtonElement;
    expect(item.disabled).toBe(false);
    fireEvent.click(item);
    const dialog = await screen.findByRole("dialog", { name: "New project" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /Tide Pool/ })));
  });

  it("fills the defaults: engine from the registry, newest editor, URP template, last location", async () => {
    await openDialog();
    expect((screen.getByRole("combobox", { name: "Engine" }) as HTMLSelectElement).value).toBe("unity");
    expect((screen.getByRole("combobox", { name: "Unity version" }) as HTMLSelectElement).value).toBe("6000.2.1f1");
    expect((screen.getByRole("combobox", { name: "Template" }) as HTMLSelectElement).value).toBe("urp.tgz");
    expect((screen.getByRole("textbox", { name: "Location" }) as HTMLInputElement).value).toBe("D:/games");
    expect(api.newProjectTemplates).toHaveBeenCalledWith("6000.2.1f1");
  });

  it("validates: a name is needed, and the full path shows", async () => {
    await openDialog();
    fireEvent.click(createBtn());
    expect(await screen.findByText("Give the project a name.")).toBeTruthy();
    expect(api.newProjectCreate).not.toHaveBeenCalled();
    fireEvent.change(nameBox(), { target: { value: "Tide Pool" } });
    expect(await screen.findByText("D:/games/Tide Pool")).toBeTruthy();
  });

  it("refuses a folder that isn't empty", async () => {
    api.newProjectCheckPath.mockResolvedValue({ folderName: "Tide Pool", path: "D:/games/Tide Pool", ok: false, problem: "That folder already exists and isn't empty. Pick another name or place." });
    await openDialog();
    fireEvent.change(nameBox(), { target: { value: "Tide Pool" } });
    expect(await screen.findByText(/isn't empty/)).toBeTruthy();
    expect(createBtn().disabled).toBe(true);
  });

  it("disables Create and links to Unity Hub when no editor is installed", async () => {
    api.newProjectOptions.mockResolvedValue({ engines: [{ id: "unity", label: "Unity" }], editors: [], defaultEditor: null, defaultLocation: "D:/games", hubUrl: "https://unity.com/download" });
    render(<NewProjectDialog onClose={() => {}} onOpenProject={() => {}} />);
    expect(await screen.findByText(/Install Unity with Unity Hub first/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Get Unity Hub" }).getAttribute("href")).toBe("https://unity.com/download");
    fireEvent.change(nameBox(), { target: { value: "Tide Pool" } });
    await waitFor(() => expect(api.newProjectCheckPath).toHaveBeenCalled());
    expect(createBtn().disabled).toBe(true);
  });

  it("uses the picked location", async () => {
    api.newProjectPickLocation.mockResolvedValue("E:/elsewhere");
    await openDialog();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Choose…" })));
    expect((screen.getByRole("textbox", { name: "Location" }) as HTMLInputElement).value).toBe("E:/elsewhere");
  });

  it("creates, shows the steps, and continues to project setup", async () => {
    const { onOpenProject } = await openDialog();
    fireEvent.change(nameBox(), { target: { value: "Tide Pool" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Start with a design doc" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Design doc" }), { target: { value: "Crabs." } });
    await waitFor(() => expect(createBtn().disabled).toBe(false));
    await act(async () => fireEvent.click(createBtn()));
    expect(api.newProjectCreate).toHaveBeenCalledWith({ name: "Tide Pool", location: "D:/games", engine: "unity", editorVersion: "6000.2.1f1", template: "urp.tgz", designDoc: "Crabs." });
    expect(await screen.findByRole("list", { name: "Steps" })).toBeTruthy();
    expect(screen.getByText("Make the folder")).toBeTruthy();

    act(() => api.emitNewProject(runWith(["done", "running"], { steps: runWith(["done", "running"]).steps.map((s) => (s.id === "unity" ? { ...s, startedAt: new Date(Date.now() - 65_000).toISOString() } : s)) })));
    expect(screen.getByText(/^1 min 0\d s$/)).toBeTruthy();
    expect(screen.getAllByRole("img", { name: "Working" })).toHaveLength(1);

    const done = runWith(["done", "done", "done", "done", "done", "done"], { status: "done", project: project({ id: "p9", name: "Tide Pool" }) });
    act(() => api.emitNewProject(done));
    expect(screen.getByText(/Next: project setup \(you can put it on GitHub there\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue to project setup" }));
    expect(onOpenProject).toHaveBeenCalledWith(expect.objectContaining({ id: "p9" }));
  });

  it("on failure shows the log tail, retries, and deletes the folder after a confirm", async () => {
    await openDialog();
    fireEvent.change(nameBox(), { target: { value: "Tide Pool" } });
    await waitFor(() => expect(createBtn().disabled).toBe(false));
    await act(async () => fireEvent.click(createBtn()));
    const failed = runWith(["done", "failed"], { status: "failed", logTail: "License error: no seat" });
    failed.steps[1]!.error = "Unity stopped with an error (exit code 1).";
    act(() => api.emitNewProject(failed));
    expect(screen.getByText("License error: no seat")).toBeTruthy();
    expect(screen.getByText("Unity stopped with an error (exit code 1).")).toBeTruthy();

    api.newProjectRetry.mockResolvedValue(runWith(["done", "running"]));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry" })));
    expect(api.newProjectRetry).toHaveBeenCalledWith("run1");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    act(() => api.emitNewProject(failed));
    fireEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    expect(api.newProjectDeleteFolder).not.toHaveBeenCalled();
    api.newProjectDeleteFolder.mockResolvedValue({ ...failed, status: "deleted" });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Yes, delete it" })));
    expect(api.newProjectDeleteFolder).toHaveBeenCalledWith("run1");
    expect(screen.getByText("The folder was deleted.")).toBeTruthy();
  });

  it("can't be closed while creating", async () => {
    const { onClose } = await openDialog();
    fireEvent.change(nameBox(), { target: { value: "Tide Pool" } });
    await waitFor(() => expect(createBtn().disabled).toBe(false));
    await act(async () => fireEvent.click(createBtn()));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("formats elapsed time", () => {
    expect(formatElapsed(3_400)).toBe("3 s");
    expect(formatElapsed(125_000)).toBe("2 min 05 s");
  });
});
