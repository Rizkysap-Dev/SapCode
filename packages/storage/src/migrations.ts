import type { DatabaseSync } from 'node:sqlite';
import { createDatabaseSnapshot, restoreDatabaseSnapshot, type SnapshotManifest } from './snapshot.js';

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly upSql: string;
}

export class SchemaVersionTooNewError extends Error {
  readonly code = 'SCHEMA_VERSION_TOO_NEW' as const;

  constructor(dbVersion: number, supportedVersion: number) {
    super(`Database schema version ${dbVersion} is newer than supported version ${supportedVersion}`);
    this.name = 'SchemaVersionTooNewError';
  }
}

export const FOUNDATION_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: '001_foundation',
    upSql: `
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        runtime_id TEXT NOT NULL,
        policy_profile TEXT NOT NULL,
        isolation_tier TEXT NOT NULL,
        status TEXT NOT NULL,
        last_seq INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS events (
        event_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        schema_version TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        UNIQUE(session_id, seq)
      );

      CREATE TABLE IF NOT EXISTS outbox_jobs (
        job_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        event_id TEXT NOT NULL REFERENCES events(event_id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS approvals (
        approval_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        action_digest TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        decision TEXT NOT NULL,
        decided_by TEXT NOT NULL,
        decided_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_events (
        audit_id TEXT PRIMARY KEY,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        decision TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        timestamp TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: '002_project_context',
    upSql: `
      CREATE TABLE IF NOT EXISTS project_context_entries (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_project_context_project_pinned
        ON project_context_entries(project_id, pinned DESC, updated_at DESC);
    `,
  },
];

export function applyMigrations(
  db: DatabaseSync,
  dbPath: string,
  migrations: readonly Migration[] = FOUNDATION_MIGRATIONS,
): { readonly appliedCount: number; readonly snapshot: SnapshotManifest | null } {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const maxRow = db.prepare('SELECT COALESCE(MAX(version), 0) AS max_ver FROM schema_migrations').get() as
    | { max_ver: number }
    | undefined;
  const currentVersion = maxRow?.max_ver ?? 0;
  const maxSupported = migrations.reduce((acc, m) => Math.max(acc, m.version), 0);

  if (currentVersion > maxSupported) {
    throw new SchemaVersionTooNewError(currentVersion, maxSupported);
  }

  const pending = migrations
    .filter((m) => m.version > currentVersion)
    .sort((a, b) => a.version - b.version);

  if (pending.length === 0) {
    return { appliedCount: 0, snapshot: null };
  }

  const snapshot = createDatabaseSnapshot(dbPath, `pre-v${pending[0]?.version ?? 0}`);

  const insertMigration = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
  );

  try {
    for (const migration of pending) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(migration.upSql);
        insertMigration.run(migration.version, migration.name, new Date().toISOString());
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
  } catch (err) {
    if (snapshot) {
      db.close();
      restoreDatabaseSnapshot(dbPath, snapshot);
    }
    throw err;
  }

  return { appliedCount: pending.length, snapshot };
}
