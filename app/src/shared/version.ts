// Version rules: vMAJOR.MINOR.PATCH plus an optional letter a–z for tiny follow-ups.
export type Bump = "letter" | "patch" | "minor" | "major";

export const BUMP_ORDER: readonly Bump[] = ["letter", "patch", "minor", "major"];

export const BUMP_RULES: Record<Bump, string> = {
  major: "Breaks things for players: saves that can't carry over, a redesign, or the first public release (1.0).",
  minor: "New content or systems: enemies, bosses, abilities, modes, features.",
  patch: "Changes to what's already there: balance, bug fixes, polish, tooling.",
  letter: "Tiny follow-ups with no gameplay change: build fixes, typos, shader compile fixes. After z it rolls over to the next patch.",
};

export interface Version {
  major: number;
  minor: number;
  patch: number;
  letter: string;
}

const PATTERN = /^v(\d+)\.(\d+)\.(\d+)([a-z]?)$/;

export function parseVersion(s: string): Version | null {
  const m = PATTERN.exec(s);
  return m ? { major: +m[1], minor: +m[2], patch: +m[3], letter: m[4] } : null;
}

export function formatVersion(v: Version): string {
  return `v${v.major}.${v.minor}.${v.patch}${v.letter}`;
}

/** The next version after `from` for a bump. No previous version means the first release, v0.1.0. */
export function bumpVersion(from: string | null, bump: Bump): string {
  if (!from) return "v0.1.0";
  const v = parseVersion(from);
  if (!v) throw new Error(`Not a version: ${from}`);
  if (bump === "major") return formatVersion({ major: v.major + 1, minor: 0, patch: 0, letter: "" });
  if (bump === "minor") return formatVersion({ ...v, minor: v.minor + 1, patch: 0, letter: "" });
  if (bump === "patch" || v.letter === "z") return formatVersion({ ...v, patch: v.patch + 1, letter: "" });
  return formatVersion({ ...v, letter: v.letter ? String.fromCharCode(v.letter.charCodeAt(0) + 1) : "a" });
}

/** The biggest bump in a list (an empty list is a letter). */
export function highestBump(bumps: Iterable<Bump>): Bump {
  let best: Bump = "letter";
  for (const b of bumps) if (BUMP_ORDER.indexOf(b) > BUMP_ORDER.indexOf(best)) best = b;
  return best;
}

/** Sorts version branch names newest first, ignoring names that aren't versions. */
export function sortVersionsDesc(names: Iterable<string>): string[] {
  const key = (v: Version) => [v.major, v.minor, v.patch, v.letter ? v.letter.charCodeAt(0) : 0];
  return [...names]
    .map((n) => [n, parseVersion(n)] as const)
    .filter((p): p is readonly [string, Version] => p[1] !== null)
    .sort((a, b) => {
      const ka = key(a[1]);
      const kb = key(b[1]);
      for (let i = 0; i < 4; i++) if (ka[i] !== kb[i]) return kb[i] - ka[i];
      return 0;
    })
    .map((p) => p[0]);
}

// --- releases (Wave 5): the version dev would be released as, counting shipped waves not pushed yet. ---

/**
 * The version dev is already "worth" before the next wave: the latest pushed version bumped once by the
 * biggest of the shipped-but-unpushed waves' bumps (they'll go out together as one release).
 * No unpushed waves means `latest` itself (which may be null: nothing released yet).
 * e.g. pendingVersion("v0.26.1a", ["minor"]) is "v0.27.0", so a letter-sized wave after it is v0.27.0a.
 */
export function pendingVersion(latest: string | null, unpushedBumps: Iterable<Bump>): string | null {
  const bumps = [...unpushedBumps];
  return bumps.length === 0 ? latest : bumpVersion(latest, highestBump(bumps));
}

/** True if `a` is a newer version than `b` (anything is newer than null). Throws on names that aren't versions. */
export function isNewerVersion(a: string, b: string | null): boolean {
  if (!parseVersion(a)) throw new Error(`Not a version: ${a}`);
  if (b === null) return true;
  if (!parseVersion(b)) throw new Error(`Not a version: ${b}`);
  return a !== b && sortVersionsDesc([a, b])[0] === a;
}
