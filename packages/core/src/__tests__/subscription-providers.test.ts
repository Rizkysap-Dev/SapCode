import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentDescriptor, CustomAcpProviderConfig } from '@sapcode/contracts';
import { InMemoryTestVault } from '@sapcode/security';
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

describe('@sapcode/core Subscription Providers & Custom ACP Registry', () => {
  it('registers all 8 built-in subscription CLIs and supports /v1/providers/acp CRUD + owner-only guards', async () => {
    const dir = makeTempDir('sapcode-sub-prov-');
    const dbPath = path.join(dir, 'core.sqlite');
    const vault = new InMemoryTestVault();

    const srv = await startCoreServer({ dbPath, port: 0, vault });
    activeServers.push(srv);
    const headers = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    const agentsRes = await fetch(`${srv.baseUrl}/v1/agents`, { headers });
    expect(agentsRes.status).toBe(200);
    const agents = (await agentsRes.json()) as AgentDescriptor[];
    const ids = agents.map((a) => a.runtimeId);
    for (const expectedId of [
      'antigravity',
      'codex',
      'claude',
      'cursor',
      'gemini',
      'opencode',
      'kiro',
      'copilot',
    ]) {
      expect(ids).toContain(expectedId);
    }

    const claudeModelsRes = await fetch(`${srv.baseUrl}/v1/agents/claude/models`, { headers });
    expect(claudeModelsRes.status).toBe(200);
    const claudeModels = (await claudeModelsRes.json()) as {
      runtimeId: string;
      models: Array<{ id: string }>;
    };
    expect(claudeModels.runtimeId).toBe('claude');
    expect(claudeModels.models.length).toBeGreaterThanOrEqual(3);

    const agyLoginRes = await fetch(`${srv.baseUrl}/v1/agents/antigravity/login`, {
      method: 'POST',
      headers: { authorization: `Bearer ${srv.token}` },
    });
    expect(agyLoginRes.status).toBe(200);
    const agyFlow = (await agyLoginRes.json()) as {
      runtimeId: string;
      mode: string;
      command: string[];
    };
    expect(agyFlow.mode).toBe('terminal');
    expect(agyFlow.command).toEqual(['agy', 'acp', '--login']);

    // Custom ACP CRUD
    const createRes = await fetch(`${srv.baseUrl}/v1/providers/acp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: 'fake-custom-acp',
        displayName: 'Fake Custom ACP',
        command: process.execPath,
        args: ['--version'],
        loginCommand: ['fake-custom', 'login'],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as CustomAcpProviderConfig;
    expect(created.id).toBe('fake-custom-acp');
    expect(created.enabled).toBe(true);

    // Pair a node & verify owner-only blocks /v1/providers/acp and /login
    const pairTokRes = await fetch(`${srv.baseUrl}/v1/nodes/pairing-token`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ttlSeconds: 120 }),
    });
    const pairTok = (await pairTokRes.json()) as { pairingToken: string };
    const pairedRes = await fetch(`${srv.baseUrl}/v1/nodes/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pairingToken: pairTok.pairingToken,
        name: 'node-test',
        platform: 'darwin',
        role: 'client',
      }),
    });
    const pairedJson = (await pairedRes.json()) as { nodeToken: string };
    const nodeHeaders = { authorization: `Bearer ${pairedJson.nodeToken}` };

    const nodeListAcp = await fetch(`${srv.baseUrl}/v1/providers/acp`, { headers: nodeHeaders });
    expect(nodeListAcp.status).toBe(403);
    const nodeLogin = await fetch(`${srv.baseUrl}/v1/agents/claude/login`, {
      method: 'POST',
      headers: nodeHeaders,
    });
    expect(nodeLogin.status).toBe(403);

    // Restart persistence check
    await srv.close();
    activeServers.pop();
    const restarted = await startCoreServer({ dbPath, port: 0, vault });
    activeServers.push(restarted);
    const restartedHeaders = { authorization: `Bearer ${restarted.token}` };

    const afterRestartAgents = (await (
      await fetch(`${restarted.baseUrl}/v1/agents`, { headers: restartedHeaders })
    ).json()) as AgentDescriptor[];
    expect(afterRestartAgents.some((a) => a.runtimeId === 'fake-custom-acp')).toBe(true);

    const delRes = await fetch(`${restarted.baseUrl}/v1/providers/acp/fake-custom-acp`, {
      method: 'DELETE',
      headers: restartedHeaders,
    });
    expect(delRes.status).toBe(200);
    const afterDelAgents = (await (
      await fetch(`${restarted.baseUrl}/v1/agents`, { headers: restartedHeaders })
    ).json()) as AgentDescriptor[];
    expect(afterDelAgents.some((a) => a.runtimeId === 'fake-custom-acp')).toBe(false);
  });
});
