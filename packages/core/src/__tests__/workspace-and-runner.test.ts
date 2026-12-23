import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { AgentRegistry, ReplayFixtureAdapter } from '@sapcode/agent-core';
import type { EventEnvelopeV1 } from '@sapcode/contracts';
import { runGit } from '@sapcode/git';
import { startCoreServer, type CoreServerHandle } from '../index.js';

const cleanupPaths: string[] = [];
const activeServers: CoreServerHandle[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupPaths.push(dir);
  return dir;
}

async function waitFor<T>(predicate: () => T | undefined | false, timeoutMs = 5_000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = predicate();
    if (res) return res;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting after ${timeoutMs}ms`);
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) await srv.close();
  }
  while (cleanupPaths.length > 0) {
    const p = cleanupPaths.pop();
    if (p) {
      try {
        fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      } catch {
        // Ignore transient Windows handle release delay on temp directories
      }
    }
  }
});

describe('@sapcode/core Slice 2.3 Workspace Files, Live Runner & PTY Host', () => {
  it('lists, reads, atomically writes workspace files and blocks path/git escapes & binary leaks', async () => {
    const dir = makeTempDir('sapcode-files-');
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await runGit(repoDir, ['init', '-b', 'main']);
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'src', 'hello.ts'), 'export const x = 1;\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'binary.dat'), Buffer.from([0x00, 0x01, 0x02, 0x03]));

    const srv = await startCoreServer({ dbPath: path.join(dir, 'core.sqlite'), port: 0 });
    activeServers.push(srv);
    const headers = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    const projRes = await fetch(`${srv.baseUrl}/v1/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Repo', rootPath: repoDir }),
    });
    expect(projRes.status).toBe(201);
    const project = (await projRes.json()) as { id: string };

    const listRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/files`, { headers });
    expect(listRes.status).toBe(200);
    const entries = (await listRes.json()) as Array<{ name: string; kind: string }>;
    expect(entries.some((e) => e.name === 'src' && e.kind === 'directory')).toBe(true);
    expect(entries.some((e) => e.name === '.git')).toBe(false);

    const writeRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/file`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ relativePath: 'src/hello.ts', content: 'export const x = 42;\n' }),
    });
    expect(writeRes.status).toBe(200);

    const readRes = await fetch(
      `${srv.baseUrl}/v1/projects/${project.id}/file?path=${encodeURIComponent('src/hello.ts')}`,
      { headers },
    );
    expect(readRes.status).toBe(200);
    const fileData = (await readRes.json()) as { content: string; isBinary: boolean };
    expect(fileData.isBinary).toBe(false);
    expect(fileData.content).toBe('export const x = 42;\n');

    const binRes = await fetch(
      `${srv.baseUrl}/v1/projects/${project.id}/file?path=${encodeURIComponent('binary.dat')}`,
      { headers },
    );
    expect(binRes.status).toBe(200);
    const binData = (await binRes.json()) as { content: string; isBinary: boolean };
    expect(binData.isBinary).toBe(true);
    expect(binData.content).toBe('');

    const gitEscape = await fetch(
      `${srv.baseUrl}/v1/projects/${project.id}/file?path=${encodeURIComponent('.git/config')}`,
      { headers },
    );
    expect(gitEscape.status).toBe(400);

    const traversal = await fetch(
      `${srv.baseUrl}/v1/projects/${project.id}/file?path=${encodeURIComponent('../outside.txt')}`,
      { headers },
    );
    expect(traversal.status).toBe(400);
  });

  it('runs a live ReplayFixture turn, streams WS events, rejects tampered approval digests, and completes', async () => {
    const dir = makeTempDir('sapcode-runner-');
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);

    const registry = new AgentRegistry();
    registry.register(
      new ReplayFixtureAdapter({
        events: [
          {
            correlationId: 'cor_1',
            runId: 'run_1',
            type: 'message.delta',
            payload: { delta: 'Working on task...' },
          },
        ],
        pendingApproval: {
          approvalId: 'apr_exec_1',
          target: 'pnpm test',
          args: { cmd: 'pnpm test' },
        },
      }),
    );

    const srv = await startCoreServer({
      dbPath: path.join(dir, 'core.sqlite'),
      port: 0,
      agentRegistry: registry,
    });
    activeServers.push(srv);
    const headers = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    const project = (await (
      await fetch(`${srv.baseUrl}/v1/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'RunnerRepo', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    const session = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${project.id}/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Live Turn', runtimeId: 'replay-fixture' }),
      })
    ).json()) as { id: string };

    const ticket = (await (
      await fetch(`${srv.baseUrl}/v1/auth/ws-ticket`, { method: 'POST', headers: { authorization: headers.authorization } })
    ).json()) as { ticket: string };

    const receivedEvents: EventEnvelopeV1[] = [];
    const ws = new WebSocket(`${srv.wsBaseUrl}/v1/events/ws?ticket=${ticket.ticket}&sessionId=${session.id}`);
    ws.on('message', (raw) => {
      receivedEvents.push(JSON.parse(raw.toString()) as EventEnvelopeV1);
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (err) => reject(err));
    });

    const turnRes = await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Run tests please' }),
    });
    expect(turnRes.status).toBe(202);

    const approvalEvt = await waitFor(() =>
      receivedEvents.find((e) => e.type === 'approval.requested'),
    );
    const actionDigest = approvalEvt.payload.actionDigest as string;
    expect(/^[0-9a-f]{64}$/u.test(actionDigest)).toBe(true);

    // Reject tampered digest with 409 Conflict
    const tamperRes = await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/approvals`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        approvalId: 'apr_exec_1',
        actionDigest: 'sha256:tampered-digest',
        decision: 'allow',
      }),
    });
    expect(tamperRes.status).toBe(409);

    // Approve with matching digest
    const approveRes = await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/approvals`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        approvalId: 'apr_exec_1',
        actionDigest,
        decision: 'allow',
      }),
    });
    expect(approveRes.status).toBe(200);

    await waitFor(() =>
      receivedEvents.find(
        (e) => e.type === 'session.status' && e.payload.status === 'succeeded',
      ),
    );
    ws.close();
  });

  it('spawns Rust PTY host, streams output over WS, provides cold-park snapshot, and handles emergency-stop', async () => {
    const dir = makeTempDir('sapcode-pty-');
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);

    const srv = await startCoreServer({ dbPath: path.join(dir, 'core.sqlite'), port: 0 });
    activeServers.push(srv);
    const headers = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    const project = (await (
      await fetch(`${srv.baseUrl}/v1/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'PtyRepo', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    const shellCmd = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
    const ptyRes = await fetch(`${srv.baseUrl}/v1/pty`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ projectId: project.id, cmd: shellCmd, cols: 80, rows: 24 }),
    });
    expect(ptyRes.status).toBe(201);
    const pty = (await ptyRes.json()) as { ptyId: string; running: boolean };
    expect(pty.running).toBe(true);

    const ticket = (await (
      await fetch(`${srv.baseUrl}/v1/auth/ws-ticket`, { method: 'POST', headers: { authorization: headers.authorization } })
    ).json()) as { ticket: string };

    let streamText = '';
    const ws = new WebSocket(`${srv.wsBaseUrl}/v1/pty/${pty.ptyId}/ws?ticket=${ticket.ticket}`);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string; data?: string };
      if (msg.type === 'data' && typeof msg.data === 'string') {
        streamText += msg.data;
      }
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (err) => reject(err));
    });

    ws.send(
      JSON.stringify({
        type: 'input',
        data: process.platform === 'win32' ? 'echo SAPCODE_PTY_OK\r\n' : 'echo SAPCODE_PTY_OK\n',
      }),
    );
    await waitFor(() => (streamText.includes('SAPCODE_PTY_OK') ? true : false), 8_000);

    const snapRes = await fetch(`${srv.baseUrl}/v1/pty/${pty.ptyId}/snapshot`, {
      headers: { authorization: headers.authorization },
    });
    expect(snapRes.status).toBe(200);
    const snap = (await snapRes.json()) as { data: string };
    expect(snap.data).toContain('SAPCODE_PTY_OK');

    const stopRes = await fetch(`${srv.baseUrl}/v1/emergency-stop`, {
      method: 'POST',
      headers: { authorization: headers.authorization },
    });
    expect(stopRes.status).toBe(200);
    const stopJson = (await stopRes.json()) as { stopped: boolean };
    expect(stopJson.stopped).toBe(true);

    const listPtysRes = await fetch(`${srv.baseUrl}/v1/pty`, {
      headers: { authorization: headers.authorization },
    });
    const ptys = (await listPtysRes.json()) as Array<{ ptyId: string; running: boolean }>;
    const afterStop = ptys.find((p) => p.ptyId === pty.ptyId);
    expect(afterStop?.running).toBe(false);

    ws.close();
  });
});
