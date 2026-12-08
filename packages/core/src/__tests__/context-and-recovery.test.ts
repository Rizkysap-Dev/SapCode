import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AgentRegistry,
  type AgentAdapter,
  type AgentEventListener,
  type AgentSessionConfig,
  type AgentSessionHandle,
  type ApprovalResponseInput,
} from '@sapcode/agent-core';
import { SCHEMA_VERSION_V1, type AgentHealth, type CapabilityMatrix } from '@sapcode/contracts';
import { startCoreServer, type CoreServerHandle } from '../index.js';

const cleanupPaths: string[] = [];
const activeServers: CoreServerHandle[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupPaths.push(dir);
  return dir;
}

class CapturingTestAdapter implements AgentAdapter {
  readonly runtimeId = 'capturing-test';
  readonly displayName = 'Capturing Test Adapter';
  readonly protocol = 'replay-fixture' as const;
  readonly receivedPrompts: string[] = [];

  discoverCapabilities(): CapabilityMatrix {
    return {
      runtimeId: this.runtimeId,
      streaming: true,
      structuredApprovals: false,
      cancellation: true,
      sessionResume: false,
      mcpSupport: false,
      isolationTier: 'protocol_gated',
    };
  }

  async healthCheck(): Promise<AgentHealth> {
    return { runtimeId: this.runtimeId, status: 'ready', version: 'test-1.0' };
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSessionHandle> {
    return { sessionId: config.sessionId, runtimeId: this.runtimeId };
  }

  async sendMessage(
    sessionId: string,
    prompt: string,
    onEvent: AgentEventListener,
  ): Promise<void> {
    this.receivedPrompts.push(prompt);
    onEvent({
      schemaVersion: SCHEMA_VERSION_V1,
      eventId: 'evt_cap_1',
      seq: 1,
      correlationId: 'cor_cap',
      sessionId,
      runId: 'run_cap',
      timestamp: new Date().toISOString(),
      type: 'message.completed',
      payload: { role: 'assistant', text: 'ack' },
    });
  }

  async respondToApproval(_sessionId: string, _response: ApprovalResponseInput): Promise<void> {}
  async cancel(_sessionId: string): Promise<void> {}
  async dispose(_sessionId: string): Promise<void> {}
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

describe('@sapcode/core CTX-01 & Crash Recovery', () => {
  it('manages CTX-01 entries over HTTP and injects bounded context into live turns', async () => {
    const dir = makeTempDir('sapcode-ctx-');
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);

    const capturing = new CapturingTestAdapter();
    const registry = new AgentRegistry();
    registry.register(capturing);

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
        body: JSON.stringify({ name: 'CtxApp', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    const c1 = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/context`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        kind: 'decision',
        title: 'Database Engine',
        content: 'Use node:sqlite worker with WAL mode and key sk-1234567890abcdef123456',
        pinned: true,
      }),
    });
    expect(c1.status).toBe(201);
    const created = (await c1.json()) as { id: string; content: string; pinned: boolean };
    expect(created.content).toContain('[REDACTED]');
    expect(created.content).not.toContain('sk-1234567890abcdef');

    const session = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${project.id}/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Ctx Session', runtimeId: 'capturing-test' }),
      })
    ).json()) as { id: string };

    const turnWithCtx = await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Inspect architecture' }),
    });
    expect(turnWithCtx.status).toBe(202);

    // Wait briefly for turn completion
    for (let i = 0; i < 40; i += 1) {
      if (capturing.receivedPrompts.length >= 1) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(capturing.receivedPrompts[0]).toContain('<sapcode_project_context>');
    expect(capturing.receivedPrompts[0]).toContain('[PINNED] Database Engine');
    expect(capturing.receivedPrompts[0]).toContain('Inspect architecture');

    // Wait for session status to settle before starting next turn
    for (let i = 0; i < 40; i += 1) {
      const sessions = (await (
        await fetch(`${srv.baseUrl}/v1/projects/${project.id}/sessions`, { headers })
      ).json()) as Array<{ id: string; status: string }>;
      if (sessions.find((s) => s.id === session.id)?.status === 'succeeded') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const turnWithoutCtx = await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Plain prompt', includeProjectContext: false }),
    });
    expect(turnWithoutCtx.status).toBe(202);

    for (let i = 0; i < 40; i += 1) {
      if (capturing.receivedPrompts.length >= 2) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(capturing.receivedPrompts[1]).toBe('Plain prompt');

    // Clean up entry
    const delRes = await fetch(`${srv.baseUrl}/v1/context/${created.id}`, {
      method: 'DELETE',
      headers: { authorization: headers.authorization },
    });
    expect(delRes.status).toBe(200);
  });

  it('recovers running/awaiting_approval sessions to interrupted_unknown on Core restart and allows explicit pause recovery', async () => {
    const dir = makeTempDir('sapcode-crash-');
    const repoDir = path.join(dir, 'repo');
    const dbPath = path.join(dir, 'core.sqlite');
    fs.mkdirSync(repoDir);

    const srv1 = await startCoreServer({ dbPath, port: 0 });
    const headers1 = {
      authorization: `Bearer ${srv1.token}`,
      'content-type': 'application/json',
    };

    const project = (await (
      await fetch(`${srv1.baseUrl}/v1/projects`, {
        method: 'POST',
        headers: headers1,
        body: JSON.stringify({ name: 'CrashRepo', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    const s1 = (await (
      await fetch(`${srv1.baseUrl}/v1/projects/${project.id}/sessions`, {
        method: 'POST',
        headers: headers1,
        body: JSON.stringify({ title: 'Was Running', runtimeId: 'capturing-test' }),
      })
    ).json()) as { id: string };

    await fetch(`${srv1.baseUrl}/v1/sessions/${s1.id}/events`, {
      method: 'POST',
      headers: headers1,
      body: JSON.stringify({
        correlationId: 'c1',
        runId: 'r1',
        type: 'session.status',
        payload: { status: 'running' },
        nextStatus: 'running',
      }),
    });

    await srv1.close();

    // Restart fresh Core daemon against same DB
    const registry2 = new AgentRegistry();
    registry2.register(new CapturingTestAdapter());
    const srv2 = await startCoreServer({ dbPath, port: 0, agentRegistry: registry2 });
    activeServers.push(srv2);

    expect(srv2.recoveredSessions).toHaveLength(1);
    expect(srv2.recoveredSessions[0]?.sessionId).toBe(s1.id);
    expect(srv2.recoveredSessions[0]?.newStatus).toBe('interrupted_unknown');

    const headers2 = {
      authorization: `Bearer ${srv2.token}`,
      'content-type': 'application/json',
    };

    const recoverRes = await fetch(`${srv2.baseUrl}/v1/sessions/${s1.id}/recover`, {
      method: 'POST',
      headers: { authorization: headers2.authorization },
    });
    expect(recoverRes.status).toBe(200);
    const recoveredJson = (await recoverRes.json()) as { status: string };
    expect(recoveredJson.status).toBe('paused');

    const secondRecover = await fetch(`${srv2.baseUrl}/v1/sessions/${s1.id}/recover`, {
      method: 'POST',
      headers: { authorization: headers2.authorization },
    });
    expect(secondRecover.status).toBe(409);

    const turnRes = await fetch(`${srv2.baseUrl}/v1/sessions/${s1.id}/turns`, {
      method: 'POST',
      headers: headers2,
      body: JSON.stringify({ prompt: 'Resume work' }),
    });
    expect(turnRes.status).toBe(202);
  });
});
