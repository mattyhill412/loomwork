// profile-move: env vars renamed for Loomwork. The old GREENLIGHT_* names keep working; the new name wins when both are set.
import { ENV_SMOKE, ENV_TEST_WORKERS, LEGACY_ENV_SMOKE, LEGACY_ENV_TEST_WORKERS } from "./wave14";

type Env = Record<string, string | undefined>;

/** The value of `name`, or of `legacy` when `name` is unset or empty. */
export function envValue(env: Env, name: string, legacy: string): string | undefined {
  const v = env[name];
  if (v !== undefined && v !== "") return v;
  const old = env[legacy];
  return old === "" ? undefined : old;
}

/** Pairs of [new name, old name]. */
export const ENV_ALIASES: readonly (readonly [string, string])[] = [
  [ENV_SMOKE, LEGACY_ENV_SMOKE],
  [ENV_TEST_WORKERS, LEGACY_ENV_TEST_WORKERS],
];

/**
 * Copies each new-name value onto its old name, so code that still reads GREENLIGHT_SMOKE sees LOOMWORK_SMOKE.
 * Called once at startup, before anything reads the env.
 */
export function applyEnvAliases(env: Env): void {
  for (const [name, legacy] of ENV_ALIASES) {
    const v = envValue(env, name, legacy);
    if (v !== undefined) env[legacy] = v;
  }
}

/** Vitest's process cap: LOOMWORK_TEST_WORKERS, else GREENLIGHT_TEST_WORKERS, else 4. */
export function testWorkers(env: Env): number {
  return Number(envValue(env, ENV_TEST_WORKERS, LEGACY_ENV_TEST_WORKERS)) || 4;
}
