// The Mac's menu bar. It carries the shortcuts people expect: Cmd+Q, Cmd+W, Cmd+C, Cmd+V, Cmd+Z, Cmd+H, Cmd+M.
import type { MenuItemConstructorOptions } from "electron";

/** The menu for a Mac, or null elsewhere (Windows keeps Electron's own). */
export function appMenuTemplate(platform: string): MenuItemConstructorOptions[] | null {
  if (platform !== "darwin") return null;
  return [
    { role: "appMenu" },
    { role: "fileMenu" },
    { role: "editMenu" },
    { label: "View", submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
    { role: "windowMenu" },
  ];
}
