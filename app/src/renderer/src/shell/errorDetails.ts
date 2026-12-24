// The text "Copy details" puts on the clipboard when part of the window fails. It's made to be pasted in public
// (a bug report), so the user's home folder and name are taken out. Nothing here sends anything anywhere.
import { LEGACY_WORKTREE_DIR, PRODUCT_NAME, WORKTREE_DIR } from "@shared/wave14";

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One or more path separators, also as written in JSON or a URL. */
const SEP = "(?:[\\\\/]|%5C|%2F)+";
/** Where Windows, macOS and Linux keep home folders. The name may contain spaces when more of the path follows it. */
const HOME = new RegExp(
  `(?:\\b[A-Z](?::|%3A))?${SEP}(?:Users|Documents and Settings|home)${SEP}(?:([^\\\\/\\r\\n:*?"<>|]+?)(?=[\\\\/]|%5C|%2F)|([^\\\\/\\s:*?"'<>|()]+))`,
  "gi",
);

const decode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** Replaces the home folder with `~` and the user name with `<user>`. `home` is the real home folder, when it's known. */
export function redactHome(text: string, home: string | null = null): string {
  const names = new Set<string>();
  let out = text;
  if (home) {
    const parts = home.split(/[\\/]+/).filter(Boolean);
    const lead = /^[\\/]/.test(home) ? SEP : "";
    const forms = [parts, parts.map(encodeURIComponent), parts.map(encodeURI)];
    for (const form of forms) out = out.replace(new RegExp(`${lead}${form.map(escapeRegExp).join(SEP)}(?![\\p{L}\\p{N}_-])`, "giu"), "~");
    const name = parts.at(-1);
    if (name) names.add(name);
  }
  out = out.replace(HOME, (_all, before: string | undefined, last: string | undefined) => {
    names.add(decode(before ?? last ?? ""));
    return "~";
  });
  // The name on its own, or inside another path or word. Longest first, so one name can't leave part of another behind.
  for (const name of [...names].filter(Boolean).sort((a, b) => b.length - a.length)) {
    for (const form of new Set([name, encodeURIComponent(name)])) {
      // One or two letters turn up inside ordinary words, so those only count when they stand alone.
      const re = form.length > 2 ? escapeRegExp(form) : `(?<![\\p{L}\\p{N}])${escapeRegExp(form)}(?![\\p{L}\\p{N}])`;
      out = out.replace(new RegExp(re, "giu"), "<user>");
    }
  }
  return out;
}

/** The home folder, worked out from the default worker folder (which is directly inside it), or null. */
export function homeFrom(defaultWorktreeRoot: string | undefined): string | null {
  const m = /^(.+)[\\/]([^\\/]+)[\\/]*$/.exec(defaultWorktreeRoot ?? "");
  return m && (m[2] === WORKTREE_DIR || m[2] === LEGACY_WORKTREE_DIR) ? m[1]! : null;
}

export interface Problem {
  error: unknown;
  /** Which component failed, from React. */
  componentStack: string;
}

const messageOf = (error: unknown): string => {
  try {
    return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  } catch {
    return "Unknown error";
  }
};

/** Error message, component stack, app version and the name of the part that failed, without the user's name or home folder. */
export async function errorDetails(where: string, problem: Problem): Promise<string> {
  // Each may fail on its own (the bridge itself may be what's broken); the rest is still worth copying.
  const [version, home] = await Promise.all([
    (async () => (await window.greenlight.appInfo()).version)().catch(() => "unknown"),
    (async () => homeFrom((await window.greenlight.worktreeRootInfo()).defaultPath))().catch(() => null),
  ]);
  return redactHome(
    [`${PRODUCT_NAME} ${version}`, `Where: ${where}`, `Error: ${messageOf(problem.error)}`, `Component stack:\n${problem.componentStack.trim() || "(none)"}`].join("\n"),
    home,
  );
}
