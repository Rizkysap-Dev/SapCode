import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { EventEnvelopeV1 } from '@sapcode/contracts';
import { startCoreServer, type CoreServerHandle } from '../index.js';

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

describe('@sapcode/core Phase 06 Connected Workspace & Node Pairing', () => {
  it('enforces single-use pairing tokens, node auth, owner-only boundaries, cursor replay, and instant WS/HTTP revocation', async () => {
    const dir = makeTempDir('sapcode-nodes-');
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);

    const srv = await startCoreServer({ dbPath: path.join(dir, 'core.sqlite'), port: 0 });
    activeServers.push(srv);

    const ownerHeaders = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    // 1. Reject unauthenticated requests and bogus pairing tokens
    const unauth = await fetch(`${srv.baseUrl}/v1/projects`);
    expect(unauth.status).toBe(401);

    const badPair = await fetch(`${srv.baseUrl}/v1/nodes/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pairingToken: 'pair_bogus',
        name: 'Bad Node',
        platform: 'linux',
      }),
    });
    expect(badPair.status).toBe(401);

    // 2. Owner mints single-use pairing token -> remote node pairs -> token cannot be replayed
    const ptRes = await fetch(`${srv.baseUrl}/v1/nodes/pairing-token`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ ttlSeconds: 120, label: 'Workstation 2' }),
    });
    expect(ptRes.status).toBe(201);
    const { pairingToken } = (await ptRes.json()) as { pairingToken: string };

    const pairRes = await fetch(`${srv.baseUrl}/v1/nodes/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pairingToken,
        name: 'Remote Companion',
        platform: 'linux',
        role: 'client',
        capabilities: ['streaming', 'notifications'],
      }),
    });
    expect(pairRes.status).toBe(201);
    const { node, nodeToken } = (await pairRes.json()) as {
      node: { id: string; status: string };
      nodeToken: string;
    };
    expect(node.status).toBe('active');
    expect(nodeToken.startsWith('sapnode_')).toBe(true);

    // Replay of the same pairingToken must fail
    const replayPair = await fetch(`${srv.baseUrl}/v1/nodes/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pairingToken,
        name: 'Replay Attacker',
        platform: 'linux',
      }),
    });
    expect(replayPair.status).toBe(401);

    const nodeHeaders = {
      authorization: `Bearer ${nodeToken}`,
      'content-type': 'application/json',
    };

    // 3. Node can call heartbeat & read workspace resources, but is blocked 403 from owner-only endpoints
    const hbRes = await fetch(`${srv.baseUrl}/v1/nodes/heartbeat`, {
      method: 'POST',
      headers: nodeHeaders,
      body: JSON.stringify({ capabilities: ['streaming', 'approvals'] }),
    });
    expect(hbRes.status).toBe(200);

    const forbiddenAdmin = await fetch(`${srv.baseUrl}/v1/nodes/pairing-token`, {
      method: 'POST',
      headers: nodeHeaders,
      body: JSON.stringify({}),
    });
    expect(forbiddenAdmin.status).toBe(403);

    // 4. Create project, session & events, then verify node WS cursor replay (afterSeq) + instant revocation
    const proj = (await (
      await fetch(`${srv.baseUrl}/v1/projects`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ name: 'RemoteProj', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    const sess = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${proj.id}/sessions`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ title: 'Synced Session' }),
      })
    ).json()) as { id: string };

    for (const seqLabel of ['one', 'two']) {
      await fetch(`${srv.baseUrl}/v1/sessions/${sess.id}/events`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({
          correlationId: 'cor_1',
          runId: 'run_1',
          type: 'message.delta',
          payload: { delta: seqLabel },
        }),
      });
    }

    const ticket = (await (
      await fetch(`${srv.baseUrl}/v1/auth/ws-ticket`, {
        method: 'POST',
        headers: { authorization: nodeHeaders.authorization },
      })
    ).json()) as { ticket: string };

    const received: EventEnvelopeV1[] = [];
    const ws = new WebSocket(
      `${srv.wsBaseUrl}/v1/events/ws?ticket=${ticket.ticket}&sessionId=${sess.id}&afterSeq=1`,
    );
    ws.on('message', (raw) => {
      received.push(JSON.parse(raw.toString()) as EventEnvelopeV1);
    });

    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (err) => reject(err));
    });

    for (let i = 0; i < 40; i += 1) {
      if (received.length >= 1) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(received).toHaveLength(1);
    expect(received[0]?.seq).toBe(2);

    const closedPromise = new Promise<number>((resolve) => {
      ws.once('close', (code) => resolve(code));
    });

    // 5. Revoke node -> closes live WS immediately (4403) and blocks subsequent HTTP calls (401)
    const revRes = await fetch(`${srv.baseUrl}/v1/nodes/${node.id}/revoke`, {
      method: 'POST',
      headers: { authorization: ownerHeaders.authorization },
    });
    expect(revRes.status).toBe(200);
    const revokedNode = (await revRes.json()) as { status: string };
    expect(revokedNode.status).toBe('revoked');

    const closeCode = await closedPromise;
    expect(closeCode).toBe(4403);

    const postRevoke = await fetch(`${srv.baseUrl}/v1/health`, {
      headers: { authorization: nodeHeaders.authorization },
    });
    expect(postRevoke.status).toBe(401);
  });
});
