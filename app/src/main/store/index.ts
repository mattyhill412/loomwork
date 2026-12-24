import type { DatabaseSync } from "node:sqlite";
import { MEMORY, openDatabase } from "./db";
import {
  buildsRepo,
  ideasRepo,
  projectsRepo,
  questionsRepo,
  settingsRepo,
  wavesRepo,
  workersRepo,
  type Clock,
} from "./repos";

export { MEMORY } from "./db";
export { detectProject, type DetectedProject } from "./detect";
export { DuplicateProjectError, NotFoundError } from "./repos";
export type * from "./types";

export const DB_FILE = "greenlight.db";

export interface StoreOptions {
  /** Injectable clock for tests. */
  now?: Clock;
}

export interface Store {
  readonly db: DatabaseSync;
  readonly projects: ReturnType<typeof projectsRepo>;
  readonly waves: ReturnType<typeof wavesRepo>;
  readonly ideas: ReturnType<typeof ideasRepo>;
  readonly questions: ReturnType<typeof questionsRepo>;
  readonly workers: ReturnType<typeof workersRepo>;
  readonly builds: ReturnType<typeof buildsRepo>;
  readonly settings: ReturnType<typeof settingsRepo>;
  close(): void;
}

/**
 * Opens Greenlight's database at `dbPath` (in the app: `join(app.getPath("userData"), DB_FILE)`),
 * running any pending migrations. Pass `MEMORY` for a throwaway in-memory store.
 */
export function openStore(dbPath: string = MEMORY, opts: StoreOptions = {}): Store {
  const now = opts.now ?? (() => new Date());
  const db = openDatabase(dbPath);
  return {
    db,
    projects: projectsRepo(db, now),
    waves: wavesRepo(db, now),
    ideas: ideasRepo(db, now),
    questions: questionsRepo(db, now),
    workers: workersRepo(db),
    builds: buildsRepo(db, now),
    settings: settingsRepo(db),
    close: () => db.close(),
  };
}
