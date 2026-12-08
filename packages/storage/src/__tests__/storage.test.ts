import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyMigrations,
  FOUNDATION_MIGRATIONS,
  SchemaVersionTooNewError,
  StorageClient,
} from '../index.js';

const tempDirs: string[] = [];

function makeTempDb(name = 'test.sqlite'): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sapcode-storage-'));
  tempDirs.push(dir);
  return { dir, dbPath: path.join(dir, name) };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('@sapcode/storage worker & migrations', () => {
  it('persists projects, sessions, transactional outbox events, and redacts secrets', async () => {
    const { dbPath } = makeTempDb();
    const client = new StorageClient(dbPath);

    try {
      const project = await client.createProject({ name: 'Demo', rootPath: '/tmp/demo-repo' });
      const session = await client.createSession(project.id, {
        title: 'First Session',
        runtimeId: 'codex',
        policyProfile: 'balanced',
        isolationTier: 'protocol_gated',
      });

      const ev1 = await client.appendEventWithOutbox(
        session.id,
        {
          correlationId: 'cor_1',
          runId: 'run_1',
          type: 'message.delta',
          payload: { text: 'Using key sk-1234567890abcdef123456' },
        },
        { nextStatus: 'running', outboxKind: 'dispatch_turn' },
      );

      expect(ev1.seq).toBe(1);
      expect(ev1.payload.text).toBe('Using key [REDACTED]');

      const updatedSession = await client.getSession(session.id);
      expect(updatedSession?.status).toBe('running');
      expect(updatedSession?.lastSeq).toBe(1);

      const replayed = await client.listEventsAfter(session.id, 0);
      expect(replayed).toHaveLength(1);
      expect(replayed[0]?.eventId).toBe(ev1.eventId);
    } finally {
      await client.close();
    }
  });

  it('rejects databases created by newer schema versions and rolls back failed migrations via snapshot', () => {
    const { dbPath } = makeTempDb('rollback.sqlite');
    const db1 = new DatabaseSync(dbPath);
    applyMigrations(db1, dbPath, FOUNDATION_MIGRATIONS);
    db1.prepare('INSERT INTO projects (id, name, root_path, created_at) VALUES (?, ?, ?, ?)').run(
      'prj_keep',
      'Preserved',
      '/tmp/preserved',
      new Date().toISOString(),
    );
    db1.close();

    // Simulate failed next migration -> must restore current snapshot cleanly
    const db2 = new DatabaseSync(dbPath);
    expect(() =>
      applyMigrations(db2, dbPath, [
        ...FOUNDATION_MIGRATIONS,
        {
          version: FOUNDATION_MIGRATIONS.length + 1,
          name: '003_broken',
          upSql: 'ALTER TABLE projects ADD COLUMN extra TEXT; INVALID SQL SYNTAX HERE;',
        },
      ]),
    ).toThrow();

    const dbVerify = new DatabaseSync(dbPath);
    const project = dbVerify.prepare('SELECT name FROM projects WHERE id = ?').get('prj_keep') as
      | { name: string }
      | undefined;
    expect(project?.name).toBe('Preserved');

    // Simulate future version guard
    dbVerify.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
      99,
      '099_future',
      new Date().toISOString(),
    );
    expect(() => applyMigrations(dbVerify, dbPath, FOUNDATION_MIGRATIONS)).toThrow(SchemaVersionTooNewError);
    dbVerify.close();
  });

  it('persists CTX-01 project context with secret redaction, pinned ordering, and recovers interrupted sessions', async () => {
    const { dbPath } = makeTempDb('context-recovery.sqlite');
    const client = new StorageClient(dbPath);

    try {
      const project = await client.createProject({ name: 'CtxRepo', rootPath: '/tmp/ctx-repo' });

      const unpinned = await client.createContextEntry(project.id, {
        kind: 'fact',
        title: 'Repo Token Leak Test',
        content: 'Do not store sk-secret1234567890abcdef',
        pinned: false,
      });
      expect(unpinned.content).toBe('Do not store [REDACTED]');

      const pinned = await client.createContextEntry(project.id, {
        kind: 'decision',
        title: 'Strict TS',
        content: 'All packages enforce exactOptionalPropertyTypes.',
        pinned: true,
      });

      const list = await client.listContextEntries(project.id);
      expect(list).toHaveLength(2);
      expect(list[0]?.id).toBe(pinned.id);

      const updated = await client.updateContextEntry(unpinned.id, {
        pinned: true,
        content: 'Updated gh_token_placeholder AKIAIOSFODNN7EXAMPLE',
      });
      expect(updated?.pinned).toBe(true);
      expect(updated?.content).toContain('[REDACTED]');

      expect(await client.deleteContextEntry(unpinned.id)).toBe(true);
      expect(await client.listContextEntries(project.id)).toHaveLength(1);

      // Simulate active/awaiting vs terminal/queued sessions prior to crash
      const runningSess = await client.createSession(project.id, {
        title: 'Running',
        runtimeId: 'codex',
        policyProfile: 'balanced',
        isolationTier: 'protocol_gated',
      });
      await client.appendEventWithOutbox(
        runningSess.id,
        { correlationId: 'c1', runId: 'r1', type: 'session.status', payload: { status: 'running' } },
        { nextStatus: 'running' },
      );

      const awaitingSess = await client.createSession(project.id, {
        title: 'Awaiting',
        runtimeId: 'claude',
        policyProfile: 'balanced',
        isolationTier: 'protocol_gated',
      });
      await client.appendEventWithOutbox(
        awaitingSess.id,
        { correlationId: 'c2', runId: 'r2', type: 'approval.requested', payload: { approvalId: 'a1' } },
        { nextStatus: 'awaiting_approval' },
      );

      const succeededSess = await client.createSession(project.id, {
        title: 'Done',
        runtimeId: 'codex',
        policyProfile: 'balanced',
        isolationTier: 'protocol_gated',
      });
      await client.appendEventWithOutbox(
        succeededSess.id,
        { correlationId: 'c3', runId: 'r3', type: 'session.status', payload: { status: 'succeeded' } },
        { nextStatus: 'succeeded' },
      );

      const recovered = await client.recoverInterruptedSessions();
      expect(recovered).toHaveLength(2);
      expect(recovered.map((r) => r.sessionId).sort()).toEqual([awaitingSess.id, runningSess.id].sort());

      const r1 = await client.getSession(runningSess.id);
      const r2 = await client.getSession(awaitingSess.id);
      const r3 = await client.getSession(succeededSess.id);
      expect(r1?.status).toBe('interrupted_unknown');
      expect(r2?.status).toBe('interrupted_unknown');
      expect(r3?.status).toBe('succeeded');

      const recoveryEvents = await client.listEventsAfter(runningSess.id, 1);
      expect(recoveryEvents).toHaveLength(1);
      expect(recoveryEvents[0]?.type).toBe('session.status');
      expect(recoveryEvents[0]?.payload.status).toBe('interrupted_unknown');
    } finally {
      await client.close();
    }
  });

  it('indexes memory with FTS5 Porter stemming, enforces cross-project isolation, locks, and purges index on delete', async () => {
    const { dbPath } = makeTempDb('memory-fts5.sqlite');
    const client = new StorageClient(dbPath);

    try {
      const pA = await client.createProject({ name: 'Alpha', rootPath: '/tmp/alpha-repo' });
      const pB = await client.createProject({ name: 'Beta', rootPath: '/tmp/beta-repo' });

      const memA = await client.createMemoryEntry({
        scope: 'project',
        scopeId: pA.id,
        projectId: pA.id,
        kind: 'decision',
        title: 'Indexing Architecture',
        content: 'Full-text retrieval uses Porter stemming across indexed memories.',
        sourcePath: null,
        sourceSha256: null,
        pinned: true,
        locked: true,
      });

      await client.createMemoryEntry({
        scope: 'project',
        scopeId: pB.id,
        projectId: pB.id,
        kind: 'fact',
        title: 'Beta Secret Rule',
        content: 'Only Beta sees indexing token info.',
        sourcePath: null,
        sourceSha256: null,
        pinned: false,
        locked: false,
      });

      // Porter stem 'index' matches 'Indexing' & 'indexed' only within Project A
      const hitsA = await client.searchMemoryEntries({ query: 'index', projectId: pA.id });
      expect(hitsA).toHaveLength(1);
      expect(hitsA[0]?.entry.id).toBe(memA.id);
      expect(hitsA[0]?.snippet).toContain('[');

      const listB = await client.listMemoryEntries({ projectId: pB.id });
      expect(listB.every((m) => m.projectId === pB.id)).toBe(true);

      // Lock prevents both editing and deletion
      await expect(client.updateMemoryEntry(memA.id, { title: 'Tampered' })).rejects.toThrow(
        /MEMORY_LOCKED/,
      );
      await expect(client.deleteMemoryEntry(memA.id)).rejects.toThrow(/MEMORY_LOCKED/);

      // Unlock then edit & delete purges FTS5 index completely
      const unlocked = await client.updateMemoryEntry(memA.id, {
        locked: false,
        title: 'Updated Indexing',
      });
      expect(unlocked?.locked).toBe(false);
      expect(await client.deleteMemoryEntry(memA.id)).toBe(true);

      const afterDeleteHits = await client.searchMemoryEntries({ query: 'index', projectId: pA.id });
      expect(afterDeleteHits).toHaveLength(0);
    } finally {
      await client.close();
    }
  });

  it('persists versioned custom agents with secret redaction, cloning, and orchestration run/tasks', async () => {
    const { dbPath } = makeTempDb('agents-orc.sqlite');
    const client = new StorageClient(dbPath);

    try {
      const created = await client.createCustomAgent({
        name: 'Audit Agent',
        role: 'security',
        instructions: 'Review with key sk-1234567890abcdef123456 redacted',
        runtimeId: 'codex',
        policyProfile: 'strict',
        isolationTier: 'protocol_gated',
        toolAllowlist: ['git.read', 'file.read'],
        maxTurns: 5,
      });
      expect(created.version).toBe(1);
      expect(created.instructions).toContain('[REDACTED]');

      const updated = await client.updateCustomAgent(created.id, {
        instructions: 'Updated strict checklist',
      });
      expect(updated?.version).toBe(2);

      const cloned = await client.cloneCustomAgent(created.id, 'Audit Clone');
      expect(cloned?.version).toBe(1);
      expect(cloned?.name).toBe('Audit Clone');

      const project = await client.createProject({ name: 'OrchRepo', rootPath: '/tmp/orch-repo' });
      const run = await client.createOrchestrationRun({
        projectId: project.id,
        title: 'Two Step',
        parentPolicyProfile: 'balanced',
        maxConcurrency: 2,
        resolvedTasks: [
          {
            taskKey: 't1',
            title: 'Task 1',
            prompt: 'Do 1',
            runtimeId: 'codex',
            customAgentId: created.id,
            policyProfile: 'strict',
            dependsOn: [],
            ownedPaths: ['src/a.ts'],
            useIsolatedWorktree: false,
          },
        ],
      });
      expect(run.tasks).toHaveLength(1);
      expect(run.tasks[0]?.customAgentId).toBe(created.id);

      const updatedTask = await client.updateOrchestrationTask(run.tasks[0]!.id, {
        status: 'succeeded',
        outputSummary: 'Finished token sk-1234567890abcdef123456',
      });
      expect(updatedTask?.status).toBe('succeeded');
      expect(updatedTask?.outputSummary).toContain('[REDACTED]');
    } finally {
      await client.close();
    }
  });
});
