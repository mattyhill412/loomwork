// Versioned schema. Append new migrations to the end; never edit one that has shipped.
// Timestamps are ISO-8601 strings. Deleting a project cascades to its waves, ideas, questions, workers and builds
// (Greenlight's records only; the project folder on disk is never touched).
export const migrations: readonly string[] = [
  /* v1 */ `
  CREATE TABLE projects (
    id             TEXT PRIMARY KEY,
    name           TEXT NOT NULL,
    path           TEXT NOT NULL,
    engine         TEXT NOT NULL,
    engine_version TEXT,
    added_at       TEXT NOT NULL,
    last_opened_at TEXT
  );
  CREATE UNIQUE INDEX projects_path ON projects (path COLLATE NOCASE);

  CREATE TABLE waves (
    project     TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    n           INTEGER NOT NULL,
    status      TEXT NOT NULL,
    design_text TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    shipped_at  TEXT,
    "commit"    TEXT,
    PRIMARY KEY (project, n)
  );

  CREATE TABLE ideas (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    wave       INTEGER,
    text       TEXT NOT NULL,
    status     TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX ideas_project ON ideas (project, wave);

  CREATE TABLE questions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project     TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    wave        INTEGER,
    text        TEXT NOT NULL,
    answer      TEXT,
    created_at  TEXT NOT NULL,
    answered_at TEXT
  );
  CREATE INDEX questions_project ON questions (project, wave);

  CREATE TABLE workers (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    slug        TEXT NOT NULL,
    project     TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    wave        INTEGER,
    state       TEXT NOT NULL,
    branch      TEXT,
    worktree    TEXT,
    started_at  TEXT,
    finished_at TEXT,
    bump        TEXT,
    why         TEXT,
    UNIQUE (project, slug)
  );

  CREATE TABLE builds (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project     TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    wave        INTEGER,
    version     TEXT,
    status      TEXT NOT NULL,
    target      TEXT,
    output_path TEXT,
    started_at  TEXT NOT NULL,
    finished_at TEXT,
    log         TEXT
  );
  CREATE INDEX builds_project ON builds (project);

  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  /* v2 (worker-manager): agent run details for each worker. */ `
  ALTER TABLE workers ADD COLUMN session_id TEXT;
  ALTER TABLE workers ADD COLUMN cost_usd REAL;
  ALTER TABLE workers ADD COLUMN last_text TEXT;
  ALTER TABLE workers ADD COLUMN blocked_question TEXT;
  ALTER TABLE workers ADD COLUMN report TEXT;
  `,
  /* v3 (commander): stored wave plans. */ `
  CREATE TABLE plans (
    project    TEXT NOT NULL,
    wave       INTEGER NOT NULL,
    plan       TEXT NOT NULL,
    launched   TEXT NOT NULL DEFAULT '[]',
    version    TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (project, wave),
    FOREIGN KEY (project, wave) REFERENCES waves (project, n) ON DELETE CASCADE
  );
  `,
  /* v4 (chat): general chats, independent of projects. Deleting a chat cascades to its messages. */ `
  CREATE TABLE chats (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    session_id TEXT,
    context    TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE chat_messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id    TEXT NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
    role       TEXT NOT NULL,
    text       TEXT NOT NULL,
    cost_usd   REAL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX chat_messages_chat ON chat_messages (chat_id, id);
  `,
  /* v5 (builds): player build details. Extends the v1 builds table; status is now queued | running | ok | failed | cancelled. */ `
  ALTER TABLE builds ADD COLUMN "commit" TEXT;
  ALTER TABLE builds ADD COLUMN exe_path TEXT;
  ALTER TABLE builds ADD COLUMN size_bytes INTEGER;
  ALTER TABLE builds ADD COLUMN tests_json TEXT;
  ALTER TABLE builds ADD COLUMN screenshots_json TEXT;
  ALTER TABLE builds ADD COLUMN error TEXT;
  ALTER TABLE builds ADD COLUMN log_path TEXT;
  `,
  /* v6 (usage-data): Claude usage. Greenlight's run tags, deduped per-message token counts read from Claude Code's
     local session logs (numbers, model, timestamps and ids only, never message text), and the log scan state. */ `
  CREATE TABLE usage_runs (
    session_id TEXT PRIMARY KEY,
    kind       TEXT NOT NULL,
    project_id TEXT,
    wave_id    INTEGER,
    worker_id  INTEGER,
    chat_id    TEXT,
    label      TEXT,
    started_at TEXT NOT NULL
  );

  CREATE TABLE usage_entries (
    key            TEXT PRIMARY KEY,
    session_id     TEXT NOT NULL,
    ts             TEXT NOT NULL,
    model          TEXT NOT NULL,
    input          INTEGER NOT NULL DEFAULT 0,
    output         INTEGER NOT NULL DEFAULT 0,
    cache_write_5m INTEGER NOT NULL DEFAULT 0,
    cache_write_1h INTEGER NOT NULL DEFAULT 0,
    cache_read     INTEGER NOT NULL DEFAULT 0,
    cost_usd       REAL NOT NULL DEFAULT 0,
    log_project    TEXT
  );
  CREATE INDEX usage_entries_ts ON usage_entries (ts);
  CREATE INDEX usage_entries_session ON usage_entries (session_id);

  CREATE TABLE usage_files (
    path     TEXT PRIMARY KEY,
    size     INTEGER NOT NULL,
    mtime_ms REAL NOT NULL,
    offset   INTEGER NOT NULL
  );
  `,
  /* v7 (test-speed): how each merge (or "Run all tests on dev") was tested: level, the merged tree, per-mode
     counts and times, and the slowest tests of the run (JSON), for the safety net, tree-hash skips and the Tests card. */ `
  CREATE TABLE test_runs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id   TEXT NOT NULL,
    worker_id    INTEGER,
    wave_id      INTEGER,
    kind         TEXT NOT NULL DEFAULT 'merge',
    label        TEXT,
    level        TEXT NOT NULL,
    tree_hash    TEXT,
    edit_passed  INTEGER,
    edit_failed  INTEGER,
    edit_skipped INTEGER,
    play_passed  INTEGER,
    play_failed  INTEGER,
    play_skipped INTEGER,
    edit_ms      INTEGER,
    play_ms      INTEGER,
    duration_ms  INTEGER NOT NULL DEFAULT 0,
    ok           INTEGER NOT NULL,
    merged       INTEGER NOT NULL DEFAULT 0,
    reused       INTEGER NOT NULL DEFAULT 0,
    scope        TEXT,
    slowest_json TEXT,
    finished_at  TEXT NOT NULL
  );
  CREATE INDEX test_runs_project ON test_runs (project_id, id);
  CREATE INDEX test_runs_tree ON test_runs (project_id, tree_hash);
  `,
  /* v8 (test-timings): every test's time in each recorded run (the last 30 runs per project), for the
     Test times section: slowest tests and fixtures, time by area, and tests getting slower. */ `
  CREATE TABLE test_case_times (
    run_id   INTEGER NOT NULL REFERENCES test_runs (id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    name     TEXT NOT NULL,
    fixture  TEXT NOT NULL,
    seconds  REAL NOT NULL,
    outcome  TEXT NOT NULL
  );
  CREATE INDEX test_case_times_name ON test_case_times (name);
  CREATE INDEX test_case_times_run ON test_case_times (run_id);
  `,
];
