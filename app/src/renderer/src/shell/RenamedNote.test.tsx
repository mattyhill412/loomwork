// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { installBridge } from "../test/mockBridge";
import { RenamedNote } from "./RenamedNote";

afterEach(() => cleanup());

describe("RenamedNote", () => {
  it("after a move: says the app was renamed, and Dismiss stores it and hides the note", async () => {
    const api = installBridge();
    api.renamedNote.mockResolvedValue({ show: true });
    render(<RenamedNote />);
    expect(await screen.findByText("Greenlight Studio is now Loomwork. Your projects and settings came with it.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("renamed-note")).toBeNull();
    expect(api.renamedNoteDismiss).toHaveBeenCalledTimes(1);
  });

  it("a fresh install never shows it", async () => {
    const api = installBridge();
    render(<RenamedNote />);
    await waitFor(() => expect(api.renamedNote).toHaveBeenCalled());
    expect(screen.queryByTestId("renamed-note")).toBeNull();
  });
});
