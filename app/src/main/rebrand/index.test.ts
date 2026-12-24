import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROFILE_MOVED_MARKER, RENAMED_NOTE_DISMISSED_KEY, RenamedNoteChannels } from "@shared/wave14";
import { markerText } from "../paths/profile";
import { createRenamedNote, registerRenamedNoteIpc } from ".";

function memSettings() {
  const m = new Map<string, unknown>();
  return { get: <T,>(k: string) => (m.has(k) ? (m.get(k) as T) : null), set: (k: string, v: unknown) => void m.set(k, v), m };
}

describe("renamed note", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "gl-renamed-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("a fresh install (no marker) never shows it", () => {
    const note = createRenamedNote({ profileDir: dir, settings: memSettings() });
    expect(note.state()).toEqual({ show: false });
  });

  it("shows once after a move from the old profile, and stays gone after Dismiss", () => {
    writeFileSync(join(dir, PROFILE_MOVED_MARKER), markerText("C:\\Users\\a\\AppData\\Roaming\\Greenlight Studio", new Date("2026-12-10T00:00:00Z")));
    const settings = memSettings();
    const note = createRenamedNote({ profileDir: dir, settings });
    expect(note.state()).toEqual({ show: true });
    expect(note.state()).toEqual({ show: true }); // until dismissed, every launch
    note.dismiss();
    expect(settings.m.get(RENAMED_NOTE_DISMISSED_KEY)).toBe(true);
    expect(note.state()).toEqual({ show: false });
    // A later launch reads the same stored setting.
    expect(createRenamedNote({ profileDir: dir, settings }).state()).toEqual({ show: false });
  });

  it("a marker it can't read means no note", () => {
    const note = createRenamedNote({ profileDir: dir, settings: memSettings(), movedFrom: () => { throw new Error("EACCES"); } });
    expect(note.state()).toEqual({ show: false });
  });

  it("answers on its IPC channels", async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const note = createRenamedNote({ profileDir: dir, settings: memSettings(), movedFrom: () => "C:\\old" });
    registerRenamedNoteIpc({ handle: (c, l) => void handlers.set(c, l) }, note);
    expect(await handlers.get(RenamedNoteChannels.get)!(null)).toEqual({ show: true });
    await handlers.get(RenamedNoteChannels.dismiss)!(null);
    expect(await handlers.get(RenamedNoteChannels.get)!(null)).toEqual({ show: false });
  });
});
