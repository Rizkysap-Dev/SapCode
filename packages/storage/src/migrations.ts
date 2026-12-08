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
  {
    version: 3,
    name: '003_memory_fts5',
    upSql: `
      CREATE TABLE IF NOT EXISTS memory_entries (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        source_path TEXT,
        source_sha256 TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        locked INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_memory_entries_project_scope
        ON memory_entries(project_id, scope, pinned DESC, updated_at DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS memory_entries_fts
        USING fts5(entry_id UNINDEXED, title, content, tokenize='porter unicode61');

      CREATE TABLE IF NOT EXISTS session_handoffs (
        handoff_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        from_session_id TEXT NOT NULL,
        from_runtime_id TEXT NOT NULL,
        to_session_id TEXT NOT NULL,
        to_runtime_id TEXT NOT NULL,
        bundle_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 4,
    name: '004_agents_and_orchestration',
    upSql: `
      CREATE TABLE IF NOT EXISTS custom_agents (
        id TEXT PRIMARY KEY,
        version INTEGER NOT NULL DEFAULT 1,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        instructions TEXT NOT NULL,
        runtime_id TEXT NOT NULL,
        model TEXT,
        policy_profile TEXT NOT NULL,
        isolation_tier TEXT NOT NULL,
        tool_allowlist_json TEXT NOT NULL,
        max_turns INTEGER NOT NULL DEFAULT 10,
        max_budget_usd REAL,
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS orchestration_runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        parent_policy_profile TEXT NOT NULL,
        max_concurrency INTEGER NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS orchestration_tasks (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES orchestration_runs(id) ON DELETE CASCADE,
        task_key TEXT NOT NULL,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        runtime_id TEXT NOT NULL,
        custom_agent_id TEXT REFERENCES custom_agents(id) ON DELETE SET NULL,
        policy_profile TEXT NOT NULL,
        depends_on_json TEXT NOT NULL,
        owned_paths_json TEXT NOT NULL,
        use_isolated_worktree INTEGER NOT NULL DEFAULT 0,
        worktree_path TEXT,
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        status TEXT NOT NULL,
        output_summary TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(run_id, task_key)
      );
    `,
  },
  {
    version: 5,
    name: '005_extensions',
    upSql: `
      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        scope TEXT NOT NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        transport TEXT NOT NULL,
        command TEXT,
        args_json TEXT NOT NULL,
        url TEXT,
        env_refs_json TEXT NOT NULL,
        allowed_tools_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_mcp_servers_scope_project
        ON mcp_servers(scope, project_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS skills_registry (
        id TEXT PRIMARY KEY,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        source_path TEXT NOT NULL,
        content_sha256 TEXT NOT NULL,
        version TEXT,
        compatible_runtimes_json TEXT NOT NULL,
        selection_mode TEXT NOT NULL DEFAULT 'manual',
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, source_path)
      );
    `,
  },
  {
    version: 6,
    name: '006_paired_nodes',
    upSql: `
      CREATE TABLE IF NOT EXISTS paired_nodes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        platform TEXT NOT NULL,
        role TEXT NOT NULL,
        capabilities_json TEXT NOT NULL,
        token_sha256 TEXT NOT NULL UNIQUE,
        paired_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        revoked_at TEXT
      );
    `,
  },
  {
    version: 7,
    name: '007_workflows',
    upSql: `
      CREATE TABLE IF NOT EXISTS workflow_definitions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        schema_version TEXT NOT NULL DEFAULT '1.0',
        version INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        triggers_json TEXT NOT NULL,
        steps_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_workflow_defs_project ON workflow_definitions(project_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS workflow_runs (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL REFERENCES workflow_definitions(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        trigger_kind TEXT NOT NULL,
        trigger_key TEXT,
        deduplication_key TEXT,
        status TEXT NOT NULL,
        workflow_version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_workflow_runs_project ON workflow_runs(project_id, created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_runs_dedup
        ON workflow_runs(workflow_id, deduplication_key)
        WHERE deduplication_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS workflow_step_runs (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
        step_key TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 0,
        exit_code INTEGER,
        output TEXT NOT NULL DEFAULT '',
        artifacts_json TEXT NOT NULL DEFAULT '[]',
        error TEXT,
        started_at TEXT,
        finished_at TEXT,
        UNIQUE(run_id, step_key)
      );
    `,
  },
  {
    version: 8,
    name: '008_system_settings',
    upSql: `
      CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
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
