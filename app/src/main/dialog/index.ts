import { BrowserWindow, dialog, type OpenDialogOptions, type OpenDialogReturnValue } from "electron";
import { DialogChannels } from "@shared/ipc";

/** The slice of `ipcMain` we use, so tests can pass a fake. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: any, ...args: any[]) => unknown): void;
}

/** Shows the native open dialog for the window that sent `event`. Injected in tests. */
export type ShowOpenDialog = (event: unknown, options: OpenDialogOptions) => Promise<OpenDialogReturnValue>;

const electronShowOpenDialog: ShowOpenDialog = (event, options) => {
  const sender = (event as { sender?: Electron.WebContents } | null)?.sender;
  const win = sender ? BrowserWindow.fromWebContents(sender) : null;
  return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options);
};

/** Registers dialog:pickFolder: a native folder picker. Resolves to the chosen path, or null if cancelled. */
export function registerDialogIpc(ipc: IpcMainLike, show: ShowOpenDialog = electronShowOpenDialog): void {
  ipc.handle(DialogChannels.pickFolder, async (event): Promise<string | null> => {
    const res = await show(event, { title: "Open a project folder", properties: ["openDirectory"] });
    if (res.canceled) return null;
    return res.filePaths[0] ?? null;
  });
}
