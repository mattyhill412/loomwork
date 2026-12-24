// A fast, read-only look through a Unity project's C# for code that builds models, so the Assets view can say what it
// isn't showing. No Unity and no compiler: comments and strings are blanked out, then types and methods are found by
// shape. It can't know what the game really builds, so everything it says is an estimate.
import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModelBuilder, ModelBuilderGroup } from "@shared/wave17";
import { LEGACY_PROVIDER_METHOD, PROVIDER_METHOD } from "../engines/unity/assetExport";
import { titleCase } from "./scan";

export const MAX_CODE_FILES = 5_000;
const MAX_CODE_BYTES = 1024 * 1024;
const READ_AT_ONCE = 16;

// ---------- reading C# ----------

/** `src` with comments, strings and chars blanked out. Same length and same line breaks, so offsets still match. */
export function blankNonCode(src: string): string {
  const out: string[] = [];
  const n = src.length;
  let i = 0;
  const blank = (to: number): void => {
    out.push(src.slice(i, to).replace(/[^\r\n]/g, " "));
    i = to;
  };
  const until = (needle: string, from: number): number => {
    const at = src.indexOf(needle, from);
    return at < 0 ? n : at + needle.length;
  };
  const lineEnd = (from: number): number => {
    const at = src.indexOf("\n", from);
    return at < 0 ? n : at;
  };
  let plain = 0;
  const flush = (): void => {
    if (i > plain) out.push(src.slice(plain, i));
  };
  while (i < n) {
    const c = src[i];
    let end = -1;
    if (c === "/" && src[i + 1] === "/") end = lineEnd(i);
    else if (c === "/" && src[i + 1] === "*") end = until("*/", i + 2);
    else if (c === '"') {
      const verbatim = src[i - 1] === "@" || (src[i - 1] === "$" && src[i - 2] === "@");
      if (src.startsWith('"""', i) && !verbatim) {
        let quotes = 3;
        while (src[i + quotes] === '"') quotes++;
        end = until('"'.repeat(quotes), i + quotes);
      } else {
        end = i + 1;
        while (end < n) {
          if (src[end] === '"') {
            if (verbatim && src[end + 1] === '"') end++;
            else break;
          } else if (!verbatim && src[end] === "\\") end++;
          else if (!verbatim && src[end] === "\n") break;
          end++;
        }
        end = Math.min(n, end + 1);
      }
    } else if (c === "'") {
      const m = /^'(?:\\[^\r\n']{1,9}|\\'|[^\\'\r\n])'/.exec(src.slice(i, i + 12));
      if (m) end = i + m[0].length;
    }
    if (end < 0) {
      i++;
      continue;
    }
    flush();
    blank(end);
    plain = i;
  }
  flush();
  return out.join("");
}

/** Blanks preprocessor lines and, with `dropEditor`, everything inside `#if UNITY_EDITOR` (up to its #else or #endif). */
export function blankDirectives(code: string, dropEditor: boolean): string {
  const stack: boolean[] = []; // true: an editor-only block
  return code
    .split("\n")
    .map((line) => {
      const d = /^\s*#\s*(if|elif|else|endif)?\b\s*(.*?)\s*$/.exec(line);
      if (d) {
        if (d[1] === "if") stack.push(/^UNITY_EDITOR$/.test(d[2]));
        else if (d[1] === "endif") stack.pop();
        else if ((d[1] === "else" || d[1] === "elif") && stack.length) stack[stack.length - 1] = false;
        return " ".repeat(line.length);
      }
      return dropEditor && stack.includes(true) ? " ".repeat(line.length) : line;
    })
    .join("\n");
}

/** The index just past the bracket that closes the one at `open`. */
function closing(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" || c === ")" || c === "]") {
      if (--depth === 0) return i + 1;
    }
  }
  return code.length;
}

/** The end of an expression body that starts at `from`: its `;` outside any brackets. */
function expressionEnd(code: string, from: number): number {
  for (let i = from; i < code.length; i++) {
    const c = code[i];
    if (c === "{" || c === "(" || c === "[") i = closing(code, i) - 1;
    else if (c === ";" || c === "}") return i;
  }
  return code.length;
}

interface TypeDecl {
  name: string;
  start: number;
  end: number;
}

