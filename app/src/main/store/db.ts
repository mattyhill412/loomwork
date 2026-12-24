import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrations } from "./migrations";
import { PRODUCT_NAME } from "@shared/wave14";

export const MEMORY = ":memory:";

/** Opens (or creates) the SQLite file and brings it up to the latest schema. Pass `MEMORY` for an in-memory DB. */
export function openDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== MEMORY) mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON");
  if (dbPath !== MEMORY) db.exec("PRAGMA journal_mode = WAL");
  migrate(db);
  return db;
}

export function schemaVersion(db: DatabaseSync): number {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  const row = db.prepare("SELECT version FROM schema_version").get() as { version: number } | undefined;
  return row?.version ?? 0;
}

/** Applies every migration newer than the stored version, each in its own transaction. Returns the final version. */
export function migrate(db: DatabaseSync): number {
  let version = schemaVersion(db);
  if (version > migrations.length) {
    throw new Error(`Database schema v${version} is newer than this app (v${migrations.length}). Update ${PRODUCT_NAME}.`);
  }
  for (let i = version; i < migrations.length; i++) {
    db.exec("BEGIN");
    try {
      db.exec(migrations[i]!);
      db.exec("DELETE FROM schema_version");
      db.prepare("INSERT INTO schema_version (version) VALUES (?)").run(i + 1);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    version = i + 1;
  }
  return version;
}

/** Runs `fn` inside a transaction. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
