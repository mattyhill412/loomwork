import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { Build, Idea, NewProject, Project, Question, Wave, Worker } from "./types";
import { PRODUCT_NAME } from "@shared/wave14";

export type Clock = () => Date;
type Row = Record<string, unknown>;
/** Maps camelCase fields to their SQL column names. */
type Columns<T> = { [K in keyof T]: string };

/** The project's folder is already registered (paths compare case-insensitively). */
export class DuplicateProjectError extends Error {
  constructor(readonly path: string) {
    super(`This project is already in ${PRODUCT_NAME}: ${path}`);
    this.name = "DuplicateProjectError";
  }
}

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
    this.name = "NotFoundError";
  }
}

/** Absolute path with no trailing separator, so the same folder is always stored the same way. */
export function normalizeProjectPath(p: string): string {
  const abs = resolve(p);
  const trimmed = abs.replace(/[\\/]+$/, "");
  // Keep drive roots ("C:\") and "/" intact.
  return trimmed === "" || /^[A-Za-z]:$/.test(trimmed) ? abs : trimmed;
}

function mapRow<T>(row: Row, cols: Columns<T>): T {
  const out: Row = {};
  for (const [field, col] of Object.entries(cols) as [string, string][]) out[field] = row[col] ?? null;
  return out as T;
}

/** UPDATE with only the fields present in `patch`. Returns false when no row matched. */
function updateWhere<T>(
  db: DatabaseSync,
  table: string,
  cols: Columns<T>,
  patch: Partial<T>,
  where: string,
  whereParams: SQLInputValue[],
): boolean {
  const sets: string[] = [];
  const params: SQLInputValue[] = [];
  for (const [field, value] of Object.entries(patch)) {
    const col = (cols as Record<string, string | undefined>)[field];
    if (!col || value === undefined) continue;
    sets.push(`"${col}" = ?`);
    params.push(value as SQLInputValue);
  }
  if (sets.length === 0) {
    return db.prepare(`SELECT 1 FROM ${table} WHERE ${where}`).get(...whereParams) !== undefined;
  }
  const res = db.prepare(`UPDATE ${table} SET ${sets.join(", ")} WHERE ${where}`).run(...params, ...whereParams);
  return Number(res.changes) > 0;
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
}

// ---------- projects ----------
const projectCols: Columns<Project> = {
  id: "id",
  name: "name",
  path: "path",
  engine: "engine",
  engineVersion: "engine_version",
  addedAt: "added_at",
  lastOpenedAt: "last_opened_at",
};
export type ProjectPatch = Partial<Pick<Project, "name" | "engine" | "engineVersion" | "lastOpenedAt">>;
export type ProjectsRepo = ReturnType<typeof projectsRepo>;

export function projectsRepo(db: DatabaseSync, now: Clock) {
  const get = (id: string): Project | null => {
    const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as Row | undefined;
    return row ? mapRow(row, projectCols) : null;
  };
  const must = (id: string): Project => {
    const p = get(id);
    if (!p) throw new NotFoundError(`Project ${id}`);
    return p;
  };
  const update = (id: string, patch: ProjectPatch): Project => {
    if (!updateWhere(db, "projects", projectCols, patch, "id = ?", [id])) throw new NotFoundError(`Project ${id}`);
    return must(id);
  };
  return {
    get,
    getByPath(path: string): Project | null {
      const row = db
        .prepare("SELECT * FROM projects WHERE path = ? COLLATE NOCASE")
        .get(normalizeProjectPath(path)) as Row | undefined;
      return row ? mapRow(row, projectCols) : null;
    },
    /** Most recently opened first, then most recently added. */
    list(): Project[] {
      const rows = db
        .prepare("SELECT * FROM projects ORDER BY last_opened_at IS NULL, last_opened_at DESC, added_at DESC, rowid DESC")
        .all() as Row[];
      return rows.map((r) => mapRow(r, projectCols));
    },
    /** Throws `DuplicateProjectError` if the folder is already registered. */
    create(p: NewProject): Project {
      const path = normalizeProjectPath(p.path);
      const id = randomUUID();
      try {
        db.prepare(
          "INSERT INTO projects (id, name, path, engine, engine_version, added_at) VALUES (?, ?, ?, ?, ?, ?)",
        ).run(id, p.name, path, p.engine, p.engineVersion ?? null, now().toISOString());
      } catch (err) {
        if (isUniqueViolation(err)) throw new DuplicateProjectError(path);
        throw err;
      }
      return must(id);
    },
    update,
    /** Marks the project as opened now. */
    touch(id: string): Project {
      return update(id, { lastOpenedAt: now().toISOString() });
    },
    /** Removes Greenlight's records of the project (cascades). Never touches the folder. */
    remove(id: string): boolean {
      return Number(db.prepare("DELETE FROM projects WHERE id = ?").run(id).changes) > 0;
    },
  };
}

