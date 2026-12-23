import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AgentRegistry,
  ReplayFixtureAdapter,
} from '@sapcode/agent-core';
import {
  AntigravityAcpAdapter,
  ClaudeCodeCliAdapter,
  CodexAppServerAdapter,
} from '@sapcode/agent-adapters';
import type {
  GeneratePrDraftResponse,
  ProjectConfigResponse,
  Session,
  SubscriptionAccountProfile,
} from '@sapcode/contracts';
import { runGit } from '@sapcode/git';
import { InMemoryTestVault } from '@sapcode/security';
import {
  isGenericSessionTitle,
  startCoreServer,
  synthesizeThreadTitle,
  type CoreServerHandle,
} from '../index.js';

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
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Tier 1 Test Repo\n', 'utf8');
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

describe('@sapcode/core Daily Driver features', () => {
  it('manages sapcode.json config, safely copies copyFiles & runs setup hooks on worktree create, and synthesizes PR drafts', async () => {
    const dir = makeTempDir('sapcode-tier1-cfg-');
    const repoDir = path.join(dir, 'repo');
    const wtDir = path.join(dir, 'wt-hooks');
    const outsideSecret = path.join(dir, 'outside-secret.txt');
    await initGitRepo(repoDir);

    fs.writeFileSync(path.join(repoDir, '.env.local'), 'PORT=4100\n', 'utf8');
    fs.writeFileSync(outsideSecret, 'TOP_SECRET_OUTSIDE\n', 'utf8');

    const vault = new InMemoryTestVault();
    const srv = await startCoreServer({
      dbPath: path.join(dir, 'core.sqlite'),
      port: 0,
      vault,
    });
    activeServers.push(srv);
    const headers = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    const projRes = await fetch(`${srv.baseUrl}/v1/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Tier1 Repo', rootPath: repoDir }),
    });
    expect(projRes.status).toBe(201);
    const project = (await projRes.json()) as { id: string };

    // Initial GET before sapcode.json exists
    const initialCfgRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/config`, {
      headers,
    });
    expect(initialCfgRes.status).toBe(200);
    const initialCfg = (await initialCfgRes.json()) as ProjectConfigResponse;
    expect(initialCfg.exists).toBe(false);

    // Save sapcode.json including copyFiles + traversal attempt + setup command + runOnWorktreeCreate script
    const saveRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/config`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        copyFiles: ['.env.local', '../outside-secret.txt'],
        worktreeSetupCommands: [
          `${JSON.stringify(process.execPath)} -e "require('fs').writeFileSync('setup-ran.txt', 'ok')"`,
        ],
        scripts: [
          {
            name: 'Post Hook',
            command: `${JSON.stringify(process.execPath)} -e "require('fs').writeFileSync('script-ran.txt', 'yes')"`,
            runOnWorktreeCreate: true,
          },
        ],
      }),
    });
    expect(saveRes.status).toBe(200);
    const savedCfg = (await saveRes.json()) as ProjectConfigResponse;
    expect(savedCfg.exists).toBe(true);
    expect(fs.existsSync(path.join(repoDir, 'sapcode.json'))).toBe(true);

    // Paired node token must get 403 on PUT /config (owner-only)
    const pairTokRes = await fetch(`${srv.baseUrl}/v1/nodes/pairing-token`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ttlSeconds: 60 }),
    });
    const pairTok = (await pairTokRes.json()) as { pairingToken: string };
    const pairedRes = await fetch(`${srv.baseUrl}/v1/nodes/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pairingToken: pairTok.pairingToken,
        name: 'tier1-node',
        platform: 'darwin',
        role: 'client',
      }),
    });
    const pairedJson = (await pairedRes.json()) as { nodeToken: string };
    const nodeHeaders = {
      authorization: `Bearer ${pairedJson.nodeToken}`,
      'content-type': 'application/json',
    };

    const nodePutCfg = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/config`, {
      method: 'PUT',
      headers: nodeHeaders,
      body: JSON.stringify({ copyFiles: [], worktreeSetupCommands: [], scripts: [] }),
    });
    expect(nodePutCfg.status).toBe(403);

    // Create worktree -> verifies copyFiles & setup execution & traversal block
    const wtRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/worktrees`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ branchName: 'feat/tier1-hooks', worktreePath: wtDir }),
    });
    expect(wtRes.status).toBe(201);
    const wtBody = (await wtRes.json()) as {
      path: string;
      setup?: {
        copiedFiles: string[];
        commandsRun: Array<{ command: string; ok: boolean; output: string }>;
      };
    };
    expect(wtBody.setup?.copiedFiles).toContain('.env.local');
    expect(fs.readFileSync(path.join(wtDir, '.env.local'), 'utf8')).toBe('PORT=4100\n');
    expect(fs.existsSync(path.join(dir, 'wt-hooks', 'outside-secret.txt'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'outside-secret.txt'))).toBe(true);
    expect(fs.readFileSync(path.join(wtDir, 'setup-ran.txt'), 'utf8')).toBe('ok');
    expect(fs.readFileSync(path.join(wtDir, 'script-ran.txt'), 'utf8')).toBe('yes');
    expect(wtBody.setup?.commandsRun.length).toBe(2);
    expect(wtBody.setup?.commandsRun.every((r) => r.ok)).toBe(true);

    // Commit changes and test PR draft synthesis
    fs.writeFileSync(path.join(repoDir, 'feature.ts'), 'export const tier1 = true;\n', 'utf8');
    await runGit(repoDir, ['checkout', '-b', 'feat/oauth-refresh']);
    await runGit(repoDir, ['add', 'feature.ts']);
    await runGit(repoDir, ['commit', '-m', 'feat(auth): refresh session token cleanly']);
    fs.writeFileSync(path.join(repoDir, 'feature.ts'), 'export const tier1 = "updated";\n', 'utf8');

    const prDraftRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/pr-draft`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(prDraftRes.status).toBe(200);
    const prDraft = (await prDraftRes.json()) as GeneratePrDraftResponse;
    expect(prDraft.title.length).toBeGreaterThan(3);
    expect(prDraft.body).toContain('## Summary');
  });

  it('supports /v1/accounts multi-account CRUD, adapter profile isolation, restart persistence, and owner-only guards', async () => {
    const dir = makeTempDir('sapcode-tier1-acct-');
    const dbPath = path.join(dir, 'core.sqlite');
    const vault = new InMemoryTestVault();

    const agyAdapter = new AntigravityAcpAdapter();
    const codexAdapter = new CodexAppServerAdapter();
    const claudeAdapter = new ClaudeCodeCliAdapter();
    const registry = new AgentRegistry();
    registry.register(agyAdapter);
    registry.register(codexAdapter);
    registry.register(claudeAdapter);

    const srv = await startCoreServer({ dbPath, port: 0, vault, agentRegistry: registry });
    activeServers.push(srv);
    const headers = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    // Create two profiles
    const createAgyRes = await fetch(`${srv.baseUrl}/v1/accounts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: 'agy-work', provider: 'antigravity', label: 'AGY Work' }),
    });
    expect(createAgyRes.status).toBe(201);
    const agyProfile = (await createAgyRes.json()) as SubscriptionAccountProfile;
    expect(agyProfile.active).toBe(false);
    expect(agyProfile.homeDir).toContain('antigravity');

    const createCodexRes = await fetch(`${srv.baseUrl}/v1/accounts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: 'codex-personal', provider: 'codex', label: 'Codex Personal' }),
    });
    expect(createCodexRes.status).toBe(201);

    // Activate AGY profile -> updates AntigravityAdapter profile home
    const actRes = await fetch(`${srv.baseUrl}/v1/accounts/agy-work/activate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(actRes.status).toBe(200);
    const activated = (await actRes.json()) as SubscriptionAccountProfile;
    expect(activated.active).toBe(true);
    expect(agyAdapter.getProfileHome?.()).toBe(agyProfile.homeDir);

    // Paired node must get 403 on /v1/accounts
    const pairTokRes = await fetch(`${srv.baseUrl}/v1/nodes/pairing-token`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ttlSeconds: 60 }),
    });
    const pairTok = (await pairTokRes.json()) as { pairingToken: string };
    const pairedRes = await fetch(`${srv.baseUrl}/v1/nodes/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pairingToken: pairTok.pairingToken,
        name: 'acct-node',
        platform: 'darwin',
        role: 'client',
      }),
    });
    const pairedJson = (await pairedRes.json()) as { nodeToken: string };
    const nodeGet = await fetch(`${srv.baseUrl}/v1/accounts`, {
      headers: { authorization: `Bearer ${pairedJson.nodeToken}` },
    });
    expect(nodeGet.status).toBe(403);

    // Restart server on same dbPath -> active profile hydrates onto new AntigravityAdapter
    await srv.close();
    activeServers.pop();

    const agyAdapter2 = new AntigravityAcpAdapter();
    const registry2 = new AgentRegistry();
    registry2.register(agyAdapter2);
    registry2.register(new CodexAppServerAdapter());
    registry2.register(new ClaudeCodeCliAdapter());

    const restarted = await startCoreServer({
      dbPath,
      port: 0,
      vault,
      agentRegistry: registry2,
    });
    activeServers.push(restarted);
    const headers2 = {
      authorization: `Bearer ${restarted.token}`,
      'content-type': 'application/json',
    };
    expect(agyAdapter2.getProfileHome?.()).toBe(agyProfile.homeDir);

    // Reset back to host default
    const resetRes = await fetch(`${restarted.baseUrl}/v1/accounts/default/antigravity/activate`, {
      method: 'POST',
      headers: headers2,
      body: JSON.stringify({}),
    });
    expect(resetRes.status).toBe(200);
    expect(agyAdapter2.getProfileHome?.()).toBeUndefined();

    // Delete account profile
    const delRes = await fetch(`${restarted.baseUrl}/v1/accounts/agy-work`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${restarted.token}` },
    });
    expect(delRes.status).toBe(200);
    const listAfter = (await (
      await fetch(`${restarted.baseUrl}/v1/accounts`, { headers: headers2 })
    ).json()) as SubscriptionAccountProfile[];
    expect(listAfter.some((a) => a.id === 'agy-work')).toBe(false);
    expect(listAfter.some((a) => a.id === 'codex-personal')).toBe(true);
  });

  it('auto-titles generic sessions on first turn while preserving explicit custom titles', async () => {
    expect(isGenericSessionTitle('CODEX Thread')).toBe(true);
    expect(isGenericSessionTitle('ANTIGRAVITY Thread')).toBe(true);
    expect(isGenericSessionTitle('New Thread')).toBe(true);
    expect(isGenericSessionTitle('E2E Agentic Turn')).toBe(false);
    expect(synthesizeThreadTitle('Fix the OAuth callback bug in core. Explain why')).toBe(
      'Fix the OAuth callback bug in core',
    );

    const dir = makeTempDir('sapcode-tier1-title-');
    const repoDir = path.join(dir, 'repo');
    await initGitRepo(repoDir);

    const registry = new AgentRegistry();
    registry.register(
      new ReplayFixtureAdapter({
        events: [
          {
            correlationId: 'cor_t1',
            runId: 'run_t1',
            type: 'message.completed',
            payload: { role: 'assistant', text: 'Done checking.' },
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

    const projRes = await fetch(`${srv.baseUrl}/v1/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Title Repo', rootPath: repoDir }),
    });
    const project = (await projRes.json()) as { id: string };

    // Generic title session gets auto-renamed on first turn
    const genericRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'CODEX Thread', runtimeId: 'replay-fixture' }),
    });
    const genericSess = (await genericRes.json()) as Session;

    await fetch(`${srv.baseUrl}/v1/sessions/${genericSess.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        prompt: 'Fix the failing authentication test in core',
        includeProjectContext: false,
      }),
    });
    const finishedGeneric = await waitForSessionStatus(
      srv.baseUrl,
      srv.token,
      project.id,
      genericSess.id,
      'succeeded',
    );
    expect(finishedGeneric.title).toBe('Fix the failing authentication test in core');

    const evRes = await fetch(`${srv.baseUrl}/v1/sessions/${genericSess.id}/events`, { headers });
    const evList = (await evRes.json()) as Array<{ type: string; payload: Record<string, unknown> }>;
    const statusEvWithTitle = evList.find(
      (e) => e.type === 'session.status' && typeof e.payload.updatedTitle === 'string',
    );
    expect(statusEvWithTitle?.payload.updatedTitle).toBe('Fix the failing authentication test in core');

    // Custom title session stays intact
    const customRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'E2E Agentic Turn', runtimeId: 'replay-fixture' }),
    });
    const customSess = (await customRes.json()) as Session;

    await fetch(`${srv.baseUrl}/v1/sessions/${customSess.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        prompt: 'Write a hello world helper',
        includeProjectContext: false,
      }),
    });
    const finishedCustom = await waitForSessionStatus(
      srv.baseUrl,
      srv.token,
      project.id,
      customSess.id,
      'succeeded',
    );
    expect(finishedCustom.title).toBe('E2E Agentic Turn');
  });
});
