import crypto from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import type {
  AppendEventInput,
  ContextEntry,
  ContextEntryKind,
  CreateContextEntryInput,
  CreateProjectInput,
  CreateSessionInput,
  EventEnvelopeV1,
  HandoffBundle,
  MemoryEntry,
  MemoryScope,
  Project,
  RecoveredSession,
  Session,
  SessionStatus,
  UpdateContextEntryInput,
  UpdateMemoryEntryInput,
} from '@sapcode/contracts';
import { SCHEMA_VERSION_V1 } from '@sapcode/contracts';
import { redactSecrets, redactUnknown } from '@sapcode/security';
import { applyMigrations } from './migrations.js';

export type StorageRpcRequest =
  | { readonly id: string; readonly op: 'createProject'; readonly input: CreateProjectInput }
  | { readonly id: string; readonly op: 'listProjects' }
  | { readonly id: string; readonly op: 'getProject'; readonly projectId: string }
  | {
      readonly id: string;
      readonly op: 'createSession';
      readonly projectId: string;
      readonly input: CreateSessionInput;
    }
  | { readonly id: string; readonly op: 'listSessions'; readonly projectId: string }
  | { readonly id: string; readonly op: 'getSession'; readonly sessionId: string }
  | {
      readonly id: string;
      readonly op: 'appendEventWithOutbox';
      readonly sessionId: string;
      readonly input: AppendEventInput;
      readonly nextStatus?: SessionStatus;
      readonly outboxKind?: string;
    }
  | {
      readonly id: string;
      readonly op: 'listEventsAfter';
      readonly sessionId: string;
      readonly afterSeq: number;
      readonly limit?: number;
    }
  | {
      readonly id: string;
      readonly op: 'recordAudit';
      readonly actor: string;
      readonly action: string;
      readonly target: string;
      readonly decision: string;
      readonly correlationId: string;
    }
  | {
      readonly id: string;
      readonly op: 'createContextEntry';
      readonly projectId: string;
      readonly input: CreateContextEntryInput;
    }
  | {
      readonly id: string;
      readonly op: 'listContextEntries';
      readonly projectId: string;
      readonly kind?: ContextEntryKind;
      readonly pinnedOnly?: boolean;
      readonly limit?: number;
    }
  | {
      readonly id: string;
      readonly op: 'updateContextEntry';
      readonly entryId: string;
      readonly patch: UpdateContextEntryInput;
    }
  | { readonly id: string; readonly op: 'deleteContextEntry'; readonly entryId: string }
  | { readonly id: string; readonly op: 'recoverInterruptedSessions' }
  | {
      readonly id: string;
      readonly op: 'createMemoryEntry';
      readonly input: {
        readonly scope: MemoryScope;
        readonly scopeId: string;
        readonly projectId: string | null;
        readonly kind: ContextEntryKind;
        readonly title: string;
        readonly content: string;
        readonly sourcePath: string | null;
        readonly sourceSha256: string | null;
        readonly pinned: boolean;
        readonly locked: boolean;
      };
    }
  | {
      readonly id: string;
      readonly op: 'listMemoryEntries';
      readonly projectId: string;
      readonly scope?: MemoryScope;
      readonly limit?: number;
    }
  | {
      readonly id: string;
      readonly op: 'searchMemoryEntries';
      readonly query: string;
      readonly projectId: string;
      readonly scopes?: readonly MemoryScope[];
      readonly limit?: number;
    }
  | {
      readonly id: string;
      readonly op: 'updateMemoryEntry';
      readonly entryId: string;
      readonly patch: UpdateMemoryEntryInput;
    }
  | { readonly id: string; readonly op: 'deleteMemoryEntry'; readonly entryId: string }
  | { readonly id: string; readonly op: 'recordHandoff'; readonly bundle: HandoffBundle }
  | { readonly id: string; readonly op: 'listHandoffs'; readonly projectId: string }
  | { readonly id: string; readonly op: 'close' };

