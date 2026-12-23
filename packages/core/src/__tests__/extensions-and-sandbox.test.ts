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
import { InMemoryTestVault } from '@sapcode/security';
import { startCoreServer, type CoreServerHandle } from '../index.js';

const cleanupPaths: string[] = [];
const activeServers: CoreServerHandle[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupPaths.push(dir);
  return dir;
}

class SkillSpyAdapter implements AgentAdapter {
  readonly runtimeId = 'codex';
  readonly displayName = 'Skill Spy';
  readonly protocol = 'replay-fixture' as const;
  readonly prompts: string[] = [];

  discoverCapabilities(): CapabilityMatrix {
    return {
      runtimeId: this.runtimeId,
      streaming: true,
      structuredApprovals: false,
      cancellation: true,
      sessionResume: false,
      mcpSupport: true,
      isolationTier: 'protocol_gated',
    };
  }

  async healthCheck(): Promise<AgentHealth> {
    return { runtimeId: this.runtimeId, status: 'ready', version: '1.0' };
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSessionHandle> {
    return { sessionId: config.sessionId, runtimeId: this.runtimeId };
  }

  async sendMessage(sessionId: string, prompt: string, onEvent: AgentEventListener): Promise<void> {
    this.prompts.push(prompt);
    onEvent({
      schemaVersion: SCHEMA_VERSION_V1,
      eventId: 'evt_skl_1',
      seq: 1,
      correlationId: 'cor_skl',
      sessionId,
      runId: 'run_skl',
      timestamp: new Date().toISOString(),
      type: 'message.completed',
      payload: { role: 'assistant', text: 'Reviewed.' },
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
    if (p) {
      try {
        fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      } catch {
        // Ignore transient Windows handle release delay on temp directories
      }
    }
  }
});

describe('@sapcode/core Phase 05 Extensions (MCP, Skills) & Sandbox Status', () => {
  it('enforces vault-only MCP refs, probes real stdio MCP tools, blocks disallowed/disabled calls, and activates SKILL.md', async () => {
    const dir = makeTempDir('sapcode-ext-');
    const repoDir = path.join(dir, 'repo');
    const skillDir = path.join(repoDir, '.sapcode', 'skills', 'audit-helper');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      [
        '---',
        'name: audit-helper',
        'description: Strict code review checklist',
        'version: "1.0.0"',
        'compatibleRuntimes: [codex]',
        '---',
        'Always verify boundary imports and secret redaction.',
      ].join('\n'),
      'utf8',
    );

    const fakeMcpScript = path.join(dir, 'fake-mcp.mjs');
    fs.writeFileSync(
      fakeMcpScript,
      `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', serverInfo: { name: 'fake-mcp-srv' }, capabilities: {} } }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo' }, { name: 'dangerous_delete' }] } }) + '\\n');
  } else if (msg.method === 'tools/call') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echoed:' + JSON.stringify(msg.params?.arguments ?? {}) }] } }) + '\\n');
  }
});
      `,
      'utf8',
    );

    const spy = new SkillSpyAdapter();
    const registry = new AgentRegistry();
    registry.register(spy);

    const srv = await startCoreServer({
      dbPath: path.join(dir, 'core.sqlite'),
      port: 0,
      agentRegistry: registry,
      vault: new InMemoryTestVault(),
    });
    activeServers.push(srv);

    const headers = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    // 1. OS Sandbox capabilities endpoint
    const sbRes = await fetch(`${srv.baseUrl}/v1/security/sandbox`, { headers });
    expect(sbRes.status).toBe(200);
    const sb = (await sbRes.json()) as { platform: string; engine: string; supported: boolean };
    expect(sb.platform).toBe(process.platform);

    const project = (await (
      await fetch(`${srv.baseUrl}/v1/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'ExtRepo', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    // 2. Reject raw secret in envRefs with 400
    const rawSecretMcp = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Bad MCP',
        transport: 'stdio',
        command: process.execPath,
        args: [fakeMcpScript],
        envRefs: { API_KEY: 'sk-raw-secret-1234567890' },
      }),
    });
    expect(rawSecretMcp.status).toBe(400);

    // 3. Register valid stdio MCP server scoped strictly to ['echo']
    const goodMcpRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Fake MCP',
        transport: 'stdio',
        command: process.execPath,
        args: [fakeMcpScript],
        envRefs: { API_KEY: 'vault:mcp_key' },
        allowedTools: ['echo'],
      }),
    });
    expect(goodMcpRes.status).toBe(201);
    const mcp = (await goodMcpRes.json()) as { id: string };

    // 4. Probe real stdio JSON-RPC server
    const probeRes = await fetch(`${srv.baseUrl}/v1/mcp/${mcp.id}/probe`, {
      method: 'POST',
      headers: { authorization: headers.authorization },
    });
    expect(probeRes.status).toBe(200);
    const probe = (await probeRes.json()) as {
      status: string;
      serverName: string;
      discoveredTools: string[];
      scopedTools: string[];
    };
    expect(probe.status).toBe('healthy');
    expect(probe.serverName).toBe('fake-mcp-srv');
    expect(probe.discoveredTools).toEqual(['echo', 'dangerous_delete']);
    expect(probe.scopedTools).toEqual(['echo']);

    // 5. Call allowed tool -> 200; disallowed tool -> 403
    const echoCall = await fetch(`${srv.baseUrl}/v1/mcp/${mcp.id}/tools/call`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ toolName: 'echo', arguments: { hello: 'sapcode' } }),
    });
    expect(echoCall.status).toBe(200);
    const echoBody = (await echoCall.json()) as { result: { content: Array<{ text: string }> } };
    expect(echoBody.result.content[0]?.text).toContain('sapcode');

    const deniedCall = await fetch(`${srv.baseUrl}/v1/mcp/${mcp.id}/tools/call`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ toolName: 'dangerous_delete', arguments: {} }),
    });
    expect(deniedCall.status).toBe(403);

    // 6. Disable MCP -> call blocked with 409 MCP_SERVER_DISABLED
    await fetch(`${srv.baseUrl}/v1/mcp/${mcp.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ enabled: false }),
    });
    const disabledCall = await fetch(`${srv.baseUrl}/v1/mcp/${mcp.id}/tools/call`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ toolName: 'echo', arguments: {} }),
    });
    expect(disabledCall.status).toBe(409);

    // 7. Discover SKILL.md, switch to auto, verify live prompt injection without changing policyProfile
    const discRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/skills/discover`, {
      method: 'POST',
      headers: { authorization: headers.authorization },
    });
    expect(discRes.status).toBe(200);
    const skills = (await discRes.json()) as Array<{ id: string; name: string; contentSha256: string }>;
    expect(skills).toHaveLength(1);
    expect(skills[0]?.name).toBe('audit-helper');

    await fetch(`${srv.baseUrl}/v1/skills/${skills[0]!.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ selectionMode: 'auto', enabled: true }),
    });

    const session = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${project.id}/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Skill Turn', runtimeId: 'codex', policyProfile: 'strict' }),
      })
    ).json()) as { id: string; policyProfile: string };

    await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Run skill check' }),
    });
    const finished = await srv.sessionRunner.waitForSessionTurn(session.id);
    expect(finished?.policyProfile).toBe('strict');
    expect(spy.prompts[0]).toContain('<sapcode_skill name="audit-helper"');
    expect(spy.prompts[0]).toContain('Always verify boundary imports');
  }, 15_000);
});
