// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Expandable } from "./Expandable";
import { Pane, SplitPane } from "./SplitPane";
import { LAYOUT_PREFIX, loadLayout, parseLayout } from "./storage";
import { useStoredFlag } from "./useStoredFlag";

const KEY = "test";
const stored = (): unknown => JSON.parse(window.localStorage.getItem(LAYOUT_PREFIX + KEY) ?? "null");

/** Three columns: a collapsible list (200, min 120), the fill pane (min 300) and a side panel (250, min 150). */
function Three({ storageKey = KEY }: { storageKey?: string }): React.ReactElement {
  return (
    <SplitPane storageKey={storageKey}>
      <Pane id="list" title="List" defaultSize={200} minSize={120} collapsible>
        <p>list content</p>
      </Pane>
      <Pane id="main" minSize={300}>
        <p>main content</p>
      </Pane>
      <Pane id="side" title="Side" defaultSize={250} minSize={150} collapsible>
        <p>side content</p>
      </Pane>
    </SplitPane>
  );
}

const sep = (name: string): HTMLElement => screen.getByRole("separator", { name: `Resize ${name}` });
const basis = (id: string): string => (document.querySelector(`[data-pane="${id}"]`) as HTMLElement).style.flex;

let width = 0;
beforeEach(() => {
  window.localStorage.clear();
  width = 0; // 0 = not measured (jsdom default): no upper clamp
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const w = this.classList.contains("split") ? width : 0;
    return { width: w, height: 600, top: 0, left: 0, right: w, bottom: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const drag = (el: HTMLElement, from: number, to: number): void => {
  fireEvent.pointerDown(el, { button: 0, clientX: from, pointerId: 1 });
  fireEvent.pointerMove(el, { clientX: to, pointerId: 1 });
  fireEvent.pointerUp(el, { clientX: to, pointerId: 1 });
};

describe("SplitPane", () => {
  it("renders every pane with its default size and a separator between each", () => {
    render(<Three />);
    expect(screen.getByText("list content")).toBeTruthy();
    expect(screen.getByText("main content")).toBeTruthy();
    expect(basis("list")).toBe("0 0 200px");
    expect(basis("side")).toBe("0 0 250px");
    expect(basis("main")).toContain("1 1");
    const s = sep("List");
    expect(s.getAttribute("aria-orientation")).toBe("vertical");
    expect(s.getAttribute("aria-valuenow")).toBe("200");
    expect(s.tabIndex).toBe(0);
    expect(screen.getAllByRole("separator")).toHaveLength(2);
  });

  it("dragging a divider resizes the pane, respects its minimum and saves on release", () => {
    render(<Three />);
    drag(sep("List"), 200, 260);
    expect(basis("list")).toBe("0 0 260px");
    expect(stored()).toEqual({ sizes: { list: 260 }, collapsed: {} });
    drag(sep("List"), 260, 0);
    expect(basis("list")).toBe("0 0 120px"); // min
    // The right-hand divider moves the other way: dragging left grows the side panel.
    drag(sep("Side"), 500, 440);
    expect(basis("side")).toBe("0 0 310px");
  });

  it("marks the page while dragging so text isn't selected", () => {
    render(<Three />);
    const s = sep("List");
    fireEvent.pointerDown(s, { button: 0, clientX: 10, pointerId: 1 });
    expect(document.body.classList.contains("split-dragging-x")).toBe(true);
    fireEvent.pointerUp(s, { clientX: 10, pointerId: 1 });
    expect(document.body.classList.contains("split-dragging-x")).toBe(false);
  });

  it("does not let a pane grow past what the fill pane's minimum leaves", () => {
    width = 1000; // 1000 - 2 gutters - side 250 - main min 300 = 448 max for the list
    render(<Three />);
    drag(sep("List"), 200, 900);
    expect(basis("list")).toBe("0 0 448px");
    expect(sep("List").getAttribute("aria-valuemax")).toBe("448");
  });

  it("resizes with the arrow keys, 16 px or 64 px with Shift", () => {
    render(<Three />);
    const s = sep("List");
    fireEvent.keyDown(s, { key: "ArrowRight" });
    expect(basis("list")).toBe("0 0 216px");
    fireEvent.keyDown(s, { key: "ArrowLeft", shiftKey: true });
    expect(basis("list")).toBe("0 0 152px");
    fireEvent.keyDown(s, { key: "ArrowLeft", shiftKey: true });
    expect(basis("list")).toBe("0 0 120px");
    expect(s.getAttribute("aria-valuenow")).toBe("120");
    expect(stored()).toEqual({ sizes: { list: 120 }, collapsed: {} });
  });

  it("double-click resets a pane to its default size", () => {
    render(<Three />);
    const s = sep("List");
    drag(s, 200, 300);
    expect(basis("list")).toBe("0 0 300px");
    fireEvent.doubleClick(s);
    expect(basis("list")).toBe("0 0 200px");
    expect(stored()).toEqual({ sizes: {}, collapsed: {} });
  });

  it("collapses and expands a pane with the divider button and the strip", () => {
    render(<Three />);
    fireEvent.click(screen.getByRole("button", { name: "Hide List" }));
    expect(basis("list")).toBe("0 0 28px");
    expect(screen.getByText("list content").closest(".split-pane-body")!.hasAttribute("hidden")).toBe(true);
    expect(stored()).toEqual({ sizes: {}, collapsed: { list: true } });
    // The strip shows the title and expands on click.
    const show = screen.getAllByRole("button", { name: "Show List" });
    expect(show).toHaveLength(2); // the strip and the divider's chevron
    fireEvent.click(show.find((b) => b.classList.contains("split-strip"))!);
    expect(basis("list")).toBe("0 0 200px");
    expect(screen.getByText("list content").closest(".split-pane-body")!.hasAttribute("hidden")).toBe(false);
    // The divider's chevron expands it too.
    fireEvent.click(screen.getByRole("button", { name: "Hide List" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Show List" }).find((b) => b.classList.contains("split-toggle"))!);
    expect(basis("list")).toBe("0 0 200px");
    expect(stored()).toEqual({ sizes: {}, collapsed: { list: false } });
  });

  it("Enter on a divider toggles its collapsible pane and keeps the content mounted", () => {
    render(<Three />);
    const s = sep("Side");
    fireEvent.keyDown(s, { key: "Enter" });
    expect(basis("side")).toBe("0 0 28px");
    expect(screen.getByText("side content")).toBeTruthy();
    fireEvent.keyDown(screen.getAllByRole("separator")[1]!, { key: "Enter" });
    expect(basis("side")).toBe("0 0 250px");
  });

  it("restores sizes and collapsed panes from storage", () => {
    window.localStorage.setItem(LAYOUT_PREFIX + KEY, JSON.stringify({ sizes: { list: 333 }, collapsed: { side: true } }));
    render(<Three />);
    expect(basis("list")).toBe("0 0 333px");
    expect(basis("side")).toBe("0 0 28px");
  });

  it("falls back to defaults when the stored value is corrupted", () => {
    window.localStorage.setItem(LAYOUT_PREFIX + KEY, "{not json");
    render(<Three />);
    expect(basis("list")).toBe("0 0 200px");
    cleanup();
    window.localStorage.setItem(LAYOUT_PREFIX + KEY, JSON.stringify({ sizes: { list: "wide", side: -4, x: Infinity }, collapsed: { list: "yes" } }));
    render(<Three />);
    expect(basis("list")).toBe("0 0 200px");
    expect(basis("side")).toBe("0 0 250px");
    expect(parseLayout([1, 2])).toBeNull();
    expect(loadLayout(undefined)).toEqual({ sizes: {}, collapsed: {} });
  });

  it("survives storage that throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(<Three />);
    fireEvent.keyDown(sep("List"), { key: "ArrowRight" });
    expect(basis("list")).toBe("0 0 216px");
  });

  it("re-clamps sizes when the container shrinks, keeping the fill pane's minimum", () => {
    width = 1200;
    window.localStorage.setItem(LAYOUT_PREFIX + KEY, JSON.stringify({ sizes: { list: 400, side: 400 }, collapsed: {} }));
    render(<Three />);
    expect(basis("list")).toBe("0 0 400px");
    expect(basis("side")).toBe("0 0 400px");
    // 800 wide: 800 - 2 - 300 (main min) = 498 for the side panes; the last one gives way first, then the list.
    width = 800;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(basis("side")).toBe("0 0 150px");
    expect(basis("list")).toBe("0 0 348px");
    // Growing again gives the stored sizes back.
    width = 1400;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(basis("list")).toBe("0 0 400px");
    expect(basis("side")).toBe("0 0 400px");
  });

  it("supports percentage sizes and vertical splits", () => {
    width = 1000;
    render(
      <SplitPane direction="vertical">
        <Pane id="top">top</Pane>
        <Pane id="bottom" title="Log" defaultSize="25%" minSize={100}>
          bottom
        </Pane>
      </SplitPane>,
    );
    // Height is mocked to 600 for every element in this file.
    expect(basis("bottom")).toBe("0 0 150px");
    const s = sep("Log");
    expect(s.getAttribute("aria-orientation")).toBe("horizontal");
    fireEvent.keyDown(s, { key: "ArrowUp" });
    expect(basis("bottom")).toBe("0 0 166px");
  });

  it("resizes two sized neighbours against each other", () => {
    render(
      <SplitPane>
        <Pane id="a">a</Pane>
        <Pane id="b" title="B" defaultSize={200} minSize={100}>
          b
        </Pane>
        <Pane id="c" title="C" defaultSize={200} minSize={150}>
          c
        </Pane>
      </SplitPane>,
    );
    const between = screen.getAllByRole("separator")[1]!;
    drag(between, 0, 30);
    expect(basis("b")).toBe("0 0 230px");
    expect(basis("c")).toBe("0 0 170px");
    drag(between, 0, 100);
    expect(basis("c")).toBe("0 0 150px"); // c's min stops it
    expect(basis("b")).toBe("0 0 250px");
  });
});

describe("useStoredFlag", () => {
  function Flag(): React.ReactElement {
    const [on, set] = useStoredFlag("flag", true);
    return (
      <button type="button" onClick={() => set(!on)}>
        {on ? "on" : "off"}
      </button>
    );
  }
  it("round-trips through storage and ignores junk", () => {
    render(<Flag />);
    fireEvent.click(screen.getByRole("button", { name: "on" }));
    expect(window.localStorage.getItem(LAYOUT_PREFIX + "flag")).toBe("false");
    cleanup();
    render(<Flag />);
    expect(screen.getByRole("button", { name: "off" })).toBeTruthy();
    cleanup();
    window.localStorage.setItem(LAYOUT_PREFIX + "flag", '"maybe"');
    render(<Flag />);
    expect(screen.getByRole("button", { name: "on" })).toBeTruthy();
  });
});

describe("Expandable", () => {
  it("offers a maximise toggle only when the content is cut off", async () => {
    const { unmount } = render(
      <Expandable className="log" label="Log" noun="log">
        short
      </Expandable>,
    );
    expect(screen.queryByRole("button", { name: /whole log/ })).toBeNull();
    unmount();
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(92);
    render(
      <Expandable className="log" label="Log" noun="log">
        long
      </Expandable>,
    );
    const btn = await screen.findByRole("button", { name: "Show the whole log" }); // measured in the next frame
    fireEvent.click(btn);
    expect(screen.getByRole("region", { name: "Log" }).className).toContain("expanded");
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(screen.getByRole("region", { name: "Log" }).className).not.toContain("expanded");
  });
});
