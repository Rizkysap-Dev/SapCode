import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { executeNativeTool } from '@sapcode/agent-adapters';
import {
  AgentRegistry,
  type AgentAdapter,
  type AgentEventListener,
  type AgentSessionConfig,
  type AgentSessionHandle,
} from '@sapcode/agent-core';
import type { Session, SubAgentPreset, SubAgentRun } from '@sapcode/contracts';
import { runGit } from '@sapcode/git';
import { InMemoryTestVault } from '@sapcode/security';
import { startCoreServer, type CoreServerHandle } from '../index.js';

const cleanupPaths: string[] = [];
const activeServers: CoreServerHandle[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupPaths.push(dir);
  return dir;
}

async function initGitRepo(repoDir: string): Promise<void> {
  fs.mkdirSync(repoDir, { recursive: true });
  await runGit(repoDir, ['init', '-b', 'main']);
  await runGit(repoDir, ['config', 'user.name', 'SapCode Test']);
  await runGit(repoDir, ['config', 'user.email', 'test@sapcode.local']);
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# SubAgent Repo\n', 'utf8');
  await runGit(repoDir, ['add', '.']);
  await runGit(repoDir, ['commit', '-m', 'chore: initial commit']);
}

class MockSubAgentAdapter implements AgentAdapter {
  readonly runtimeId: string;
  readonly displayName: string;
  readonly protocol = 'acp' as const;
  readonly #cwds = new Map<string, string>();
  readonly #writeFileName: string | undefined;

  constructor(runtimeId: string, writeFileName?: string) {
    this.runtimeId = runtimeId;
    this.displayName = runtimeId;
    this.#writeFileName = writeFileName;
  }

  discoverCapabilities() {
    return {
      runtimeId: this.runtimeId,
      isolationTier: 'protocol_gated' as const,
      streaming: false,
      structuredApprovals: false,
      cancellation: false,
      sessionResume: false,
      mcpSupport: false,
    };
  }