interface Method {
  type: string;
  name: string;
  returns: string;
  params: string;
  body: string;
  path: string;
  line: number;
  /** An instance method only its own class can call. */
  own: boolean;
  /** In an Editor folder or an editor-only block: never a model itself, but a provider may live there. */
  editor: boolean;
  words: Set<string>;
}

const TYPE_RE = /\b(?:class|struct|record|interface)\s+(\w+)/g;
const ENUM_RE = /\benum\s+(\w+)[^{;]*\{([^}]*)\}/g;
const METHOD_RE =
  /(?<=^|[;{}\]])\s*((?:(?:public|private|protected|internal|static|async|virtual|override|sealed|new|unsafe|partial)\s+)*)([A-Za-z_][\w.]*(?:<[^;{}()]*?>)?(?:\[\])?\??)\s+(\w+)\s*(?:<[\w\s,]+>)?\s*\(([^{};]*?)\)\s*(?:where\s[^{;=]*)?(\{|=>)/g;
const NOT_A_TYPE = new Set(["return", "new", "else", "await", "throw", "yield", "in", "is", "as", "case", "goto", "using", "public", "private", "protected", "internal", "static", "class", "struct", "record", "enum"]);
const NOT_A_NAME = new Set(["if", "for", "foreach", "while", "switch", "catch", "using", "lock", "fixed", "when", "where"]);

const lineAt = (code: string, at: number): number => {
  let line = 1;
  for (let i = code.indexOf("\n"); i >= 0 && i < at; i = code.indexOf("\n", i + 1)) line++;
  return line;
};

function readTypes(code: string): TypeDecl[] {
  const out: TypeDecl[] = [];
  for (const m of code.matchAll(TYPE_RE)) {
    if (m[1] === "where") continue;
    const open = code.indexOf("{", m.index);
    const semi = code.indexOf(";", m.index);
    if (open < 0 || (semi >= 0 && semi < open)) continue;
    out.push({ name: m[1], start: open, end: closing(code, open) });
  }
  return out;
}

function readMethods(code: string, path: string, editor: boolean): Method[] {
  const types = readTypes(code);
  const out: Method[] = [];
  for (const m of code.matchAll(METHOD_RE)) {
    const [whole, modifiers, returns, name, params, opener] = m;
    if (NOT_A_TYPE.has(returns) || NOT_A_NAME.has(name)) continue;
    const bodyAt = m.index + whole.length - opener.length;
    const type = types.filter((t) => t.start < bodyAt && bodyAt < t.end).sort((a, b) => b.start - a.start)[0];
    if (!type) continue;
    const body = opener === "{" ? code.slice(bodyAt, closing(code, bodyAt)) : code.slice(bodyAt, expressionEnd(code, bodyAt + 2));
    const nameAt = m.index + whole.search(/\S/);
    out.push({ type: type.name, name, returns: returns.replace(/\?$/, ""), params, body, path, line: lineAt(code, nameAt), own: !/\b(?:public|internal|static|protected)\b/.test(modifiers), editor, words: new Set(body.match(/[A-Za-z_]\w*/g) ?? []) });
  }
  return out;
}

// ---------- what counts as building a model ----------

/** Makes geometry itself. A bare `new GameObject()` isn't enough: managers and empty holders do that too. */
const MAKES_GEOMETRY = /\bnew\s+Mesh\b|\bMesh\s+\w+\s*=\s*new\s*\(|\bCreatePrimitive\s*\(|\bAddComponent\s*(?:<\s*|\(\s*typeof\s*\(\s*)(?:\w+\.)*(?:MeshFilter|MeshRenderer|SkinnedMeshRenderer|ProBuilderMesh)\b|\btypeof\s*\(\s*MeshFilter\s*\)/;
const RETURNS_OBJECT = /^(?:\w+\.)*(?:GameObject|Transform|\w*(?:Rig|Parts|Model|Visual|Visuals|Body))$/;
const RETURNS_MESH = /^(?:\w+\.)*Mesh$/;
const BUILD_VERB = /^(?:Build|Create|Make|Generate|Construct|Assemble|Spawn)/;
const PROVIDER_NAMES = new Set([PROVIDER_METHOD, LEGACY_PROVIDER_METHOD]);

/** Helper classes: everything in them is a tool, not a model. */
const TOOL_TYPE = /^(?:Procedural|LowPoly)?(?:Mesh|Shape|Primitive|Geometry|Material|Texture|Colou?r)s?(?:Builder|Factory|Maker|Generator|Kit|Tools?|Library|Lib)?$|(?:Utils?|Utility|Utilities|Helpers?|Extensions|Pool|Kit|Combiner)$/;
/** Basic shapes and part-adding helpers. */
const TOOL_METHOD = /^(?:(?:Build|Create|Make|Add|New|Spawn|Get|Generate)?(?:Box|Cube|Quad|Plane|Sphere|Capsule|Cylinder|Cone|Disc|Disk|Ring|Torus|Prism|Primitive|Part|Piece|Shape|Child|Mesh|Object|GameObject|Go|Holder|Pivot|Empty)|Add\w*|Combine\w*|Merge\w*|Attach\w*|Weld\w*|Extrude\w*|Lathe\w*)$/;
/** Effects, UI and debugging aids aren't models. Tested on whole words of the folder, class and method names. */
const NOT_MODELS = new Set(["effect", "effects", "fx", "vfx", "particle", "particles", "trail", "trails", "ui", "hud", "gui", "menu", "menus", "debug", "gizmo", "gizmos", "minimap", "outline", "shadow", "shadows", "decal", "decals", "collider", "colliders", "navmesh"]);

const words = (s: string): string[] => (s.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? []).map((w) => w.toLowerCase());

const VERBS = new Set(["build", "create", "make", "generate", "construct", "assemble", "spawn", "get", "new"]);
const TYPE_NOISE = new Set(["builder", "builders", "factory", "factories", "model", "models", "mesh", "meshes", "generator", "maker", "rig", "visual", "visuals", "view", "body", "parts", "spawner", "object", "go", "all", "default", "procedural", "root", "from", "code", "instance", "prefab", "game"]);

const subjectWords = (name: string): string[] => {
  const w = words(name);
  while (w.length && VERBS.has(w[0])) w.shift();
  return w.filter((x) => !TYPE_NOISE.has(x));
};

/** "FrogBuilder.Build" → "Frog"; "EnemyModels.CreateFrogBoss" → "Frog Boss". */
function subjectOf(type: string, method: string | null): string {
  const own = method ? subjectWords(method) : [];
  const w = own.length ? own : subjectWords(type);
  return w.length ? titleCase(w.join(" ")) : type;
}

const SKIP_DIR = /^(?:tests?|editmode|playmode|.+[._-]tests?|editor ?tests?|plugins|third ?party|samples|textmesh pro|editor default resources|gizmos)$/i;
const TEST_FILE = /(?:Tests?|TestFixture)\.cs$/;
const LAYER_DIRS = new Set(["_project", "project", "scripts", "script", "code", "runtime", "source", "src", "game", "gameplay", "core", "features"]);

/** The feature folder a script belongs to: the first folder that isn't just a layer ("_Project", "Scripts", …). */
export function featureFolder(path: string): string {
  const folders = path.split("/").slice(1, -1);
  const f = folders.find((x) => !LAYER_DIRS.has(x.toLowerCase()));
  return f ? titleCase(f) : "Other";
}

/** Rounded the way people say it: exact under 10, then to 5s, then to 10s. */
export const roundAbout = (n: number): number => (n < 10 ? n : n < 50 ? Math.round(n / 5) * 5 : Math.round(n / 10) * 10);

export interface CodeFileInput {
  /** Project-relative path with forward slashes ("Assets/…"). */
  path: string;
  text: string;
  editor: boolean;
}

export interface ModelCodeScan {
  /** Every builder found, with whether a provider already reaches it. */
  builders: (ModelBuilder & { area: string; inProvider: boolean })[];
  hasProvider: boolean;
}

/** Finds the code that seems to build models. Pure; `scanModelCode` reads the files. */
export function findModelBuilders(files: CodeFileInput[]): ModelCodeScan {
  const enums = new Map<string, Set<string>>();
  const methods: Method[] = [];
  for (const f of files) {
    const code = blankNonCode(f.text);
    const game = blankDirectives(code, true);
    for (const m of game.matchAll(ENUM_RE)) {
      const values = m[2].replace(/\[[^\]]*\]/g, "").split(",").map((v) => /^\s*(\w+)/.exec(v)?.[1]).filter((v): v is string => !!v);
      enums.set(m[1], new Set(values));
    }
    methods.push(...readMethods(game, f.path, f.editor));
    // Providers may sit in an #if UNITY_EDITOR block of a game file.
    if (!f.editor && /^\s*#\s*if\s+UNITY_EDITOR\b/m.test(code)) {
      const seen = new Set(methods.filter((m) => m.path === f.path).map((m) => m.line));
      methods.push(...readMethods(blankDirectives(code, false), f.path, true).filter((m) => !seen.has(m.line)));
    }
  }

  const byName = new Map<string, Method[]>();
  for (const m of methods) byName.set(m.name, [...(byName.get(m.name) ?? []), m]);

  // Which methods each one mentions: by name in its own class, or with the other class named beside it.
  const calls = new Map<Method, Method[]>();
  for (const m of methods) {
    const out: Method[] = [];
    for (const w of m.words) for (const c of byName.get(w) ?? []) if (c !== m && (c.type === m.type || m.words.has(c.type))) out.push(c);
    calls.set(m, out);
  }

  const direct = new Set(methods.filter((m) => MAKES_GEOMETRY.test(m.body)));
  const callers = new Map<Method, Method[]>();
  for (const [m, cs] of calls) for (const c of cs) callers.set(c, [...(callers.get(c) ?? []), m]);
  const reach = (from: Iterable<Method>, next: Map<Method, Method[]>): Set<Method> => {
    const seen = new Set(from);
    for (const m of seen) for (const c of next.get(m) ?? []) seen.add(c); // a Set visits what's added while looping
    return seen;
  };
  const makesModel = reach(direct, callers);

  const isTool = (m: Method): boolean => TOOL_TYPE.test(m.type) || TOOL_METHOD.test(m.name);
  const isModelish = (m: Method): boolean =>
    !m.editor && !PROVIDER_NAMES.has(m.name) && ![...m.path.split("/").slice(1, -1), m.type, m.name].some((s) => words(s).some((w) => NOT_MODELS.has(w)));

  const returnsModel = methods.filter(
    (m) =>
      isModelish(m) &&
      !isTool(m) &&
      (RETURNS_OBJECT.test(m.returns) || RETURNS_MESH.test(m.returns)) &&
      (makesModel.has(m) || (RETURNS_OBJECT.test(m.returns) && BUILD_VERB.test(m.name) && /\bnew\s+GameObject\b/.test(m.body))),
  );
  const candidate = new Set(returnsModel);

  // Parts of a bigger model: built beside it in the same class, a mesh some object uses, or shared by many builders.
  // A method that only picks which builder to run ("return kind switch { … }") hands models on; it doesn't own parts.
  const handsOn = (caller: Method, callee: Method): boolean =>
    /\bswitch\b/.test(caller.body) || new RegExp(`(?:\\breturn|=>|[?:])\\s*(?:[\\w.]+\\.)?${callee.name}\\b`).test(caller.body);
  const parts = new Set(
    returnsModel.filter((m) => {
      const by = (callers.get(m) ?? []).filter((c) => !c.editor && c !== m);
      if (RETURNS_MESH.test(m.returns) && by.some((c) => makesModel.has(c))) return true;
      const builders = by.filter((c) => candidate.has(c));
      return builders.length >= 4 || builders.some((c) => c.type === m.type && !handsOn(c, m));
    }),
  );
  // A component's own private helpers ("Awake" calling "BuildShell" and "BuildClaw") are one model: the component.
  const ownParts = returnsModel.filter((m) => !parts.has(m) && m.own && (callers.get(m) ?? []).some((c) => c.type === m.type && !candidate.has(c)));
  for (const m of ownParts) parts.add(m);
  const models = returnsModel.filter((m) => !parts.has(m) && (direct.has(m) || !(calls.get(m) ?? []).some((c) => candidate.has(c) && !parts.has(c))));

  const fromProviders = reach(methods.filter((m) => PROVIDER_NAMES.has(m.name)), calls);
  const providerWords = new Set([...fromProviders].flatMap((m) => [...m.words]));

  /** An enum the builder takes and picks between stands for one model per value it mentions. */
  const variants = (m: Method): number => {
    let most = 1;
    for (const w of m.params.match(/[A-Za-z_]\w*/g) ?? []) {
      const values = enums.get(w);
      if (values) most = Math.max(most, new Set([...m.body.matchAll(new RegExp(`\\b${w}\\.(\\w+)`, "g"))].map((x) => x[1]).filter((v) => values.has(v))).size);
    }
    return most;
  };

  const builders: ModelCodeScan["builders"] = models.map((m) => ({
    name: subjectOf(m.type, m.name),
    symbol: `${m.type}.${m.name}`,
    path: m.path,
    line: m.line,
    models: variants(m),
    area: featureFolder(m.path),
    inProvider: fromProviders.has(m),
  }));

  // Components that build their own look (meshes added in Awake and friends) count once per class.
  const byType = new Map<string, Method>();
  const withModels = new Set(models.map((m) => m.type));
  for (const m of ownParts) if (!withModels.has(m.type) && !byType.has(m.type)) byType.set(m.type, m);
  const counted = new Set([...models, ...parts].map((m) => m.type));
  for (const m of direct) {
    if (!isModelish(m) || TOOL_TYPE.test(m.type) || candidate.has(m) || counted.has(m.type) || byType.has(m.type)) continue;
    if ((calls.get(m) ?? []).some((c) => candidate.has(c) && !parts.has(c))) continue;
    // Tools with a return value (a mesh or part) outside a tool class are helpers too.
    if (isTool(m) && m.returns !== "void") continue;
    byType.set(m.type, m);
  }
  for (const [type, m] of byType) {
    builders.push({ name: subjectOf(type, null), symbol: type, path: m.path, line: m.line, models: 1, area: featureFolder(m.path), inProvider: providerWords.has(type) });
  }

  // Overloads of one method are one builder.
  const unique = new Map<string, ModelCodeScan["builders"][number]>();
  for (const b of builders) {
    const key = `${b.path}|${b.symbol}`;
    const had = unique.get(key);
    if (!had) unique.set(key, b);
    else unique.set(key, { ...had, models: Math.max(had.models, b.models), inProvider: had.inProvider || b.inProvider });
  }
  return { builders: [...unique.values()], hasProvider: methods.some((m) => PROVIDER_NAMES.has(m.name)) };
}

/** Builders the view doesn't show: not reached by a provider, and no exported model with a matching name. */
export function missingModels(scan: ModelCodeScan, exportedNames: string[]): { missing: ModelBuilderGroup[]; aboutMissing: number } {
  const shown = exportedNames.map((n) => new Set(words(n.replace(/[^A-Za-z0-9]+/g, " "))));
  const isShown = (name: string): boolean => {
    const w = words(name);
    return w.length > 0 && shown.some((s) => w.every((x) => s.has(x)));
  };
  const groups = new Map<string, ModelBuilder[]>();
  let total = 0;
  for (const { area, inProvider, ...b } of scan.builders) {
    if (inProvider || isShown(b.name)) continue;
    total += b.models;
    groups.set(area, [...(groups.get(area) ?? []), b]);
  }
  const missing = [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([area, builders]) => ({ area, builders: builders.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path) || a.line - b.line) }));
  return { missing, aboutMissing: roundAbout(total) };
}

/** Reads the C# under `<projectRoot>/Assets` (tests, plugins and samples skipped) and finds the model builders. */
export async function scanModelCode(projectRoot: string, maxFiles = MAX_CODE_FILES): Promise<ModelCodeScan & { truncated: boolean }> {
  const found: { path: string; abs: string; editor: boolean }[] = [];
  let truncated = false;
  async function walk(dir: string, rel: string, editor: boolean): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (truncated) return;
      if (e.name.startsWith(".") || e.name.endsWith("~")) continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIR.test(e.name)) await walk(abs, `${rel}/${e.name}`, editor || e.name.toLowerCase() === "editor");
      } else if (e.isFile() && e.name.toLowerCase().endsWith(".cs") && !TEST_FILE.test(e.name)) {
        if (found.length >= maxFiles) {
          truncated = true;
          return;
        }
        found.push({ path: `${rel}/${e.name}`, abs, editor });
      }
    }
  }
  await walk(join(projectRoot, "Assets"), "Assets", false);

  const files: CodeFileInput[] = [];
  for (let i = 0; i < found.length; i += READ_AT_ONCE) {
    const texts = await Promise.all(found.slice(i, i + READ_AT_ONCE).map((f) => readFile(f.abs, "utf8").catch(() => "")));
    texts.forEach((text, k) => {
      if (text && text.length <= MAX_CODE_BYTES) files.push({ path: found[i + k].path, text, editor: found[i + k].editor });
    });
  }
  return { ...findModelBuilders(files), truncated };
}
