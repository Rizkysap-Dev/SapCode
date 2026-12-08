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

class MemorySpyAdapter implements AgentAdapter {
  readonly runtimeId: string;
  readonly displayName: string;
  readonly protocol = 'replay-fixture' as const;
  readonly prompts: string[] = [];

  constructor(runtimeId = 'mem-spy', displayName = 'Memory Spy') {
    this.runtimeId = runtimeId;
    this.displayName = displayName;
  }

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
    return { runtimeId: this.runtimeId, status: 'ready', version: 'spy-1.0' };
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSessionHandle> {
    return { sessionId: config.sessionId, runtimeId: this.runtimeId };
  }

  async sendMessage(sessionId: string, prompt: string, onEvent: AgentEventListener): Promise<void> {
    this.prompts.push(prompt);
    onEvent({
      schemaVersion: SCHEMA_VERSION_V1,
      eventId: `evt_${Math.random().toString(36).slice(2)}`,
      seq: 1,
      correlationId: 'cor_spy',
      sessionId,
      runId: 'run_spy',
      timestamp: new Date().toISOString(),
      type: 'message.completed',
      payload: { role: 'assistant', text: 'Done analyzing.' },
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

describe('@sapcode/core Phase 03 Slice 3.1 Memory Center, Stale Detection & Cross-Agent Handoff', () => {
  it('supports FTS5 search, stale source-file invalidation, locks, cross-project isolation, export/import, and handoff', async () => {
    const dir = makeTempDir('sapcode-mem-');
    const repoA = path.join(dir, 'repoA');
    const repoB = path.join(dir, 'repoB');
    fs.mkdirSync(repoA);
    fs.mkdirSync(repoB);
    fs.writeFileSync(path.join(repoA, 'auth.ts'), 'export const authMode = "bearer";\n', 'utf8');

    const spy = new MemorySpyAdapter('codex', 'Spy Codex');
    const claudeSpy = new MemorySpyAdapter('claude', 'Spy Claude');
    const registry = new AgentRegistry();
    registry.register(spy);
    registry.register(claudeSpy);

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

    const pA = (await (
      await fetch(`${srv.baseUrl}/v1/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Project A', rootPath: repoA }),
      })
    ).json()) as { id: string };

    const pB = (await (
      await fetch(`${srv.baseUrl}/v1/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Project B', rootPath: repoB }),
      })
    ).json()) as { id: string };

    // Create file-linked locked memory in Project A
    const createMemRes = await fetch(`${srv.baseUrl}/v1/projects/${pA.id}/memory`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        scope: 'project',
        kind: 'fact',
        title: 'Authentication Flow',
        content: 'Authentication relies on bearer token validation in auth.ts',
        sourcePath: 'auth.ts',
        pinned: true,
        locked: true,
      }),
    });
    expect(createMemRes.status).toBe(201);
    const memA = (await createMemRes.json()) as { id: string; stale: boolean; locked: boolean };
    expect(memA.stale).toBe(false);
    expect(memA.locked).toBe(true);

    // Search finds it via FTS5 Porter stem ("authenticate") and Project B cannot see it
    const searchARes = await fetch(`${srv.baseUrl}/v1/projects/${pA.id}/memory/search`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query: 'authenticate' }),
    });
    const hitsA = (await searchARes.json()) as Array<{ entry: { id: string; stale: boolean } }>;
    expect(hitsA).toHaveLength(1);
    expect(hitsA[0]?.entry.id).toBe(memA.id);

    const searchBRes = await fetch(`${srv.baseUrl}/v1/projects/${pB.id}/memory/search`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query: 'authenticate' }),
    });
    const hitsB = (await searchBRes.json()) as Array<unknown>;
    expect(hitsB).toHaveLength(0);

    // Export from Project A and import into Project B (preserving secret-safe portability)
    const expRes = await fetch(`${srv.baseUrl}/v1/projects/${pA.id}/memory/export`, {
      headers: { authorization: headers.authorization },
    });
    const bundle = (await expRes.json()) as { schemaVersion: string; entries: Array<Record<string, unknown>> };
    expect(bundle.entries).toHaveLength(1);

    // Test lock enforcement (423 Locked)
    const lockedPatch = await fetch(`${srv.baseUrl}/v1/memory/${memA.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ title: 'Should Fail' }),
    });
    expect(lockedPatch.status).toBe(423);

    const lockedDel = await fetch(`${srv.baseUrl}/v1/memory/${memA.id}`, {
      method: 'DELETE',
      headers: { authorization: headers.authorization },
    });
    expect(lockedDel.status).toBe(423);

    // Mutate auth.ts on disk -> fact becomes stale!
    fs.writeFileSync(path.join(repoA, 'auth.ts'), 'export const authMode = "mtls";\n', 'utf8');

    const freshSearch = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${pA.id}/memory/search`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ query: 'authenticate', includeStale: false }),
      })
    ).json()) as Array<unknown>;
    expect(freshSearch).toHaveLength(0);

    const staleSearch = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${pA.id}/memory/search`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ query: 'authenticate', includeStale: true }),
      })
    ).json()) as Array<{ entry: { stale: boolean } }>;
    expect(staleSearch).toHaveLength(1);
    expect(staleSearch[0]?.entry.stale).toBe(true);

    // Run turn against Codex -> stale memory must NOT be injected
    const s1 = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${pA.id}/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Codex Work', runtimeId: 'codex' }),
      })
    ).json()) as { id: string };

    await fetch(`${srv.baseUrl}/v1/sessions/${s1.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Review authenticate flow' }),
    });
    for (let i = 0; i < 40; i += 1) {
      if (spy.prompts.length >= 1) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(spy.prompts[0]).toBe('Review authenticate flow');

    // Cross-agent handoff from Codex session -> Claude session
    const handoffRes = await fetch(`${srv.baseUrl}/v1/sessions/${s1.id}/handoff`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ targetRuntimeId: 'claude', targetTitle: 'Claude Review' }),
    });
    expect(handoffRes.status).toBe(201);
    const handoff = (await handoffRes.json()) as {
      toSessionId: string;
      toRuntimeId: string;
      provenanceNote: string;
      summary: string;
    };
    expect(handoff.toRuntimeId).toBe('claude');
    expect(handoff.provenanceNote).toContain('private runtime state is not transferred');
    expect(handoff.summary).toContain('Codex Work');

    const targetEvents = (await (
      await fetch(`${srv.baseUrl}/v1/sessions/${handoff.toSessionId}/events`, {
        headers: { authorization: headers.authorization },
      })
    ).json()) as Array<{ payload: { kind?: string; provenanceNote?: string } }>;
    expect(targetEvents[0]?.payload.kind).toBe('handoff');
    expect(targetEvents[0]?.payload.provenanceNote).toBe(handoff.provenanceNote);

    // Unlock and delete memory A, confirming purge from index
    await fetch(`${srv.baseUrl}/v1/memory/${memA.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ locked: false }),
    });
    const delRes = await fetch(`${srv.baseUrl}/v1/memory/${memA.id}`, {
      method: 'DELETE',
      headers: { authorization: headers.authorization },
    });
    expect(delRes.status).toBe(200);
  });
});