// ---------- waves ----------
const waveCols: Columns<Wave> = {
  project: "project",
  n: "n",
  status: "status",
  designText: "design_text",
  createdAt: "created_at",
  shippedAt: "shipped_at",
  commit: "commit",
};
export type NewWave = Pick<Wave, "project"> & Partial<Pick<Wave, "n" | "status" | "designText">>;
export type WavePatch = Partial<Pick<Wave, "status" | "designText" | "shippedAt" | "commit">>;

export function wavesRepo(db: DatabaseSync, now: Clock) {
  const get = (project: string, n: number): Wave | null => {
    const row = db.prepare("SELECT * FROM waves WHERE project = ? AND n = ?").get(project, n) as Row | undefined;
    return row ? mapRow(row, waveCols) : null;
  };
  return {
    get,
    list(project: string): Wave[] {
      const rows = db.prepare("SELECT * FROM waves WHERE project = ? ORDER BY n").all(project) as Row[];
      return rows.map((r) => mapRow(r, waveCols));
    },
    /** Creates the wave; `n` defaults to the project's next number (starting at 0). */
    create(w: NewWave): Wave {
      const n =
        w.n ??
        (db.prepare("SELECT COALESCE(MAX(n) + 1, 0) AS n FROM waves WHERE project = ?").get(w.project) as { n: number })
          .n;
      db.prepare("INSERT INTO waves (project, n, status, design_text, created_at) VALUES (?, ?, ?, ?, ?)").run(
        w.project,
        n,
        w.status ?? "draft",
        w.designText ?? "",
        now().toISOString(),
      );
      return get(w.project, n)!;
    },
    update(project: string, n: number, patch: WavePatch): Wave {
      if (!updateWhere(db, "waves", waveCols, patch, "project = ? AND n = ?", [project, n])) {
        throw new NotFoundError(`Wave ${n}`);
      }
      return get(project, n)!;
    },
  };
}

// ---------- ideas / questions / workers / builds: rows with an integer id, scoped to a project ----------
function idRepo<T extends { id: number }, New, Patch>(opts: {
  db: DatabaseSync;
  table: string;
  label: string;
  cols: Columns<T>;
  order: string;
  insert: (n: New) => { sql: string; params: SQLInputValue[] };
}) {
  const { db, table, label, cols, order, insert } = opts;
  const get = (id: number): T | null => {
    const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Row | undefined;
    return row ? mapRow(row, cols) : null;
  };
  return {
    get,
    /** Lists a project's rows; pass `wave` to narrow to one wave. */
    list(project: string, wave?: number): T[] {
      const rows = (
        wave === undefined
          ? db.prepare(`SELECT * FROM ${table} WHERE project = ? ORDER BY ${order}`).all(project)
          : db.prepare(`SELECT * FROM ${table} WHERE project = ? AND wave = ? ORDER BY ${order}`).all(project, wave)
      ) as Row[];
      return rows.map((r) => mapRow(r, cols));
    },
    create(n: New): T {
      const { sql, params } = insert(n);
      const res = db.prepare(sql).run(...params);
      return get(Number(res.lastInsertRowid))!;
    },
    update(id: number, patch: Patch): T {
      if (!updateWhere(db, table, cols, patch as Partial<T>, "id = ?", [id])) throw new NotFoundError(`${label} ${id}`);
      return get(id)!;
    },
  };
}

const ideaCols: Columns<Idea> = {
  id: "id",
  project: "project",
  wave: "wave",
  text: "text",
  status: "status",
  createdAt: "created_at",
};
export type NewIdea = Pick<Idea, "project" | "text"> & Partial<Pick<Idea, "wave" | "status">>;
export type IdeaPatch = Partial<Pick<Idea, "wave" | "text" | "status">>;
export function ideasRepo(db: DatabaseSync, now: Clock) {
  return idRepo<Idea, NewIdea, IdeaPatch>({
    db,
    table: "ideas",
    label: "Idea",
    cols: ideaCols,
    order: "id",
    insert: (i) => ({
      sql: "INSERT INTO ideas (project, wave, text, status, created_at) VALUES (?, ?, ?, ?, ?)",
      params: [i.project, i.wave ?? null, i.text, i.status ?? "open", now().toISOString()],
    }),
  });
}

