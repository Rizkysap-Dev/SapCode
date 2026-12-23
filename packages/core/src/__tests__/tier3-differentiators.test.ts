import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AgentRegistry,
  ReplayFixtureAdapter,
  type AgentAdapter,
  type AgentEventListener,
  type AgentSessionConfig,
  type AgentSessionHandle,
} from '@sapcode/agent-core';
import type {
  ApplyOrchestrationTaskResponse,
  GitHubIssuesListResponse,
  GlobalUsageSummaryResponse,
  OrchestrationRun,
  OrchestrationTaskDiffResponse,
  Session,
} from '@sapcode/contracts';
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
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Tier 3 Repo\n', 'utf8');
  await runGit(repoDir, ['add', '.']);
  await runGit(repoDir, ['commit', '-m', 'chore: initial commit']);
}

class ArenaFileWriterAdapter implements AgentAdapter {
  readonly runtimeId: string;
  readonly displayName: string;
  readonly protocol = 'acp' as const;
  readonly #fileName: string;
  readonly #fileContent: string;
  readonly #cwds = new Map<string, string>();

  constructor(runtimeId: string, fileName: string, fileContent: string) {
    this.runtimeId = runtimeId;
    this.displayName = runtimeId;
    this.#fileName = fileName;
    this.#fileContent = fileContent;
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
    return {
      runtimeId: this.runtimeId,
      status: 'ready' as const,
    };
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSessionHandle> {
    this.#cwds.set(config.sessionId, config.cwd);
    return { sessionId: config.sessionId, runtimeId: this.runtimeId };
  }

  async sendMessage(
    sessionId: string,
    _prompt: string,
    onEvent: AgentEventListener,
  ): Promise<void> {
    const cwd = this.#cwds.get(sessionId);
    if (!cwd) throw new Error(`Missing cwd for ${sessionId}`);
    fs.writeFileSync(path.join(cwd, this.#fileName), this.#fileContent, 'utf8');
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
        text: `Implemented ${this.#fileName}`,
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

async function waitForOrchestrationTerminal(
  baseUrl: string,
  token: string,
  runId: string,
): Promise<OrchestrationRun> {
  const deadline = Date.now() + 6000;
  let latest: OrchestrationRun | undefined;
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/v1/orchestrations/${runId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    latest = (await res.json()) as OrchestrationRun;
    if (latest.status === 'succeeded' || latest.status === 'failed' || latest.status === 'cancelled') {
      return latest;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for orchestration ${runId}, status=${latest?.status}`);
}

async function waitForSessionSucceeded(
  baseUrl: string,
  token: string,
  projectId: string,
  sessionId: string,
): Promise<Session> {
  const deadline = Date.now() + 4000;
  let latest: Session | undefined;
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/v1/projects/${projectId}/sessions`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const list = (await res.json()) as Session[];
    latest = list.find((s) => s.id === sessionId);
    if (latest?.status === 'succeeded') return latest;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for session ${sessionId}, status=${latest?.status}`);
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

describe('@sapcode/core Compare Arena, GitHub Context & Usage Dashboard', () => {
  it('runs 2-runtime Compare Arena in isolated worktrees, inspects diffs, enforces owner-only /apply, and applies winner with checkpoint', async () => {
    const dir = makeTempDir('sapcode-tier3-arena-');
    const repoDir = path.join(dir, 'repo');
    await initGitRepo(repoDir);

    const registry = new AgentRegistry();
    registry.register(
      new ArenaFileWriterAdapter('arena-alpha', 'winner.ts', 'export const choice = "alpha";\n'),
    );
    registry.register(
      new ArenaFileWriterAdapter('arena-beta', 'runnerup.ts', 'export const choice = "beta";\n'),
    );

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

    const proj = (await (
      await fetch(`${srv.baseUrl}/v1/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Arena Repo', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    const startRes = await fetch(`${srv.baseUrl}/v1/projects/${proj.id}/orchestrations`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: '[Arena] Alpha vs Beta',
        parentPolicyProfile: 'balanced',
        maxConcurrency: 2,
        tasks: [
          {
            taskKey: 'contender_a',
            title: 'Contender A',
            prompt: 'Write solution file',
            runtimeId: 'arena-alpha',
            dependsOn: [],
            ownedPaths: ['.'],
            useIsolatedWorktree: true,
          },
          {
            taskKey: 'contender_b',
            title: 'Contender B',
            prompt: 'Write solution file',
            runtimeId: 'arena-beta',
            dependsOn: [],
            ownedPaths: ['.'],
            useIsolatedWorktree: true,
          },
        ],
      }),
    });
    expect(startRes.status).toBe(202);
    const run = (await startRes.json()) as OrchestrationRun;

    const done = await waitForOrchestrationTerminal(srv.baseUrl, srv.token, run.id);
    expect(done.status).toBe('succeeded');
    const taskA = done.tasks.find((t) => t.taskKey === 'contender_a')!;
    const taskB = done.tasks.find((t) => t.taskKey === 'contender_b')!;

    // Inspect contender diffs cleanly
    const diffA = (await (
      await fetch(`${srv.baseUrl}/v1/orchestrations/${run.id}/tasks/${taskA.id}/diff`, { headers })
    ).json()) as OrchestrationTaskDiffResponse;
    expect(diffA.changedFiles).toContain('winner.ts');
    expect(diffA.diff).toContain('winner.ts');
    expect(diffA.diff).toContain('alpha');

    const diffB = (await (
      await fetch(`${srv.baseUrl}/v1/orchestrations/${run.id}/tasks/${taskB.id}/diff`, { headers })
    ).json()) as OrchestrationTaskDiffResponse;
    expect(diffB.changedFiles).toContain('runnerup.ts');
    expect(diffB.diff).not.toContain('winner.ts');

    // Paired node must get 403 on /apply
    const pairTok = (await (
      await fetch(`${srv.baseUrl}/v1/nodes/pairing-token`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ttlSeconds: 60 }),
      })
    ).json()) as { pairingToken: string };
    const pairedJson = (await (
      await fetch(`${srv.baseUrl}/v1/nodes/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          pairingToken: pairTok.pairingToken,
          name: 'arena-node',
          platform: 'darwin',
          role: 'client',
        }),
      })
    ).json()) as { nodeToken: string };

    const nodeApply = await fetch(
      `${srv.baseUrl}/v1/orchestrations/${run.id}/tasks/${taskA.id}/apply`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${pairedJson.nodeToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({}),
      },
    );
    expect(nodeApply.status).toBe(403);

    // Owner applies contender A cleanly with hidden safety checkpoint
    const applyRes = await fetch(
      `${srv.baseUrl}/v1/orchestrations/${run.id}/tasks/${taskA.id}/apply`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      },
    );
    expect(applyRes.status).toBe(200);
    const applied = (await applyRes.json()) as ApplyOrchestrationTaskResponse;
    expect(applied.appliedFiles).toContain('winner.ts');
    expect(applied.checkpointId).toBeTruthy();
    expect(fs.readFileSync(path.join(repoDir, 'winner.ts'), 'utf8')).toContain('alpha');
    expect(fs.existsSync(path.join(repoDir, 'runnerup.ts'))).toBe(false);
  });

  it('aggregates real session token usage across runtimes and projects and handles GitHub items gracefully', async () => {
    const dir = makeTempDir('sapcode-tier3-usage-');
    const repoDir = path.join(dir, 'repo');
    await initGitRepo(repoDir);

    const registry = new AgentRegistry();
    registry.register(
      new ReplayFixtureAdapter({
        events: [
          {
            correlationId: 'cor_u1',
            runId: 'run_u1',
            type: 'message.completed',
            payload: {
              text: 'Measured usage.',
              usage: { inputTokens: 200, outputTokens: 80, latencyMs: 150 },
            },
          },
        ],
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

    const proj = (await (
      await fetch(`${srv.baseUrl}/v1/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Analytics Repo', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    const s1 = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${proj.id}/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Run 1', runtimeId: 'replay-fixture' }),
      })
    ).json()) as Session;
    const s2 = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${proj.id}/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Run 2', runtimeId: 'replay-fixture' }),
      })
    ).json()) as Session;

    await fetch(`${srv.baseUrl}/v1/sessions/${s1.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'First turn', includeProjectContext: false }),
    });
    await fetch(`${srv.baseUrl}/v1/sessions/${s2.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Second turn', includeProjectContext: false }),
    });
    await waitForSessionSucceeded(srv.baseUrl, srv.token, proj.id, s1.id);
    await waitForSessionSucceeded(srv.baseUrl, srv.token, proj.id, s2.id);

    const summary = (await (
      await fetch(`${srv.baseUrl}/v1/usage/summary`, { headers })
    ).json()) as GlobalUsageSummaryResponse;
    expect(summary.totalSessions).toBe(2);
    expect(summary.totalTurns).toBe(2);
    expect(summary.totalInputTokens).toBe(400);
    expect(summary.totalOutputTokens).toBe(160);
    expect(summary.byRuntime[0]?.runtimeId).toBe('replay-fixture');
    expect(summary.byRuntime[0]?.avgLatencyMs).toBe(150);
    expect(summary.byProject[0]?.projectName).toBe('Analytics Repo');
    expect(summary.byProject[0]?.inputTokens).toBe(400);

    const s1Events = (await (
      await fetch(`${srv.baseUrl}/v1/sessions/${s1.id}/events?afterSeq=0`, { headers })
    ).json()) as Array<{ type: string; payload: Record<string, unknown> }>;
    const normalizedAssistant = s1Events.find(
      (e) => e.type === 'message.completed' && e.payload.text === 'Measured usage.',
    );
    expect(normalizedAssistant?.payload.role).toBe('assistant');
    expect(normalizedAssistant?.payload.runtimeId).toBe('replay-fixture');

    // GitHub items endpoint must respond 200 gracefully on a local repo with no GitHub remote
    const ghRes = await fetch(`${srv.baseUrl}/v1/projects/${proj.id}/github/items`, { headers });
    expect(ghRes.status).toBe(200);
    const ghBody = (await ghRes.json()) as GitHubIssuesListResponse;
    expect(Array.isArray(ghBody.items)).toBe(true);
    expect(ghBody.items).toHaveLength(0);
  });
});
