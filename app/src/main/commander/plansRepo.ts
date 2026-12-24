// The commander's own table (migration v2 in store/migrations.ts): one plan per wave, which tasks have been
// launched, and the version recommended when the wave shipped.
import type { DatabaseSync } from "node:sqlite";
import type { WavePlan } from "@shared/wave";

export interface StoredPlan {
  plan: WavePlan;
  /** Slugs already handed to the worker manager. */
  launched: string[];
  /** Recommended version, set when the wave ships. */
  version: string | null;
}

type Row = { plan: string; launched: string; version: string | null };

export function plansRepo(db: DatabaseSync, now: () => Date) {
  return {
    get(project: string, wave: number): StoredPlan | null {
      const row = db.prepare("SELECT plan, launched, version FROM plans WHERE project = ? AND wave = ?").get(project, wave) as
        | Row
        | undefined;
      if (!row) return null;
      return { plan: JSON.parse(row.plan) as WavePlan, launched: JSON.parse(row.launched) as string[], version: row.version };
    },
    /** Saves the plan. Keeps the launched list unless `resetLaunched`. */
    save(plan: WavePlan, opts: { resetLaunched?: boolean } = {}): void {
      const t = now().toISOString();
      db.prepare(
        `INSERT INTO plans (project, wave, plan, launched, created_at, updated_at) VALUES (?, ?, ?, '[]', ?, ?)
         ON CONFLICT (project, wave) DO UPDATE SET plan = excluded.plan, updated_at = excluded.updated_at
         ${opts.resetLaunched ? ", launched = '[]', version = NULL" : ""}`,
      ).run(plan.projectId, plan.waveN, JSON.stringify(plan), t, t);
    },
    markLaunched(project: string, wave: number, slug: string): void {
      const cur = this.get(project, wave);
      if (!cur || cur.launched.includes(slug)) return;
      db.prepare("UPDATE plans SET launched = ?, updated_at = ? WHERE project = ? AND wave = ?").run(
        JSON.stringify([...cur.launched, slug]),
        now().toISOString(),
        project,
        wave,
      );
    },
    setVersion(project: string, wave: number, version: string): void {
      db.prepare("UPDATE plans SET version = ?, updated_at = ? WHERE project = ? AND wave = ?").run(
        version,
        now().toISOString(),
        project,
        wave,
      );
    },
  };
}

export type PlansRepo = ReturnType<typeof plansRepo>;
