// test-speed: what a Quick merge runs in PlayMode. Changed files map to game features by folder
// (`Scripts/<Feature>/…` or `Tests/{EditMode,PlayMode}/<Feature>/…`), and the features become an anchored
// `-testFilter` regex on the test namespace, `^<RootNs>\.Tests\.(A|B)\.`. Anything shared falls back to every
// PlayMode test. Either way `-testCategory !^Slow$` skips tests marked [Category("Slow")].
//
// Checked against com.unity.test-framework 1.8.0 (Library/PackageCache): -testFilter and -testCategory are both
// split on ';', each entry is a regex (categories use CategoryFilterExtended { IsRegex = true }), a leading '!'
// turns an entry into a NotFilter, and the two options are ANDed.
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { SLOW_CATEGORY, type QuickTestScope } from "@shared/wave9";
import { LEGACY_LOG_PREFIX, LOG_PREFIX } from "./leftovers";

/** Excludes the Slow category exactly (categories are regexes, so a bare "Slow" would also match "Slowish"). */
export const NOT_SLOW_CATEGORY = `!^${SLOW_CATEGORY}$`;

/** Feature folders that everything else uses: a change there runs every PlayMode test. */
const SHARED_FEATURES = new Set(["core", "shared", "common", "editor", "utils", "utilities"]);

const SCRIPTS_FEATURE = /(?:^|\/)Scripts\/([^/]+)\/.+/;
const TESTS_FEATURE = /(?:^|\/)Tests\/(?:EditMode|PlayMode)\/([^/]+)\/.+/;

/**
 * The feature a changed file belongs to, or null when it's shared (Core, asmdefs, Packages, ProjectSettings,
 * anything outside Scripts/Tests, scenes/prefabs/assets with no feature folder).
 */
export function featureOf(file: string): string | null {
  const f = file.replace(/\\/g, "/").replace(/\.meta$/i, "");
  if (/\.(asmdef|asmref)$/i.test(f)) return null;
  if (/^(Packages|ProjectSettings)\//i.test(f)) return null;
  const m = TESTS_FEATURE.exec(f) ?? SCRIPTS_FEATURE.exec(f);
  if (!m) return null;
  const feature = m[1];
  if (SHARED_FEATURES.has(feature.toLowerCase())) return null;
  return feature;
}

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const andList = (xs: string[]): string => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** Every PlayMode test except Slow ones. */
export const ALL_BUT_SLOW: QuickTestScope = {
  category: NOT_SLOW_CATEGORY,
  scope: "every PlayMode test except Slow ones",
  skipped: "Slow tests",
  features: [],
};

/** The Quick scope for a change, given the project's root namespace (null when unknown: run everything but Slow). */
export function quickScopeFor(rootNamespace: string | null, changedFiles: string[]): QuickTestScope {
  if (!rootNamespace || !changedFiles.length) return ALL_BUT_SLOW;
  const features = new Set<string>();
  for (const file of changedFiles) {
    const feature = featureOf(file);
    if (feature === null) return ALL_BUT_SLOW;
    features.add(feature);
  }
  const list = [...features].sort();
  return {
    filter: `^${escapeRegex(rootNamespace)}\\.Tests\\.(${list.map(escapeRegex).join("|")})\\.`,
    category: NOT_SLOW_CATEGORY,
    scope: `${andList(list)} tests, except Slow ones`,
    skipped: "Slow tests and other features",
    features: list,
  };
}

/** Folders never searched for test assemblies. */
const SKIP_DIRS = /^(\.|Library$|Temp$|Logs$|obj$)|~$/;

async function findAsmdefs(dir: string, depth: number, out: string[]): Promise<void> {
  if (depth < 0) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.test(e.name)) await findAsmdefs(join(dir, e.name), depth - 1, out);
    } else if (/\.asmdef$/i.test(e.name) && /tests?/i.test(e.name)) out.push(join(dir, e.name));
  }
}

/** "PocketOrchard" from rootNamespace "PocketOrchard.Tests" or assembly "PocketOrchard.Tests.PlayMode". */
export function rootFromAsmdef(json: { name?: unknown; rootNamespace?: unknown }): string | null {
  for (const v of [json.rootNamespace, json.name]) {
    if (typeof v !== "string") continue;
    const m = /^(.+?)\.Tests(\.|$)/.exec(v.trim());
    if (m) return m[1];
  }
  return null;
}

/** "PocketOrchard" from a results file's first `<RootNs>.Tests.…` test name. */
export function rootFromResults(xml: string): string | null {
  for (const m of xml.matchAll(/<test-case\b[^>]*\bfullname\s*=\s*"([^"]+)"/g)) {
    const r = /^(.+?)\.Tests\./.exec(m[1]);
    if (r) return r[1];
  }
  return null;
}

/**
 * The game's root namespace: from the PlayMode test assembly definition (preferred), any test assembly, or the
 * last PlayMode results file. Null when none says.
 */
export async function discoverRootNamespace(projectPath: string): Promise<string | null> {
  const found: string[] = [];
  await findAsmdefs(join(projectPath, "Assets"), 8, found);
  found.sort((a, b) => Number(/playmode/i.test(b)) - Number(/playmode/i.test(a)) || a.localeCompare(b));
  for (const path of found) {
    try {
      const root = rootFromAsmdef(JSON.parse(await readFile(path, "utf8")));
      if (root) return root;
    } catch {
      // not JSON: try the next one
    }
  }
  // project-contract: the newest name first, then the results file 0.9.5 wrote.
  const results = [LOG_PREFIX, LEGACY_LOG_PREFIX].map((p) => join(projectPath, "Logs", `${p}tests-PlayMode.xml`)).find((p) => existsSync(p));
  if (results) {
    try {
      return rootFromResults(await readFile(results, "utf8"));
    } catch {
      return null;
    }
  }
  return null;
}
