// github-repo-share: "Put this project on GitHub". Reads the project's origin, gh's sign-in state, missing .gitignore
// entries and tracked files over GitHub's limit, then creates a repo with the user's own GitHub CLI.
// Nothing is created, committed or uploaded without the user's click; Upload now sends dev only.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  GITHUB_FILE_LIMIT_BYTES,
  UNITY_GITIGNORE_DIRS,
  type GithubLargeFile,
  type GithubRepoCreateRequest,
  type GithubRepoCreateResult,
  type GithubRepoInfo,
  type GithubStatus,
} from "@shared/wave12";
import { ghErrorLine, ghStatus, runGh, type GhCommand } from "./gh";
import { githubSlug } from "./remote";
import { PRODUCT_NAME } from "@shared/wave14";

export interface RepoGit {
  exec(args: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
}

export interface RepoProject {
  id: string;
  path: string;
  engine: string;
}

export interface GithubRepoDeps {
  getProject(id: string): RepoProject | null | undefined;
  git(path: string): RepoGit;
  locate(): Promise<GhCommand | null>;
  /** False under smoke: gh is never run and info reports gh as missing. */
  enabled?: boolean;
}

export const REPO_ERRORS = {
  noProject: `That project isn't in ${PRODUCT_NAME} any more.`,
  hasOrigin: (url: string) => `This project is already connected to ${url}.`,
  noGh: "Install the GitHub CLI and sign in first: see Settings → GitHub.",
  signedOut: "Sign in to the GitHub CLI first: see Settings → GitHub.",
  badName: "Repo names can use letters, numbers, dots, dashes and underscores (up to 100).",
  pushNeedsDev: "Upload now sends the dev branch, but this project isn't on dev. Switch to dev first, or untick Upload now.",
  notDev: "Switch the project to its dev branch first, so the change lands on dev.",
  nothingToAdd: "The .gitignore already has everything it needs.",
} as const;

const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/;

/** A GitHub repo name from a folder name: lowercase, spaces and odd characters become dashes. */
export function slugifyRepoName(folder: string): string {
  const s = folder
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 100);
  return s || "my-game";
}

export function validRepoName(name: string): boolean {
  return REPO_NAME.test(name) && !name.startsWith("-") && name !== "." && name !== "..";
}

/** The gh call for a new repo. Exported for tests. */
export function ghRepoCreateArgs(req: Pick<GithubRepoCreateRequest, "name" | "visibility" | "description" | "push">, projectPath: string): string[] {
  if (!validRepoName(req.name)) throw new Error(REPO_ERRORS.badName);
  const args = ["repo", "create", req.name, req.visibility === "public" ? "--public" : "--private", "--source", projectPath, "--remote", "origin"];
  const d = (req.description ?? "").replace(/\s+/g, " ").trim().slice(0, 350);
  if (d) args.push("--description", d);
  if (req.push) args.push("--push");
  return args;
}

// ---------- .gitignore ----------

/** A gitignore glob as a regex over a top-level name (enough for Library/, /[Ll]ibrary/, **\/Temp, Logs/*). */
function globToRegex(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 1);
      if (end < 0) re += "\\[";
      else {
        re += `[${glob.slice(i + 1, end).replace(/\\/g, "\\\\")}]`;
        i = end;
      }
    } else re += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

