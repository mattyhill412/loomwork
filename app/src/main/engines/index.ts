// Engine pack registry. Unity is the only engine for now.
import type { EnginePack } from "../contracts";
import { unityPack } from "./unity";

export const enginePacks: EnginePack[] = [unityPack];

/** The engine pack for a project folder, or null if no pack recognises it. */
export async function enginePackFor(projectPath: string, packs: EnginePack[] = enginePacks): Promise<EnginePack | null> {
  for (const pack of packs) if (await pack.detect(projectPath)) return pack;
  return null;
}

export { createUnityPack, unityPack } from "./unity";
export type { UnityPackOptions } from "./unity";