export type StorageRpcResponse =
  | { readonly id: string; readonly ok: true; readonly result: unknown }
  | { readonly id: string; readonly ok: false; readonly error: string };

const config = workerData as { readonly dbPath: string };
const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
applyMigrations(db, config.dbPath);

function mapProject(row: Record<string, unknown>): Project {
  return {
    id: String(row.id),
    name: String(row.name),
    rootPath: String(row.root_path),
    createdAt: String(row.created_at),
  };
}

function mapSession(row: Record<string, unknown>): Session {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    title: String(row.title),
    runtimeId: String(row.runtime_id),
    policyProfile: row.policy_profile as Session['policyProfile'],
    isolationTier: row.isolation_tier as Session['isolationTier'],
    status: row.status as Session['status'],
    lastSeq: Number(row.last_seq),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapEvent(row: Record<string, unknown>): EventEnvelopeV1 {
  return {
    schemaVersion: SCHEMA_VERSION_V1,
    eventId: String(row.event_id),
    seq: Number(row.seq),
    correlationId: String(row.correlation_id),
    sessionId: String(row.session_id),
    runId: String(row.run_id),
    timestamp: String(row.timestamp),
    type: row.type as EventEnvelopeV1['type'],
    payload: JSON.parse(String(row.payload_json)) as Record<string, unknown>,
  };
}

function mapContextEntry(row: Record<string, unknown>): ContextEntry {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    sessionId: row.session_id === null || row.session_id === undefined ? null : String(row.session_id),
    kind: row.kind as ContextEntryKind,
    title: String(row.title),
    content: String(row.content),
    pinned: Number(row.pinned) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapMemoryEntry(row: Record<string, unknown>): MemoryEntry {
  return {
    id: String(row.id),
    scope: row.scope as MemoryScope,
    scopeId: String(row.scope_id),
    projectId: row.project_id === null || row.project_id === undefined ? null : String(row.project_id),
    kind: row.kind as ContextEntryKind,
    title: String(row.title),
    content: String(row.content),
    sourcePath: row.source_path === null || row.source_path === undefined ? null : String(row.source_path),
    sourceSha256: row.source_sha256 === null || row.source_sha256 === undefined ? null : String(row.source_sha256),
    pinned: Number(row.pinned) === 1,
    locked: Number(row.locked) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function sanitizeFtsQuery(raw: string): string {
  const matches = raw.match(/[A-Za-z0-9_]+/gu) ?? [];
  const seen = new Set<string>();
  const quoted: string[] = [];
  for (const tok of matches) {
    const lower = tok.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      quoted.push(`"${tok}"`);
    }
  }
  return quoted.join(' OR ');
}

function handleRequest(req: StorageRpcRequest): unknown {
  switch (req.op) {
    case 'createProject': {
      const now = new Date().toISOString();
      const id = `prj_${crypto.randomUUID()}`;
      db.prepare('INSERT INTO projects (id, name, root_path, created_at) VALUES (?, ?, ?, ?)').run(
        id,
        req.input.name,
        req.input.rootPath,
        now,
      );
      return { id, name: req.input.name, rootPath: req.input.rootPath, createdAt: now } satisfies Project;
    }
    case 'listProjects': {
      const rows = db.prepare('SELECT id, name, root_path, created_at FROM projects ORDER BY created_at DESC').all() as Record<string, unknown>[];
      return rows.map(mapProject);
    }
    case 'getProject': {
      const row = db.prepare('SELECT id, name, root_path, created_at FROM projects WHERE id = ?').get(req.projectId) as
        | Record<string, unknown>
        | undefined;
      return row ? mapProject(row) : null;
    }
    case 'createSession': {
      const now = new Date().toISOString();
      const id = `ses_${crypto.randomUUID()}`;
      db.prepare(
        `INSERT INTO sessions (id, project_id, title, runtime_id, policy_profile, isolation_tier, status, last_seq, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      ).run(
        id,
        req.projectId,
        req.input.title,
        req.input.runtimeId,
        req.input.policyProfile,
        req.input.isolationTier,
        'queued',
        now,
        now,
      );
      return {
        id,
        projectId: req.projectId,
        title: req.input.title,
        runtimeId: req.input.runtimeId,
        policyProfile: req.input.policyProfile,
        isolationTier: req.input.isolationTier,
        status: 'queued',
        lastSeq: 0,
        createdAt: now,
        updatedAt: now,
      } satisfies Session;
    }
    case 'listSessions': {
      const rows = db
        .prepare('SELECT * FROM sessions WHERE project_id = ? ORDER BY updated_at DESC')
        .all(req.projectId) as Record<string, unknown>[];
      return rows.map(mapSession);
    }
    case 'getSession': {
      const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(req.sessionId) as
        | Record<string, unknown>
        | undefined;
      return row ? mapSession(row) : null;
    }
    case 'appendEventWithOutbox': {
      db.exec('BEGIN IMMEDIATE');
      try {
        const sessRow = db.prepare('SELECT last_seq, status FROM sessions WHERE id = ?').get(req.sessionId) as
          | { last_seq: number; status: SessionStatus }
          | undefined;
        if (!sessRow) {
          throw new Error(`Session not found: ${req.sessionId}`);
        }
        const nextSeq = Number(sessRow.last_seq) + 1;
        const now = new Date().toISOString();
        const eventId = `evt_${crypto.randomUUID()}`;
        const sanitizedPayload = redactUnknown(req.input.payload) as Record<string, unknown>;
        const payloadJson = JSON.stringify(sanitizedPayload);

        db.prepare(
          `INSERT INTO events (event_id, session_id, seq, schema_version, correlation_id, run_id, timestamp, type, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          eventId,
          req.sessionId,
          nextSeq,
          SCHEMA_VERSION_V1,
          req.input.correlationId,
          req.input.runId,
          now,
          req.input.type,
          payloadJson,
        );

        const nextStatus = req.nextStatus ?? sessRow.status;
        db.prepare('UPDATE sessions SET last_seq = ?, status = ?, updated_at = ? WHERE id = ?').run(
          nextSeq,
          nextStatus,
          now,
          req.sessionId,
        );

        if (req.outboxKind) {
          const jobId = `job_${crypto.randomUUID()}`;
          db.prepare(
            `INSERT INTO outbox_jobs (job_id, session_id, event_id, kind, status, payload_json, created_at)
             VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
          ).run(jobId, req.sessionId, eventId, req.outboxKind, payloadJson, now);
        }

        db.exec('COMMIT');
        return {
          schemaVersion: SCHEMA_VERSION_V1,
          eventId,
          seq: nextSeq,
          correlationId: req.input.correlationId,
          sessionId: req.sessionId,
          runId: req.input.runId,
          timestamp: now,
          type: req.input.type,
          payload: sanitizedPayload,
        } satisfies EventEnvelopeV1;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    case 'listEventsAfter': {
      const limit = req.limit ?? 200;
      const rows = db
        .prepare('SELECT * FROM events WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
        .all(req.sessionId, req.afterSeq, limit) as Record<string, unknown>[];
      return rows.map(mapEvent);
    }
    case 'recordAudit': {
      const auditId = `aud_${crypto.randomUUID()}`;
      const ts = new Date().toISOString();
      db.prepare(
        `INSERT INTO audit_events (audit_id, actor, action, target, decision, correlation_id, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(auditId, req.actor, req.action, req.target, req.decision, req.correlationId, ts);
      return { auditId, timestamp: ts };
    }
    case 'createContextEntry': {
      const now = new Date().toISOString();
      const id = `ctx_${crypto.randomUUID()}`;
      const sessionId = req.input.sessionId ?? null;
      const safeTitle = redactSecrets(req.input.title);
      const safeContent = redactSecrets(req.input.content);
      const pinnedInt = req.input.pinned ? 1 : 0;

      db.prepare(
        `INSERT INTO project_context_entries (id, project_id, session_id, kind, title, content, pinned, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        req.projectId,
        sessionId,
        req.input.kind,
        safeTitle,
        safeContent,
        pinnedInt,
        now,
        now,
      );

      return {
        id,
        projectId: req.projectId,
        sessionId,
        kind: req.input.kind,
        title: safeTitle,
        content: safeContent,
        pinned: req.input.pinned,
        createdAt: now,
        updatedAt: now,
      } satisfies ContextEntry;
    }
    case 'listContextEntries': {
      const clauses = ['project_id = ?'];
      const params: (string | number)[] = [req.projectId];
      if (req.kind !== undefined) {
        clauses.push('kind = ?');
        params.push(req.kind);
      }
      if (req.pinnedOnly) {
        clauses.push('pinned = 1');
      }
      const limit = req.limit ?? 100;
      params.push(limit);

      const sql = `SELECT * FROM project_context_entries WHERE ${clauses.join(' AND ')} ORDER BY pinned DESC, updated_at DESC LIMIT ?`;
      const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
      return rows.map(mapContextEntry);
    }
    case 'updateContextEntry': {
      const existingRow = db
        .prepare('SELECT * FROM project_context_entries WHERE id = ?')
        .get(req.entryId) as Record<string, unknown> | undefined;
      if (!existingRow) {
        return null;
      }
      const existing = mapContextEntry(existingRow);
      const nextKind = req.patch.kind ?? existing.kind;
      const nextTitle = req.patch.title !== undefined ? redactSecrets(req.patch.title) : existing.title;
      const nextContent =
        req.patch.content !== undefined ? redactSecrets(req.patch.content) : existing.content;
      const nextPinned = req.patch.pinned ?? existing.pinned;
      const now = new Date().toISOString();

      db.prepare(
        `UPDATE project_context_entries
         SET kind = ?, title = ?, content = ?, pinned = ?, updated_at = ?
         WHERE id = ?`,
      ).run(nextKind, nextTitle, nextContent, nextPinned ? 1 : 0, now, req.entryId);

      return {
        ...existing,
        kind: nextKind,
        title: nextTitle,
        content: nextContent,
        pinned: nextPinned,
        updatedAt: now,
      } satisfies ContextEntry;
    }
    case 'deleteContextEntry': {
      const info = db.prepare('DELETE FROM project_context_entries WHERE id = ?').run(req.entryId);
      return Number(info.changes) > 0;
    }
    case 'recoverInterruptedSessions': {
      db.exec('BEGIN IMMEDIATE');
      try {
        const rows = db
          .prepare(
            `SELECT id, status, last_seq FROM sessions WHERE status IN ('running', 'awaiting_approval')`,
          )
          .all() as Array<{ id: string; status: SessionStatus; last_seq: number }>;

        const recovered: RecoveredSession[] = [];
        const now = new Date().toISOString();

        for (const row of rows) {
          const nextSeq = Number(row.last_seq) + 1;
          const eventId = `evt_${crypto.randomUUID()}`;
          const correlationId = `cor_recovery_${crypto.randomUUID()}`;
          const runId = `run_recovery_${crypto.randomUUID()}`;
          const payloadJson = JSON.stringify({
            status: 'interrupted_unknown',
            previousStatus: row.status,
            reason: 'daemon_restarted',
          });

          db.prepare(
            `INSERT INTO events (event_id, session_id, seq, schema_version, correlation_id, run_id, timestamp, type, payload_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'session.status', ?)`,
          ).run(eventId, row.id, nextSeq, SCHEMA_VERSION_V1, correlationId, runId, now, payloadJson);

          db.prepare('UPDATE sessions SET last_seq = ?, status = ?, updated_at = ? WHERE id = ?').run(
            nextSeq,
            'interrupted_unknown',
            now,
            row.id,
          );

          db.prepare(
            `INSERT INTO audit_events (audit_id, actor, action, target, decision, correlation_id, timestamp)
             VALUES (?, 'system', 'session.recover_interrupted', ?, 'allow', ?, ?)`,
          ).run(`aud_${crypto.randomUUID()}`, row.id, correlationId, now);

          recovered.push({
            sessionId: row.id,
            previousStatus: row.status,
            newStatus: 'interrupted_unknown',
            seq: nextSeq,
          });
        }

        db.exec('COMMIT');
        return recovered;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    case 'createMemoryEntry': {
      const now = new Date().toISOString();
      const id = `mem_${crypto.randomUUID()}`;
      const safeTitle = redactSecrets(req.input.title);
      const safeContent = redactSecrets(req.input.content);

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          `INSERT INTO memory_entries (
             id, scope, scope_id, project_id, kind, title, content, source_path, source_sha256, pinned, locked, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          req.input.scope,
          req.input.scopeId,
          req.input.projectId,
          req.input.kind,
          safeTitle,
          safeContent,
          req.input.sourcePath,
          req.input.sourceSha256,
          req.input.pinned ? 1 : 0,
          req.input.locked ? 1 : 0,
          now,
          now,
        );

        db.prepare('INSERT INTO memory_entries_fts (entry_id, title, content) VALUES (?, ?, ?)').run(
          id,
          safeTitle,
          safeContent,
        );

        db.exec('COMMIT');
        return {
          id,
          scope: req.input.scope,
          scopeId: req.input.scopeId,
          projectId: req.input.projectId,
          kind: req.input.kind,
          title: safeTitle,
          content: safeContent,
          sourcePath: req.input.sourcePath,
          sourceSha256: req.input.sourceSha256,
          pinned: req.input.pinned,
          locked: req.input.locked,
          createdAt: now,
          updatedAt: now,
        } satisfies MemoryEntry;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    case 'listMemoryEntries': {
      const clauses = ['(project_id = ? OR (project_id IS NULL AND scope = \'user\'))'];
      const params: (string | number)[] = [req.projectId];
      if (req.scope !== undefined) {
        clauses.push('scope = ?');
        params.push(req.scope);
      }
      params.push(req.limit ?? 100);
      const sql = `SELECT * FROM memory_entries WHERE ${clauses.join(' AND ')} ORDER BY pinned DESC, updated_at DESC LIMIT ?`;
      const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
      return rows.map(mapMemoryEntry);
    }
    case 'searchMemoryEntries': {
      const ftsQuery = sanitizeFtsQuery(req.query);
      if (!ftsQuery) {
        return [];
      }
      const clauses = [
        'memory_entries_fts MATCH ?',
        '(m.project_id = ? OR (m.project_id IS NULL AND m.scope = \'user\'))',
      ];
      const params: (string | number)[] = [ftsQuery, req.projectId];
      if (req.scopes && req.scopes.length > 0) {
        const placeholders = req.scopes.map(() => '?').join(', ');
        clauses.push(`m.scope IN (${placeholders})`);
        for (const s of req.scopes) {
          params.push(s);
        }
      }
      params.push(req.limit ?? 10);

      const sql = `
        SELECT m.*, bm25(memory_entries_fts) AS rank_score, snippet(memory_entries_fts, 2, '[', ']', '...', 14) AS match_snippet
        FROM memory_entries_fts
        JOIN memory_entries m ON m.id = memory_entries_fts.entry_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY m.pinned DESC, rank_score ASC
        LIMIT ?
      `;
      const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
      return rows.map((row) => ({
        entry: mapMemoryEntry(row),
        score: Number(row.rank_score),
        snippet: String(row.match_snippet ?? ''),
      }));
    }
    case 'updateMemoryEntry': {
      db.exec('BEGIN IMMEDIATE');
      try {
        const existingRow = db
          .prepare('SELECT * FROM memory_entries WHERE id = ?')
          .get(req.entryId) as Record<string, unknown> | undefined;
        if (!existingRow) {
          db.exec('COMMIT');
          return null;
        }
        const existing = mapMemoryEntry(existingRow);
        if (existing.locked && req.patch.locked !== false) {
          throw new Error('MEMORY_LOCKED: Unlock memory entry before editing');
        }

        const nextKind = req.patch.kind ?? existing.kind;
        const nextTitle = req.patch.title !== undefined ? redactSecrets(req.patch.title) : existing.title;
        const nextContent =
          req.patch.content !== undefined ? redactSecrets(req.patch.content) : existing.content;
        const nextPinned = req.patch.pinned ?? existing.pinned;
        const nextLocked = req.patch.locked ?? existing.locked;
        const now = new Date().toISOString();

        db.prepare(
          `UPDATE memory_entries
           SET kind = ?, title = ?, content = ?, pinned = ?, locked = ?, updated_at = ?
           WHERE id = ?`,
        ).run(nextKind, nextTitle, nextContent, nextPinned ? 1 : 0, nextLocked ? 1 : 0, now, req.entryId);

        db.prepare('DELETE FROM memory_entries_fts WHERE entry_id = ?').run(req.entryId);
        db.prepare('INSERT INTO memory_entries_fts (entry_id, title, content) VALUES (?, ?, ?)').run(
          req.entryId,
          nextTitle,
          nextContent,
        );

        db.exec('COMMIT');
        return {
          ...existing,
          kind: nextKind,
          title: nextTitle,
          content: nextContent,
          pinned: nextPinned,
          locked: nextLocked,
          updatedAt: now,
        } satisfies MemoryEntry;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    case 'deleteMemoryEntry': {
      db.exec('BEGIN IMMEDIATE');
      try {
        const existingRow = db
          .prepare('SELECT locked FROM memory_entries WHERE id = ?')
          .get(req.entryId) as { locked: number } | undefined;
        if (!existingRow) {
          db.exec('COMMIT');
          return false;
        }
        if (Number(existingRow.locked) === 1) {
          throw new Error('MEMORY_LOCKED: Unlock memory entry before deleting');
        }
        db.prepare('DELETE FROM memory_entries_fts WHERE entry_id = ?').run(req.entryId);
        const info = db.prepare('DELETE FROM memory_entries WHERE id = ?').run(req.entryId);
        db.exec('COMMIT');
        return Number(info.changes) > 0;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    case 'recordHandoff': {
      db.prepare(
        `INSERT INTO session_handoffs (handoff_id, project_id, from_session_id, from_runtime_id, to_session_id, to_runtime_id, bundle_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        req.bundle.handoffId,
        req.bundle.projectId,
        req.bundle.fromSessionId,
        req.bundle.fromRuntimeId,
        req.bundle.toSessionId,
        req.bundle.toRuntimeId,
        JSON.stringify(req.bundle),
        req.bundle.createdAt,
      );
      return req.bundle;
    }
    case 'listHandoffs': {
      const rows = db
        .prepare('SELECT bundle_json FROM session_handoffs WHERE project_id = ? ORDER BY created_at DESC LIMIT 50')
        .all(req.projectId) as Array<{ bundle_json: string }>;
      return rows.map((r) => JSON.parse(r.bundle_json) as HandoffBundle);
    }
    case 'close': {
      db.close();
      return { closed: true };
    }
  }
}

parentPort?.on('message', (req: StorageRpcRequest) => {
  try {
    const result = handleRequest(req);
    const res: StorageRpcResponse = { id: req.id, ok: true, result };
    parentPort?.postMessage(res);
    if (req.op === 'close') {
      process.exit(0);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    parentPort?.postMessage({ id: req.id, ok: false, error: message } satisfies StorageRpcResponse);
  }
});

parentPort?.postMessage({ id: '__ready__', ok: true, result: { ready: true } } satisfies StorageRpcResponse);
