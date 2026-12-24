import { describe, expect, it } from "vitest";
import { appMenuTemplate } from "./menu";

describe("appMenuTemplate", () => {
  it("gives a Mac the app, edit and window menus (Cmd+Q, Cmd+C, Cmd+V, Cmd+W)", () => {
    expect(appMenuTemplate("darwin")!.map((m) => m.role).filter(Boolean)).toEqual(["appMenu", "fileMenu", "editMenu", "windowMenu"]);
  });
  it("leaves Windows alone", () => expect(appMenuTemplate("win32")).toBeNull());
});