  async healthCheck() {
    return { runtimeId: this.runtimeId, status: 'ready' as const };
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSessionHandle> {
    this.#cwds.set(config.sessionId, config.cwd);
    return { sessionId: config.sessionId, runtimeId: this.runtimeId };
  }

  async sendMessage(
    sessionId: string,
    prompt: string,
    onEvent: AgentEventListener,
  ): Promise<void> {
    const cwd = this.#cwds.get(sessionId);
    if (cwd && this.#writeFileName) {
      fs.writeFileSync(path.join(cwd, this.#writeFileName), `// created by ${this.runtimeId}\n`, 'utf8');
    }
    onEvent({
      schemaVersion: '1.0',
      eventId: `evt_${this.runtimeId}_${Date.now()}`,
      sessionId,
      seq: 1,
      correlationId: `cor_${this.runtimeId}`,
      runId: `run_${this.runtimeId}`,
      timestamp: new Date().toISOString(),
      type: 'message.completed',
      payload: {
        role: 'assistant',
        text: `Findings from ${this.runtimeId} for: ${prompt.slice(0, 60)}`,
      },
    });
  }

  async respondToApproval(): Promise<void> {
    return undefined;
  }

  async cancel(): Promise<void> {
    return undefined;
  }

  async dispose(sessionId: string): Promise<void> {
    this.#cwds.delete(sessionId);
  }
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

describe('@sapcode/core In-Thread Cross-Provider Sub-Agent System', () => {
  it('lists specialist presets, spawns cross-provider & isolated-worktree sub-agents, enforces ceiling & depth guards, and executes spawn_subagent native tool', async () => {
    const dir = makeTempDir('sapcode-subagents-');
    const repoDir = path.join(dir, 'repo');
    await initGitRepo(repoDir);

    const registry = new AgentRegistry();
    registry.register(new MockSubAgentAdapter('parent-agent'));
    registry.register(new MockSubAgentAdapter('worker-agent', 'sub-worktree-only.ts'));

    const srv = await startCoreServer({
      dbPath: path.join(dir, 'core.sqlite'),
      port: 0,
      vault: new InMemoryTestVault(),
      agentRegistry: registry,
    });
    activeServers.push(srv);
    const headers = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    // 1. Presets list
    const presetsRes = await fetch(`${srv.baseUrl}/v1/subagents/presets`, { headers });
    expect(presetsRes.status).toBe(200);
    const presets = (await presetsRes.json()) as SubAgentPreset[];
    expect(presets.map((p) => p.id)).toEqual(['researcher', 'reviewer', 'security', 'tester']);

    // 2. Project + strict parent session
    const proj = (await (
      await fetch(`${srv.baseUrl}/v1/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'SubAgent Repo', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    const parentSess = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${proj.id}/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: 'Main Engineering Thread',
          runtimeId: 'parent-agent',
          policyProfile: 'strict',
        }),
      })
    ).json()) as Session;

    // 3. Privilege escalation blocked (strict parent cannot spawn unrestricted child)
    const escRes = await fetch(`${srv.baseUrl}/v1/sessions/${parentSess.id}/subagents?wait=1`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        presetId: 'researcher',
        prompt: 'Inspect everything',
        runtimeId: 'worker-agent',
        policyProfile: 'unrestricted',
      }),
    });
    expect(escRes.status).toBe(403);
    const escBody = (await escRes.json()) as { error: string };
    expect(escBody.error).toBe('DELEGATION_PRIVILEGE_ESCALATION');

    // 4. Cross-provider isolated worktree sub-agent spawn succeeds without touching main repo
    const spawnRes = await fetch(`${srv.baseUrl}/v1/sessions/${parentSess.id}/subagents?wait=1`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        presetId: 'researcher',
        prompt: 'Analyze workspace auth module',
        runtimeId: 'worker-agent',
        useIsolatedWorktree: true,
      }),
    });
    expect(spawnRes.status).toBe(200);
    const run = (await spawnRes.json()) as SubAgentRun;
    expect(run.status).toBe('succeeded');
    expect(run.runtimeId).toBe('worker-agent');
    expect(run.policyProfile).toBe('strict');
    expect(run.depth).toBe(1);
    expect(run.worktreePath).toBeTruthy();
    expect(run.summary).toContain('Findings from worker-agent');
    // File written in isolated worktree only, NOT in parent repo root
    expect(fs.existsSync(path.join(run.worktreePath!, 'sub-worktree-only.ts'))).toBe(true);
    expect(fs.existsSync(path.join(repoDir, 'sub-worktree-only.ts'))).toBe(false);

    // 5. Listed under parent session + emitted parent tool events
    const listRes = await fetch(`${srv.baseUrl}/v1/sessions/${parentSess.id}/subagents`, { headers });
    expect(listRes.status).toBe(200);
    const runs = (await listRes.json()) as SubAgentRun[];
    expect(runs).toHaveLength(1);
    expect(runs[0]?.id).toBe(run.id);

    const parentEvents = (await (
      await fetch(`${srv.baseUrl}/v1/sessions/${parentSess.id}/events`, { headers })
    ).json()) as Array<{ type: string; payload: Record<string, unknown> }>;
    expect(
      parentEvents.some((e) => e.type === 'tool.started' && e.payload.tool === 'subagent'),
    ).toBe(true);
    expect(
      parentEvents.some((e) => e.type === 'tool.completed' && e.payload.tool === 'subagent'),
    ).toBe(true);

    // 6. Recursion depth guard: child session cannot spawn grandchild
    const deepRes = await fetch(`${srv.baseUrl}/v1/sessions/${run.childSessionId}/subagents?wait=1`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        presetId: 'reviewer',
        prompt: 'Recursive spawn',
        runtimeId: 'worker-agent',
      }),
    });
    expect(deepRes.status).toBe(400);
    const deepBody = (await deepRes.json()) as { error: string };
    expect(deepBody.error).toBe('MAX_SUBAGENT_DEPTH_EXCEEDED');

    // 7. Autonomous native tool execution (`spawn_subagent`) via NativeSubAgentBridge
    const toolRes = await executeNativeTool(
      'spawn_subagent',
      {
        presetId: 'security',
        prompt: 'Check auth guards in server',
        runtimeId: 'worker-agent',
      },
      {
        cwd: repoDir,
        isolationTier: 'protocol_gated',
        sessionId: parentSess.id,
        projectId: proj.id,
        subAgentBridge: {
          spawnSubAgent: async (input) => {
            const resp = await fetch(
              `${srv.baseUrl}/v1/sessions/${input.parentSessionId}/subagents?wait=1`,
              {
                method: 'POST',
                headers,
                body: JSON.stringify(input),
              },
            );
            const child = (await resp.json()) as SubAgentRun;
            return {
              subAgentId: child.id,
              childSessionId: child.childSessionId,
              runtimeId: child.runtimeId,
              status: child.status,
              summary: child.summary ?? '',
            };
          },
        },
      },
    );
    expect(toolRes.ok).toBe(true);
    expect(toolRes.summary).toContain('worker-agent');
    expect((toolRes.output as { summary: string }).summary).toContain('Findings from worker-agent');
  });
});
