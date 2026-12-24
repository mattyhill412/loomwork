// Unsaved model edits, kept in the app's settings: one entry a model, so two models never overwrite each other.
import type { AssetInfo } from "@shared/wave6";
import type { Draft } from "./editModel";

/** A model from code keeps its key when its file name changes. */
const assetKey = (a: AssetInfo): string => (a.providerKey ? `${a.provider ?? ""}:${a.providerKey}` : a.path);
export const draftKey = (projectId: string, a: AssetInfo): string => `assets.edits.${projectId}.${assetKey(a)}`;

export async function readDraft(projectId: string, a: AssetInfo): Promise<Draft | null> {
  try {
    const d = await window.greenlight.settingsGet<Draft>(draftKey(projectId, a));
    return d && d.v === 1 && Array.isArray(d.parts) && Array.isArray(d.surfaces) ? { ...d, description: String(d.description ?? "") } : null;
  } catch {
    return null;
  }
}

export const writeDraft = (projectId: string, a: AssetInfo, d: Draft | null): Promise<void> =>
  window.greenlight.settingsSet(draftKey(projectId, a), d).catch(() => {});
