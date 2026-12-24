// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ViewBoundary } from "../shell/ErrorBoundary";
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

  it("loads again after a failed load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const load = vi.fn(async () => ({ default: Counter }));
    load.mockRejectedValueOnce(new Error("Failed to fetch dynamically imported module"));
    const View = onDemand(load);
    render(
      <ViewBoundary name="Builds">
        <View />
      </ViewBoundary>,
    );
    expect((await screen.findByRole("alert")).textContent).toContain("Builds couldn't be shown");
    expect(load).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "0" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it("a failed preload is quiet, and opening the view loads it", async () => {
    const load = vi.fn(async () => ({ default: Counter }));
    load.mockRejectedValueOnce(new Error("nope"));
    const View = onDemand(load);
    await View.preload();
    render(<View />);
    expect(await screen.findByRole("button", { name: "0" })).toBeTruthy();
  });

  it("loads a stylesheet that failed again before the view's code", async () => {
    const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "file:///git.css" });
    const load = vi.fn(async () => ({ default: Counter }));
    load.mockImplementationOnce(async () => {
      document.head.append(link);
      link.dispatchEvent(new Event("error"));
      throw new Error("Unable to preload CSS");
    });
    const View = onDemand(load);
    await View.preload();
    const again = View.preload();
    const fresh = document.head.querySelector("link")!;
    expect(fresh).not.toBe(link);
    expect(fresh.href).toBe(link.href);
    expect(load).toHaveBeenCalledTimes(1);
    fresh.dispatchEvent(new Event("load"));
    await again;
    expect(load).toHaveBeenCalledTimes(2);
    fresh.remove();
  });
});
