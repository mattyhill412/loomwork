// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { onDemand } from "./onDemand";

afterEach(cleanup);

function Counter(): ReactElement {
  const [n, setN] = useState(0);
  return <button onClick={() => setN(n + 1)}>{n}</button>;
}

describe("onDemand", () => {
  it("shows a quiet loading line until the code arrives, and keeps state when the parent re-renders", async () => {
    const load = vi.fn(async () => ({ default: Counter }));
    const View = onDemand(load);
    const { rerender } = render(<View />);
    expect(screen.getByText("Loading")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "0" }));
    rerender(<View />);
    expect(screen.getByRole("button", { name: "1" })).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("renders at once when preloaded", async () => {
    const load = vi.fn(async () => ({ default: Counter }));
    const View = onDemand(load);
    await View.preload();
    render(<View />);
    expect(screen.getByRole("button", { name: "0" })).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });
});
