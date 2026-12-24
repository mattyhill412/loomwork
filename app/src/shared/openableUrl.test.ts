import { describe, expect, it } from "vitest";
import { isOpenableUrl } from "./ipc";

describe("isOpenableUrl", () => {
  it("allows only https: and unityhub:", () => {
    expect(isOpenableUrl("https://git-scm.com/download/win")).toBe(true);
    expect(isOpenableUrl("unityhub://6000.0.32f1/b2e806cf271c")).toBe(true);
    expect(isOpenableUrl("http://example.com")).toBe(false);
    expect(isOpenableUrl("file:///C:/Windows/System32/cmd.exe")).toBe(false);
    expect(isOpenableUrl("javascript:alert(1)")).toBe(false);
    expect(isOpenableUrl("ms-settings:privacy")).toBe(false);
    expect(isOpenableUrl("not a url")).toBe(false);
  });
});