const questionCols: Columns<Question> = {
  id: "id",
  project: "project",
  wave: "wave",
  text: "text",
  answer: "answer",
  createdAt: "created_at",
  answeredAt: "answered_at",
};
export type NewQuestion = Pick<Question, "project" | "text"> & Partial<Pick<Question, "wave">>;
export type QuestionPatch = Partial<Pick<Question, "wave" | "text" | "answer" | "answeredAt">>;
export function questionsRepo(db: DatabaseSync, now: Clock) {
  const base = idRepo<Question, NewQuestion, QuestionPatch>({
    db,
    table: "questions",
    label: "Question",
    cols: questionCols,
    order: "id",
    insert: (q) => ({
      sql: "INSERT INTO questions (project, wave, text, created_at) VALUES (?, ?, ?, ?)",
      params: [q.project, q.wave ?? null, q.text, now().toISOString()],
    }),
  });
  return {
    ...base,
    /** Records the answer and when it was given. */
    answer(id: number, answer: string): Question {
      return base.update(id, { answer, answeredAt: now().toISOString() });
    },
  };
}

const workerCols: Columns<Worker> = {
  id: "id",
  slug: "slug",
  project: "project",
  wave: "wave",
  state: "state",
  branch: "branch",
  worktree: "worktree",
  startedAt: "started_at",
  finishedAt: "finished_at",
  bump: "bump",
  why: "why",
};
export type NewWorker = Pick<Worker, "slug" | "project"> &
  Partial<Pick<Worker, "wave" | "state" | "branch" | "worktree" | "startedAt">>;
export type WorkerPatch = Partial<Omit<Worker, "id" | "slug" | "project">>;
export function workersRepo(db: DatabaseSync) {
  const base = idRepo<Worker, NewWorker, WorkerPatch>({
    db,
    table: "workers",
    label: "Worker",
    cols: workerCols,
    order: "id",
    insert: (w) => ({
      sql: "INSERT INTO workers (slug, project, wave, state, branch, worktree, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      params: [
        w.slug,
        w.project,
        w.wave ?? null,
        w.state ?? "queued",
        w.branch ?? null,
        w.worktree ?? null,
        w.startedAt ?? null,
      ],
    }),
  });
  return {
    ...base,
    getBySlug(project: string, slug: string): Worker | null {
      const row = db.prepare("SELECT * FROM workers WHERE project = ? AND slug = ?").get(project, slug) as
        | Row
        | undefined;
      return row ? mapRow(row, workerCols) : null;
    },
  };
}

const buildCols: Columns<Build> = {
  id: "id",
  project: "project",
  wave: "wave",
  version: "version",
  status: "status",
  target: "target",
  outputPath: "output_path",
  startedAt: "started_at",
  finishedAt: "finished_at",
  log: "log",
};
export type NewBuild = Pick<Build, "project"> &
  Partial<Pick<Build, "wave" | "version" | "status" | "target" | "outputPath">>;
export type BuildPatch = Partial<Pick<Build, "version" | "status" | "target" | "outputPath" | "finishedAt" | "log">>;
export function buildsRepo(db: DatabaseSync, now: Clock) {
  return idRepo<Build, NewBuild, BuildPatch>({
    db,
    table: "builds",
    label: "Build",
    cols: buildCols,
    order: "id DESC",
    insert: (b) => ({
      sql: "INSERT INTO builds (project, wave, version, status, target, output_path, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      params: [
        b.project,
        b.wave ?? null,
        b.version ?? null,
        b.status ?? "running",
        b.target ?? null,
        b.outputPath ?? null,
        now().toISOString(),
      ],
    }),
  });
}

// ---------- settings (key -> JSON value) ----------
export function settingsRepo(db: DatabaseSync) {
  return {
    get<T = unknown>(key: string): T | null {
      const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
      return row ? (JSON.parse(row.value) as T) : null;
    },
    /** Stores any JSON value. `null` or `undefined` deletes the key. */
    set(key: string, value: unknown): void {
      if (value === undefined || value === null) {
        db.prepare("DELETE FROM settings WHERE key = ?").run(key);
        return;
      }
      db.prepare(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      ).run(key, JSON.stringify(value));
    },
    all(): Record<string, unknown> {
      const rows = db.prepare("SELECT key, value FROM settings ORDER BY key").all() as { key: string; value: string }[];
      return Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value) as unknown]));
    },
  };
}
