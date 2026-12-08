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

    // Simulate failed v2 migration -> must restore v1 snapshot cleanly
    const db2 = new DatabaseSync(dbPath);
    expect(() =>
      applyMigrations(db2, dbPath, [
        ...FOUNDATION_MIGRATIONS,
        {
          version: 2,
          name: '002_broken',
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
});
