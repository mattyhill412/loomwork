// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { UPDATE_REPO_SLUG } from "./UpdatesCard";

let api: MockBridge;
beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
});
afterEach(() => cleanup());

describe("Share Greenlight note (github-repo-share)", () => {
  it("names the update repo and says it is open source on GitHub", async () => {
    expect(UPDATE_REPO_SLUG).toBe("mattyhill412/loomwork");
    render(<Shell initialView="settings" />);
    const card = await screen.findByTestId("updates-card");
    await act(async () => {});
    expect(within(card).getByTestId("updates-share").textContent).toMatch(/open source. Friends can download it from the Releases page of mattyhill412\/loomwork on GitHub/);
    void api;
  });
});
