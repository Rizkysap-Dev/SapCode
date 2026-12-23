import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexAppServerAdapter } from '@sapcode/agent-adapters';
import { AgentRegistry, ReplayFixtureAdapter } from '@sapcode/agent-core';
import type {
  ProjectConfigResponse,
  Session,
  SubscriptionAccountProfile,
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
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Tier 2 Test Repo\n', 'utf8');
  await runGit(repoDir, ['add', '.']);
  await runGit(repoDir, ['commit', '-m', 'chore: initial commit']);
}

async function waitForSessionStatus(
  baseUrl: string,
  token: string,
  projectId: string,
  sessionId: string,
  expected: Session['status'],
): Promise<Session> {
  const deadline = Date.now() + 4000;
  let latest: Session | undefined;
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/v1/projects/${projectId}/sessions`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const list = (await res.json()) as Session[];
    latest = list.find((s) => s.id === sessionId);
    if (latest?.status === expected) return latest;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for session ${sessionId} status=${expected}, got=${latest?.status}`);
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

describe('@sapcode/core Power-User Studio features', () => {
  it('supports sapcode.json full edit roundtrip persisting copyFiles, setup commands, and scripts on disk', async () => {
    const dir = makeTempDir('sapcode-tier2-cfg-');
    const repoDir = path.join(dir, 'repo');
    await initGitRepo(repoDir);

    const srv = await startCoreServer({
      dbPath: path.join(dir, 'core.sqlite'),
      port: 0,
      vault: new InMemoryTestVault(),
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
        body: JSON.stringify({ name: 'Roundtrip Repo', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    const put1 = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${proj.id}/config`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          copyFiles: ['.env.local'],
          worktreeSetupCommands: ['pnpm install'],
          scripts: [{ name: 'Dev', command: 'pnpm dev', runOnWorktreeCreate: false }],
        }),
      })
    ).json()) as ProjectConfigResponse;
    expect(put1.exists).toBe(true);
    expect(put1.config.scripts).toHaveLength(1);

    const put2 = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${proj.id}/config`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          copyFiles: ['.env.local', '.npmrc'],
          worktreeSetupCommands: ['pnpm install --frozen-lockfile'],
          scripts: [
            { name: 'Dev', command: 'pnpm dev --port 5173', runOnWorktreeCreate: false },
            { name: 'Test', command: 'pnpm test', runOnWorktreeCreate: true },
          ],
        }),
      })
    ).json()) as ProjectConfigResponse;
    expect(put2.config.copyFiles).toEqual(['.env.local', '.npmrc']);
    expect(put2.config.scripts[1]?.runOnWorktreeCreate).toBe(true);

    const got = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${proj.id}/config`, { headers })
    ).json()) as ProjectConfigResponse;
    expect(got.exists).toBe(true);
    expect(got.config.scripts).toHaveLength(2);
    const onDisk = JSON.parse(
      fs.readFileSync(path.join(repoDir, 'sapcode.json'), 'utf8'),
    ) as ProjectConfigResponse['config'];
    expect(onDisk.scripts[0]?.command).toBe('pnpm dev --port 5173');
  });

  it('switches cleanly between multiple profiles of the same subscription provider and Host Default', async () => {
    const dir = makeTempDir('sapcode-tier2-acct-');
    const codexAdapter = new CodexAppServerAdapter();
    const registry = new AgentRegistry();
    registry.register(codexAdapter);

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

    const acctA = (await (
      await fetch(`${srv.baseUrl}/v1/accounts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: 'codex-a', provider: 'codex', label: 'Codex Work' }),
      })
    ).json()) as SubscriptionAccountProfile;
    const acctB = (await (
      await fetch(`${srv.baseUrl}/v1/accounts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: 'codex-b', provider: 'codex', label: 'Codex Personal' }),
      })
    ).json()) as SubscriptionAccountProfile;

    // Activate A -> only A active
    await fetch(`${srv.baseUrl}/v1/accounts/codex-a/activate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(codexAdapter.getProfileHome?.()).toBe(acctA.homeDir);

    // Switch to B -> only B active
    await fetch(`${srv.baseUrl}/v1/accounts/codex-b/activate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(codexAdapter.getProfileHome?.()).toBe(acctB.homeDir);
    const listDuringB = (await (
      await fetch(`${srv.baseUrl}/v1/accounts`, { headers })
    ).json()) as SubscriptionAccountProfile[];
    expect(listDuringB.filter((a) => a.active).map((a) => a.id)).toEqual(['codex-b']);

    // Reset to Host Default -> none active, profile home undefined
    await fetch(`${srv.baseUrl}/v1/accounts/default/codex/activate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(codexAdapter.getProfileHome?.()).toBeUndefined();
    const listDefault = (await (
      await fetch(`${srv.baseUrl}/v1/accounts`, { headers })
    ).json()) as SubscriptionAccountProfile[];
    expect(listDefault.some((a) => a.active)).toBe(false);

    // Switch back to A
    await fetch(`${srv.baseUrl}/v1/accounts/codex-a/activate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(codexAdapter.getProfileHome?.()).toBe(acctA.homeDir);
  });

  it('stores and replays session message usage telemetry cleanly via /v1/sessions/:id/events', async () => {
    const dir = makeTempDir('sapcode-tier2-telemetry-');
    const repoDir = path.join(dir, 'repo');
    await initGitRepo(repoDir);

    const registry = new AgentRegistry();
    registry.register(
      new ReplayFixtureAdapter({
        events: [
          {
            correlationId: 'cor_tel_1',
            runId: 'run_tel_1',
            type: 'message.completed',
            payload: {
              role: 'assistant',
              text: 'Telemetry test reply.',
              usage: { inputTokens: 120, outputTokens: 45, latencyMs: 310 },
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
        body: JSON.stringify({ name: 'Telemetry Repo', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    const sess = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${proj.id}/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Telemetry Audit', runtimeId: 'replay-fixture' }),
      })
    ).json()) as Session;

    await fetch(`${srv.baseUrl}/v1/sessions/${sess.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Measure usage telemetry', includeProjectContext: false }),
    });
    await waitForSessionStatus(srv.baseUrl, srv.token, proj.id, sess.id, 'succeeded');

    const events = (await (
      await fetch(`${srv.baseUrl}/v1/sessions/${sess.id}/events`, { headers })
    ).json()) as Array<{ type: string; payload: Record<string, unknown> }>;

    const assistantMsg = events.find(
      (e) => e.type === 'message.completed' && e.payload.role === 'assistant',
    );
    expect(assistantMsg?.payload.usage).toEqual({
      inputTokens: 120,
      outputTokens: 45,
      latencyMs: 310,
    });
  });
});
