import { ReleaseChannels } from "@shared/release";
import type { IpcMainLike } from "../commander/ipc";
import type { Release } from "./release";

function str(v: unknown, what: string): string {
  if (typeof v !== "string" || !v.trim()) throw new Error(`${what} must be a non-empty string`);
  return v;
}

/** Registers release:preview and release:push. */
export function registerReleaseIpc(ipc: IpcMainLike, release: Release): void {
  ipc.handle(ReleaseChannels.preview, (_e, projectId: unknown) => release.releasePreview(str(projectId, "projectId")));
  ipc.handle(ReleaseChannels.push, (_e, projectId: unknown, version: unknown, notes: unknown) => {
    if (notes !== undefined && typeof notes !== "string") throw new Error("notes must be a string");
    return release.releasePush(str(projectId, "projectId"), str(version, "version"), notes ?? "");
  });
}