/** Which of `dirs` ("Library/") a .gitignore's text doesn't ignore at the project root. */
export function missingIgnores(gitignore: string, dirs: readonly string[]): string[] {
  const patterns: RegExp[] = [];
  for (const raw of gitignore.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    line = line.replace(/^\/+/, "").replace(/^\*\*\//, "").replace(/\/\*\*?$/, "").replace(/\/+$/, "");
    if (!line || line.includes("/")) continue;
    try {
      patterns.push(globToRegex(line));
    } catch {
      // an odd line we can't read; ignore it
    }
  }
  return dirs.filter((d) => {
    const name = d.replace(/\/+$/, "");
    return !patterns.some((p) => p.test(name));
  });
}

export function neededIgnores(engine: string): readonly string[] {
  return engine === "unity" ? UNITY_GITIGNORE_DIRS : [];
}

function readGitignore(projectPath: string): string {
  const f = join(projectPath, ".gitignore");
  try {
    return existsSync(f) ? readFileSync(f, "utf8") : "";
  } catch {
    return "";
  }
}

/** The text to append so every missing dir is ignored at the root. */
export function ignoreBlock(existing: string, missing: readonly string[]): string {
  const lead = existing && !existing.endsWith("\n") ? "\n" : "";
  return `${lead}${existing.trim() ? "\n" : ""}# Added by ${PRODUCT_NAME}: Unity rebuilds these on every machine\n${missing.map((d) => `/${d}`).join("\n")}\n`;
}

// ---------- large files ----------

/** Parses `git ls-tree -r -l -z <ref>` into blobs over `limit`. */
export function parseLargeFiles(out: string, limit = GITHUB_FILE_LIMIT_BYTES): GithubLargeFile[] {
  const files: GithubLargeFile[] = [];
  for (const rec of out.split("\0")) {
    const tab = rec.indexOf("\t");
    if (tab < 0) continue;
    const [, type, , size] = rec.slice(0, tab).trim().split(/\s+/);
    const n = Number(size);
    if (type === "blob" && Number.isFinite(n) && n > limit) files.push({ path: rec.slice(tab + 1), sizeBytes: n });
  }
  return files.sort((a, b) => b.sizeBytes - a.sizeBytes);
}

// ---------- the service ----------

export interface GithubRepoService {
  info(projectId: string): Promise<GithubRepoInfo>;
  addIgnores(projectId: string): Promise<GithubRepoInfo>;
  create(req: GithubRepoCreateRequest): Promise<GithubRepoCreateResult>;
}

export function createGithubRepo(deps: GithubRepoDeps): GithubRepoService {
  const enabled = deps.enabled ?? true;
  const project = (id: string): RepoProject => {
    const p = deps.getProject(id);
    if (!p) throw new Error(REPO_ERRORS.noProject);
    return p;
  };
  const origin = async (g: RepoGit): Promise<string | null> => {
    const r = await g.exec(["config", "--get", "remote.origin.url"]);
    return r.code === 0 ? r.stdout.trim() || null : null;
  };
  const branch = async (g: RepoGit): Promise<string> => {
    const r = await g.exec(["symbolic-ref", "--quiet", "--short", "HEAD"]);
    return r.code === 0 ? r.stdout.trim() : "";
  };
  const largeFiles = async (g: RepoGit): Promise<GithubLargeFile[]> => {
    const hasDev = (await g.exec(["rev-parse", "--verify", "--quiet", "refs/heads/dev"])).code === 0;
    const r = await g.exec(["ls-tree", "-r", "-l", "-z", hasDev ? "refs/heads/dev" : "HEAD"]);
    return r.code === 0 ? parseLargeFiles(r.stdout) : [];
  };
  const status = async (): Promise<{ gh: GithubStatus; cmd: GhCommand | null }> => {
    if (!enabled) return { gh: { installed: false, signedIn: false }, cmd: null };
    const cmd = await deps.locate().catch(() => null);
    return { gh: await ghStatus(async () => cmd), cmd };
  };

  const info = async (projectId: string): Promise<GithubRepoInfo> => {
    const p = project(projectId);
    const g = deps.git(p.path);
    const [o, b, big, st] = await Promise.all([origin(g), branch(g), largeFiles(g), status()]);
    const slug = githubSlug(o) ?? null;
    return {
      projectId,
      gh: st.gh,
      origin: o,
      slug,
      url: slug ? `https://github.com/${slug}` : null,
      suggestedName: slugifyRepoName(basename(p.path)),
      branch: b,
      missingIgnores: missingIgnores(readGitignore(p.path), neededIgnores(p.engine)),
      largeFiles: big,
    };
  };

  return {
    info,

    async addIgnores(projectId) {
      const p = project(projectId);
      const g = deps.git(p.path);
      const text = readGitignore(p.path);
      const missing = missingIgnores(text, neededIgnores(p.engine));
      if (!missing.length) throw new Error(REPO_ERRORS.nothingToAdd);
      if ((await branch(g)) !== "dev") throw new Error(REPO_ERRORS.notDev);
      writeFileSync(join(p.path, ".gitignore"), text + ignoreBlock(text, missing));
      const add = await g.exec(["add", "--", ".gitignore"]);
      if (add.code !== 0) throw new Error(add.stderr.trim() || "git couldn't stage .gitignore");
      // Commit only .gitignore, whatever else is staged.
      const c = await g.exec(["commit", "-m", `Ignore Unity's ${missing.map((d) => d.replace(/\/$/, "")).join(", ")} folders`, "--only", "--", ".gitignore"]);
      if (c.code !== 0) throw new Error(c.stderr.trim() || c.stdout.trim() || "git couldn't commit .gitignore");
      return info(projectId);
    },

    async create(req) {
      const p = project(req.projectId);
      const g = deps.git(p.path);
      const o = await origin(g);
      if (o) throw new Error(REPO_ERRORS.hasOrigin(o));
      if (!validRepoName(req.name)) throw new Error(REPO_ERRORS.badName);
      const { gh, cmd } = await status();
      if (!cmd || !gh.installed) throw new Error(REPO_ERRORS.noGh);
      if (!gh.signedIn) throw new Error(REPO_ERRORS.signedOut);
      // gh --push sends the checked-out branch, so only allow it on dev.
      if (req.push && (await branch(g)) !== "dev") throw new Error(REPO_ERRORS.pushNeedsDev);
      const r = await runGh(cmd, ghRepoCreateArgs(req, p.path), { timeoutMs: req.push ? 30 * 60_000 : 60_000 });
      if (r.code !== 0) throw new Error(`GitHub didn't create the repo: ${ghErrorLine(r)}`);
      const fromGh = /https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+/.exec(r.stdout)?.[0];
      const slug = githubSlug(await origin(g)) ?? githubSlug(fromGh) ?? `${gh.login ?? "you"}/${req.name}`;
      return { slug, url: `https://github.com/${slug}`, pushed: req.push, message: `Connected to github.com/${slug}` };
    },
  };
}
