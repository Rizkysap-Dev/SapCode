import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { CommandOutputHub, startCoreServer, type CoreServerHandle } from '../index.js';

const cleanupPaths: string[] = [];
const activeServers: CoreServerHandle[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupPaths.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) await srv.close();
  }
  while (cleanupPaths.length > 0) {
    const p = cleanupPaths.pop();
    if (p) fs.rmSync(p, { recursive: true, force: true });
  }
});

describe('@sapcode/core server & auth boundaries', () => {
  it('enforces Bearer token, Origin checks, single-use WS tickets, and deduplicated cursor replay', async () => {
    const dir = makeTempDir('sapcode-core-');
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    const dbPath = path.join(dir, 'core.sqlite');

    const srv = await startCoreServer({ dbPath, port: 0 });
    activeServers.push(srv);

    // 1. Negative auth & Origin checks
    const noAuth = await fetch(`${srv.baseUrl}/v1/health`);
    expect(noAuth.status).toBe(401);

    const badOrigin = await fetch(`${srv.baseUrl}/v1/health`, {
      headers: {
        authorization: `Bearer ${srv.token}`,
        origin: 'https://evil.example',
      },
    });
    expect(badOrigin.status).toBe(403);

    // 2. Create project & session
    const projRes = await fetch(`${srv.baseUrl}/v1/projects`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${srv.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'Core Repo', rootPath: repoDir }),
    });
    expect(projRes.status).toBe(201);
    const project = (await projRes.json()) as { id: string };

    const sesRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/sessions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${srv.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ title: 'Session Alpha' }),
    });
    expect(sesRes.status).toBe(201);
    const session = (await sesRes.json()) as { id: string };

    // Append event #1 before WS connects (tests replay)
    await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/events`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${srv.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        correlationId: 'cor_1',
        runId: 'run_1',
        type: 'message.delta',
        payload: { text: 'Missed chunk 1' },
      }),
    });

    // 3. Mint single-use WS ticket
    const ticketRes = await fetch(`${srv.baseUrl}/v1/auth/ws-ticket`, {
      method: 'POST',
      headers: { authorization: `Bearer ${srv.token}` },
    });
    expect(ticketRes.status).toBe(200);
    const { ticket } = (await ticketRes.json()) as { ticket: string };

    const received: number[] = [];
    const ws = new WebSocket(`${srv.wsBaseUrl}/v1/events/ws?ticket=${ticket}&sessionId=${session.id}&afterSeq=0`);
    await new Promise<void>((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
    });

    ws.on('message', (data) => {
      const parsed = JSON.parse(data.toString('utf8')) as { seq: number };
      received.push(parsed.seq);
    });

    // Reusing the same WS ticket must fail (4401 close)
    const reuseWs = new WebSocket(`${srv.wsBaseUrl}/v1/events/ws?ticket=${ticket}&sessionId=${session.id}`);
    const reuseCloseCode = await new Promise<number>((resolve) => {
      reuseWs.on('close', (code) => resolve(code));
    });
    expect(reuseCloseCode).toBe(4401);

    // Append event #2 while WS is connected
    await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/events`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${srv.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        correlationId: 'cor_1',
        runId: 'run_1',
        type: 'message.completed',
        payload: { text: 'Live chunk 2' },
        nextStatus: 'succeeded',
      }),
    });

    await new Promise((r) => setTimeout(r, 100));
    expect(received).toEqual([1, 2]);
    ws.close();
  });

  it('bounds CommandOutputHub memory per stream and evicts oldest streams', () => {
    const hub = new CommandOutputHub({ maxStreams: 2, maxBytesPerStream: 10 });
    hub.append('s1', '12345');
    hub.append('s1', '67890abc');
    expect(hub.getTail('s1')).toBe('67890abc');
    expect(Buffer.byteLength(hub.getTail('s1'), 'utf8')).toBeLessThanOrEqual(10);

    hub.append('s2', 'two');
    hub.append('s3', 'three');
    expect(hub.streamCount).toBe(2);
    expect(hub.getTail('s1')).toBe('');
  });

  if (process.platform !== 'win32') {
    it('creates Unix Domain Socket with strict 0600 permissions', async () => {
      const dir = makeTempDir('sapcode-uds-');
      const socketPath = path.join(dir, 'core.sock');
      const srv = await startCoreServer({
        dbPath: path.join(dir, 'core.sqlite'),
        socketPath,
      });
      activeServers.push(srv);
      const mode = fs.statSync(socketPath).mode & 0o777;
      expect(mode).toBe(0o600);
    });
  }
});
