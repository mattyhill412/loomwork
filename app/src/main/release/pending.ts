// Which shipped waves haven't gone out in a version branch yet. Shared by releases (the suggestion) and the
// commander (a plan's version impact), so both count a merged-but-unpushed wave the same way.
import { highestBump, type Bump } from "@shared/version";
import type { WavePlan } from "@shared/wave";
import { plansRepo } from "../commander/plansRepo";
import type { GitClient } from "../git";
import type { Store, Wave } from "../store";

export interface ShippedWave {
  wave: Wave;
  /** The biggest task bump in the wave's plan (patch when the plan is missing). */
  bump: Bump;
  plan: WavePlan | null;
}

/** The newest version branch on the remote with its commit, via `ls-remote` (needs the network). */
export async function latestRemoteVersion(g: GitClient, remote = "origin"): Promise<{ name: string; sha: string } | null> {
  const heads = await g.lsRemoteHeads(remote);
  const name = (await g.remoteVersions(remote))[0];
  if (!name) return null;
  const sha = heads.find((h) => h.name === name)?.hash;
  return sha ? { name, sha } : null;
}

/**
 * True when `commit` isn't in `latestSha`'s history (so it hasn't been released). No latest means nothing has been
 * released, so everything is unpushed. A commit git doesn't know (e.g. history rewritten) counts as pushed, so it
 * never inflates a suggestion.
 */
export async function isUnpushed(g: GitClient, commit: string, latestSha: string | null): Promise<boolean> {
  if (!latestSha) return true;
  const r = await g.exec(["merge-base", "--is-ancestor", commit, latestSha]);
  return r.code === 1;
}

/** Shipped waves whose merge commit isn't in the latest version yet, oldest first. `exceptWave` is left out. */
export async function unpushedShippedWaves(
  store: Store,
  g: GitClient,
  projectId: string,
  latestSha: string | null,
  exceptWave?: number,
): Promise<ShippedWave[]> {
  const plans = plansRepo(store.db, () => new Date());
  const out: ShippedWave[] = [];
  for (const wave of store.waves.list(projectId)) {
    if (wave.status !== "shipped" || !wave.commit || wave.n === exceptWave) continue;
    if (!(await isUnpushed(g, wave.commit, latestSha))) continue;
    const plan = plans.get(projectId, wave.n)?.plan ?? null;
    out.push({ wave, plan, bump: plan && plan.tasks.length > 0 ? highestBump(plan.tasks.map((t) => t.bump)) : "patch" });
  }
  return out;
}
