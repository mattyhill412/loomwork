// rebrand: the one-time "Greenlight Studio is now Loomwork" note. Shown only when profile-move moved a 0.9.5 profile
// into this one (it leaves PROFILE_MOVED_MARKER behind), until the user dismisses it. Fresh installs never see it.
import { RENAMED_NOTE_DISMISSED_KEY, RenamedNoteChannels } from "@shared/wave14";
import { readMovedFrom } from "../paths/profile";

export interface RenamedNoteSettings {
  get<T = unknown>(key: string): T | null;
  set(key: string, value: unknown): void;
}

export interface RenamedNote {
  state(): { show: boolean };
  dismiss(): void;
}

export interface RenamedNoteDeps {
  /** The profile folder in use (app.getPath("userData")). */
  profileDir: string;
  settings: RenamedNoteSettings;
  /** The old profile's path from the marker, or null. Defaults to profile-move's reader. */
  movedFrom?: (profileDir: string) => string | null;
}

export function createRenamedNote(deps: RenamedNoteDeps): RenamedNote {
  const movedFrom = deps.movedFrom ?? ((dir: string) => readMovedFrom(dir));
  return {
    state() {
      if (deps.settings.get(RENAMED_NOTE_DISMISSED_KEY) === true) return { show: false };
      let moved: string | null = null;
      try {
        moved = movedFrom(deps.profileDir);
      } catch {
        moved = null; // an unreadable marker just means no note
      }
      return { show: !!moved };
    },
    dismiss() {
      deps.settings.set(RENAMED_NOTE_DISMISSED_KEY, true);
    },
  };
}

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

export function registerRenamedNoteIpc(ipc: IpcMainLike, note: RenamedNote): void {
  ipc.handle(RenamedNoteChannels.get, () => note.state());
  ipc.handle(RenamedNoteChannels.dismiss, () => note.dismiss());
}
