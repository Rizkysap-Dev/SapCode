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
import { SCHEMA_VERSION_V1, type AgentHealth, type CapabilityMatrix, type OrchestrationRun } from '@sapcode/contracts';
import { runGit } from '@sapcode/git';
import { startCoreServer, type CoreServerHandle } from '../index.js';

const cleanupPaths: string[] = [];
const activeServers: CoreServerHandle[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupPaths.push(dir);
  return dir;
}

class ParallelTestAdapter implements AgentAdapter {
  readonly runtimeId: string;
  readonly displayName: string;
  readonly protocol = 'replay-fixture' as const;
  readonly seenCwds: string[] = [];
  readonly seenPrompts: string[] = [];
  inFlight = 0;
  maxObservedConcurrency = 0;
  #barrierReleased = false;
  #barrierWaiters: Array<() => void> = [];

  constructor(runtimeId = 'parallel-bot') {
    this.runtimeId = runtimeId;
    this.displayName = 'Parallel Test Bot';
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
    return { runtimeId: this.runtimeId, status: 'ready', version: 'orch-1.0' };
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSessionHandle> {
    this.seenCwds.push(config.cwd);
    return { sessionId: config.sessionId, runtimeId: this.runtimeId };
  }

  async sendMessage(sessionId: string, prompt: string, onEvent: AgentEventListener): Promise<void> {
    this.seenPrompts.push(prompt);
    this.inFlight += 1;
    this.maxObservedConcurrency = Math.max(this.maxObservedConcurrency, this.inFlight);

    if (!this.#barrierReleased) {
      if (this.inFlight >= 2) {
        this.#barrierReleased = true;
        for (const wake of this.#barrierWaiters) wake();
        this.#barrierWaiters = [];
      } else {
        await new Promise<void>((resolve) => {
          const safety = setTimeout(resolve, 1500);
          this.#barrierWaiters.push(() => {
            clearTimeout(safety);
            resolve();
          });
        });
      }
    } else {
      await new Promise((r) => setTimeout(r, 15));
    }

    this.inFlight -= 1;

    const line = `Result(${sessionId.slice(0, 8)}): ${prompt.split('\n').pop() ?? ''}`;
    onEvent({
      schemaVersion: SCHEMA_VERSION_V1,
      eventId: `evt_${Math.random().toString(36).slice(2)}`,
      seq: 1,
      correlationId: 'cor_orch',
      sessionId,
      runId: 'run_orch',
      timestamp: new Date().toISOString(),
      type: 'message.completed',
      payload: { role: 'assistant', text: line },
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

describe('@sapcode/core Phase 04 Custom Agents & Multi-Agent Orchestrator', () => {
  it('manages custom agents, blocks privilege escalation, DAG cycles & path conflicts, and executes isolated DAG tasks', async () => {
    const dir = makeTempDir('sapcode-orch-');
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await runGit(repoDir, ['init', '-b', 'main']);
    await runGit(repoDir, ['config', 'user.name', 'SapCode']);
    await runGit(repoDir, ['config', 'user.email', 'sapcode@local']);
    fs.writeFileSync(path.join(repoDir, 'index.ts'), 'export const v = 1;\n');
    await runGit(repoDir, ['add', '.']);
    await runGit(repoDir, ['commit', '-m', 'init']);

    const bot = new ParallelTestAdapter('codex');
    const registry = new AgentRegistry();
    registry.register(bot);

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
        body: JSON.stringify({ name: 'OrchProject', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    // 1. Custom Agent CRUD + version bump + clone + export/import
    const caRes = await fetch(`${srv.baseUrl}/v1/custom-agents`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Strict Auditor',
        role: 'reviewer',
        instructions: 'Always inspect boundaries cleanly. Key sk-1234567890abcdef123456 redacted',
        runtimeId: 'codex',
        policyProfile: 'strict',
        toolAllowlist: ['file.read', 'git.read'],
      }),
    });
    expect(caRes.status).toBe(201);
    const customAgent = (await caRes.json()) as { id: string; version: number; instructions: string };
    expect(customAgent.version).toBe(1);
    expect(customAgent.instructions).toContain('[REDACTED]');

    const patchRes = await fetch(`${srv.baseUrl}/v1/custom-agents/${customAgent.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ instructions: 'Updated auditor rules.' }),
    });
    const patched = (await patchRes.json()) as { version: number };
    expect(patched.version).toBe(2);

    const cloneRes = await fetch(`${srv.baseUrl}/v1/custom-agents/${customAgent.id}/clone`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ newName: 'Cloned Auditor' }),
    });
    expect(cloneRes.status).toBe(201);

    const expRes = await fetch(`${srv.baseUrl}/v1/custom-agents/export`, {
      headers: { authorization: headers.authorization },
    });
    expect(expRes.status).toBe(200);
    const expBundle = (await expRes.json()) as { agents: Array<unknown> };
    expect(expBundle.agents.length).toBeGreaterThanOrEqual(2);

    // 2. Delegation privilege escalation blocked with 403
    const escRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/orchestrations`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: 'Escalation Test',
        parentPolicyProfile: 'balanced',
        tasks: [
          { taskKey: 't1', title: 'Trusted Child', prompt: 'Hi', policyProfile: 'trusted' },
        ],
      }),
    });
    expect(escRes.status).toBe(403);

    // 3. Cycle blocked with 400
    const cycleRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/orchestrations`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: 'Cycle Test',
        tasks: [
          { taskKey: 'a', title: 'A', prompt: 'A', dependsOn: ['b'] },
          { taskKey: 'b', title: 'B', prompt: 'B', dependsOn: ['a'] },
        ],
      }),
    });
    expect(cycleRes.status).toBe(400);

    // 4. Concurrent overlapping ownedPaths without isolated worktrees blocked with 409
    const conflictRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/orchestrations`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: 'Overlap Test',
        tasks: [
          { taskKey: 'a', title: 'A', prompt: 'A', ownedPaths: ['src'] },
          { taskKey: 'b', title: 'B', prompt: 'B', ownedPaths: ['src/app.ts'] },
        ],
      }),
    });
    expect(conflictRes.status).toBe(409);

    // 5. Valid 3-task DAG (a & b parallel in isolated worktrees, c depends on a & b) bounded by maxConcurrency=2
    const runRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/orchestrations`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: 'Parallel + Summarize',
        parentPolicyProfile: 'balanced',
        maxConcurrency: 2,
        tasks: [
          {
            taskKey: 'task_a',
            title: 'Task A',
            prompt: 'Inspect module A',
            customAgentId: customAgent.id,
            ownedPaths: ['src/a.ts'],
            useIsolatedWorktree: true,
          },
          {
            taskKey: 'task_b',
            title: 'Task B',
            prompt: 'Inspect module B',
            ownedPaths: ['src/b.ts'],
            useIsolatedWorktree: true,
          },
          {
            taskKey: 'task_c',
            title: 'Summarize',
            prompt: 'Combine A and B findings',
            dependsOn: ['task_a', 'task_b'],
          },
        ],
      }),
    });
    expect(runRes.status).toBe(202);
    const createdRun = (await runRes.json()) as OrchestrationRun;

    const finished = await srv.orchestrator.waitForRun(createdRun.id);
    expect(finished?.status).toBe('succeeded');
    expect(finished?.tasks).toHaveLength(3);
    expect(finished?.tasks.every((t) => t.status === 'succeeded')).toBe(true);
    expect(bot.maxObservedConcurrency).toBeLessThanOrEqual(2);
    expect(bot.maxObservedConcurrency).toBe(2);

    const taskA = finished?.tasks.find((t) => t.taskKey === 'task_a');
    expect(taskA?.worktreePath).toBeTruthy();
    if (taskA?.worktreePath) {
      cleanupPaths.push(taskA.worktreePath);
    }
    const taskB = finished?.tasks.find((t) => t.taskKey === 'task_b');
    if (taskB?.worktreePath) {
      cleanupPaths.push(taskB.worktreePath);
    }

    // Verify custom instructions & upstream context flowed into prompts
    expect(bot.seenPrompts.some((p) => p.includes('Updated auditor rules.'))).toBe(true);
    expect(bot.seenPrompts.some((p) => p.includes('Upstream completed tasks:'))).toBe(true);
  });
});
