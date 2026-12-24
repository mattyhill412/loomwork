// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FixSteps } from "./CheckList";

afterEach(cleanup);

describe("FixSteps links", () => {
  it("makes unityhub:// links clickable and keeps a copy button", () => {
    render(<FixSteps steps={[{ text: "Install the editor:", url: "unityhub://6000.0.32f1/b2e806cf271c" }]} />);
    const link = screen.getByRole("link", { name: "Open in Unity Hub" });
    expect(link.getAttribute("href")).toBe("unityhub://6000.0.32f1/b2e806cf271c");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
  });

  it("opens https pages and only copies other schemes", () => {
    render(
      <FixSteps
        steps={[
          { text: "Read:", url: "https://example.com/a" },
          { text: "Other:", url: "file:///C:/x" },
        ]}
      />,
    );
    expect(screen.getByRole("link", { name: "https://example.com/a" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /file:/ })).toBeNull();
    expect(screen.getByText("file:///C:/x")).toBeTruthy();
  });
});
