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
  Project,
  RecoveredSession,
  Session,
  SessionStatus,
  UpdateContextEntryInput,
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
