import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AgentRegistry,
  type AgentAdapter,
  type AgentEventListener,
  type AgentHistoryMessage,
  type AgentSessionConfig,
  type AgentSessionHandle,
} from '@sapcode/agent-core';
import type { FailoverStatusResponse, Session, SubscriptionAccountProfile } from '@sapcode/contracts';
import { runGit } from '@sapcode/git';
import { InMemoryTestVault } from '@sapcode/security';
import { classifyFailoverReason, startCoreServer, type CoreServerHandle } from '../index.js';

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
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Failover Repo\n', 'utf8');
  await runGit(repoDir, ['add', '.']);
  await runGit(repoDir, ['commit', '-m', 'chore: initial commit']);
}

class ProgrammableFailoverAdapter implements AgentAdapter {
  readonly runtimeId: string;
  readonly displayName: string;
  readonly protocol = 'acp' as const;
  #profileHome: string | undefined = undefined;
  readonly #onTurn: (ctx: {
    readonly sessionId: string;
    readonly profileHome: string | undefined;
    readonly model: string | undefined;
    readonly history: readonly AgentHistoryMessage[];
    readonly onEvent: AgentEventListener;
  }) => Promise<void>;
  readonly #sessions = new Map<
    string,
    { readonly model: string | undefined; readonly history: readonly AgentHistoryMessage[] }
  >();

  constructor(
    runtimeId: string,
    onTurn: (ctx: {
      readonly sessionId: string;
      readonly profileHome: string | undefined;
      readonly model: string | undefined;
      readonly history: readonly AgentHistoryMessage[];
      readonly onEvent: AgentEventListener;
    }) => Promise<void>,
  ) {
    this.runtimeId = runtimeId;
    this.displayName = runtimeId;
    this.#onTurn = onTurn;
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

  setProfileHome(homeDir: string | undefined): void {
    this.#profileHome = homeDir;
  }

  getProfileHome(): string | undefined {
    return this.#profileHome;
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSessionHandle> {
    this.#sessions.set(config.sessionId, {
      model: config.model,
      history: config.initialHistory ?? [],
    });
    return { sessionId: config.sessionId, runtimeId: this.runtimeId };
  }

  async sendMessage(
    sessionId: string,
    _prompt: string,
    onEvent: AgentEventListener,
  ): Promise<void> {
    const sess = this.#sessions.get(sessionId);
    await this.#onTurn({
      sessionId,
      profileHome: this.#profileHome,
      model: sess?.model,
      history: sess?.history ?? [],
      onEvent,
    });
  }

  async respondToApproval(): Promise<void> {
    return undefined;
  }

  async cancel(): Promise<void> {
    return undefined;
  }

  async dispose(sessionId: string): Promise<void> {
    this.#sessions.delete(sessionId);
  }
}

async function waitForSessionStatus(
  baseUrl: string,
  token: string,
  projectId: string,
  sessionId: string,
  expected: readonly Session['status'][],
): Promise<Session> {
  const deadline = Date.now() + 5000;
  let latest: Session | undefined;
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/v1/projects/${projectId}/sessions`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const list = (await res.json()) as Session[];
    latest = list.find((s) => s.id === sessionId);
    if (latest && expected.includes(latest.status)) return latest;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(
    `Timed out waiting for session ${sessionId} status in [${expected.join(',')}], got=${latest?.status}`,
  );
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

describe('@sapcode/core Smart AI Auto-Failover', () => {
  it('classifies rate limits, quota exhaustion, overloaded 5xx, auth errors, and ignores regular code errors', () => {
    expect(classifyFailoverReason('HTTP 429 Too Many Requests: rate limit exceeded')).toBe('rate_limit');
    expect(classifyFailoverReason('Monthly usage limit reached / quota exceeded')).toBe('quota_exhausted');
    expect(classifyFailoverReason('HTTP 529 API overloaded, please retry')).toBe('overloaded');
    expect(classifyFailoverReason('401 Invalid API key provided')).toBe('auth_error');
    expect(classifyFailoverReason('TypeError: Cannot read properties of undefined')).toBeNull();
  });

  it('auto-switches seamlessly on 429 rate limit carrying conversation history, records cooldown & history, and enforces owner-only guards', async () => {
    const dir = makeTempDir('sapcode-fo-auto-');
    const dbPath = path.join(dir, 'core.sqlite');
    const repoDir = path.join(dir, 'repo');
    await initGitRepo(repoDir);

    let secondaryReceivedHistory: readonly AgentHistoryMessage[] = [];
    let secondaryReceivedModel: string | undefined;

    const registry = new AgentRegistry();
    registry.register(
      new ProgrammableFailoverAdapter('claude', async ({ onEvent }) => {
        onEvent({
          schemaVersion: '1.0',
          eventId: 'evt_err_429',
          sessionId: 'ignored',
          seq: 1,
          correlationId: 'cor_1',
          runId: 'run_1',
          timestamp: new Date().toISOString(),
          type: 'error',
          payload: { message: 'HTTP 429 rate limit exceeded for sk-secret-token-123' },
        });
      }),
    );
    registry.register(
      new ProgrammableFailoverAdapter('codex', async ({ history, model, onEvent }) => {
        secondaryReceivedHistory = history;
        secondaryReceivedModel = model;
        onEvent({
          schemaVersion: '1.0',
          eventId: 'evt_ok_codex',
          sessionId: 'ignored',
          seq: 2,
          correlationId: 'cor_2',
          runId: 'run_2',
          timestamp: new Date().toISOString(),
          type: 'message.completed',
          payload: { role: 'assistant', text: 'Completed seamlessly by codex fallback!' },
        });
      }),
    );

    const srv = await startCoreServer({
      dbPath,
      port: 0,
      vault: new InMemoryTestVault(),
      agentRegistry: registry,
    });
    activeServers.push(srv);
    const headers = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    // Configure Auto-Failover claude -> codex (with specific model)
    const putCfgRes = await fetch(`${srv.baseUrl}/v1/failover/config`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        enabled: true,
        mode: 'auto_continue',
        maxHopsPerTurn: 3,
        cooldownMinutes: 15,
        persistRuntimeOnSwitch: true,
        triggers: {
          onRateLimit: true,
          onOverloaded: true,
          onAuthError: false,
          preEmptiveQuotaPercent: 0,
        },
        chain: [
          { runtimeId: 'codex', model: 'gpt-5.3-codex', enabled: true },
        ],
      }),
    });
    expect(putCfgRes.status).toBe(200);

    const proj = (await (
      await fetch(`${srv.baseUrl}/v1/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Failover Project', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    const sess = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${proj.id}/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Rate Limit Recovery', runtimeId: 'claude' }),
      })
    ).json()) as Session;

    await fetch(`${srv.baseUrl}/v1/sessions/${sess.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Implement login fix cleanly', includeProjectContext: false }),
    });

    const finished = await waitForSessionStatus(srv.baseUrl, srv.token, proj.id, sess.id, ['succeeded']);
    expect(finished.runtimeId).toBe('codex');
    expect(secondaryReceivedModel).toBe('gpt-5.3-codex');
    expect(secondaryReceivedHistory.some((m) => m.role === 'user' && m.content === 'Implement login fix cleanly')).toBe(
      true,
    );

    const events = (await (
      await fetch(`${srv.baseUrl}/v1/sessions/${sess.id}/events`, { headers })
    ).json()) as Array<{ type: string; payload: Record<string, unknown> }>;
    const failoverEvent = events.find(
      (e) => e.type === 'session.status' && typeof e.payload.failover === 'object',
    );
    expect(failoverEvent?.payload.updatedRuntimeId).toBe('codex');
    expect(events.some((e) => e.type === 'error')).toBe(false);

    // Status exposes cooldown on claude & history entry
    const statusResp = (await (
      await fetch(`${srv.baseUrl}/v1/failover/status`, { headers })
    ).json()) as FailoverStatusResponse;
    expect(statusResp.cooldowns.some((c) => c.runtimeId === 'claude')).toBe(true);
    expect(statusResp.history[0]?.fromRuntimeId).toBe('claude');
    expect(statusResp.history[0]?.toRuntimeId).toBe('codex');
    expect(statusResp.history[0]?.reason).toBe('rate_limit');

    // Reset cooldowns clears active cooldowns
    const resetResp = (await (
      await fetch(`${srv.baseUrl}/v1/failover/cooldowns/reset`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      })
    ).json()) as FailoverStatusResponse;
    expect(resetResp.cooldowns).toHaveLength(0);

    // Paired node token must receive 403 on /v1/failover/*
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
          name: 'fo-node',
          platform: 'darwin',
          role: 'client',
        }),
      })
    ).json()) as { nodeToken: string };
    const nodeGet = await fetch(`${srv.baseUrl}/v1/failover/status`, {
      headers: { authorization: `Bearer ${pairedJson.nodeToken}` },
    });
    expect(nodeGet.status).toBe(403);

    // Restart persistence on same dbPath
    await srv.close();
    activeServers.pop();
    const restarted = await startCoreServer({
      dbPath,
      port: 0,
      vault: new InMemoryTestVault(),
      agentRegistry: registry,
    });
    activeServers.push(restarted);
    const persistedStatus = (await (
      await fetch(`${restarted.baseUrl}/v1/failover/status`, {
        headers: { authorization: `Bearer ${restarted.token}` },
      })
    ).json()) as FailoverStatusResponse;
    expect(persistedStatus.config.enabled).toBe(true);
    expect(persistedStatus.config.chain[0]?.runtimeId).toBe('codex');
  });

  it('switches between multi-account profiles on the same runtime when primary account hits quota, and supports confirm_first pause mode', async () => {
    const dir = makeTempDir('sapcode-fo-acct-');
    const dbPath = path.join(dir, 'core.sqlite');
    const repoDir = path.join(dir, 'repo');
    await initGitRepo(repoDir);

    let workHomeDir = '';
    const agyAdapter = new ProgrammableFailoverAdapter('antigravity', async ({ profileHome, onEvent }) => {
      if (profileHome === workHomeDir) {
        throw new Error('Quota exceeded for active workspace profile');
      }
      onEvent({
        schemaVersion: '1.0',
        eventId: 'evt_ok_personal',
        sessionId: 'ignored',
        seq: 2,
        correlationId: 'cor_acct',
        runId: 'run_acct',
        timestamp: new Date().toISOString(),
        type: 'message.completed',
        payload: { role: 'assistant', text: 'Completed on personal AGY account!' },
      });
    });

    const registry = new AgentRegistry();
    registry.register(agyAdapter);

    const srv = await startCoreServer({
      dbPath,
      port: 0,
      vault: new InMemoryTestVault(),
      agentRegistry: registry,
    });
    activeServers.push(srv);
    const headers = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    const workAcct = (await (
      await fetch(`${srv.baseUrl}/v1/accounts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: 'agy-work', provider: 'antigravity', label: 'AGY Work' }),
      })
    ).json()) as SubscriptionAccountProfile;
    workHomeDir = workAcct.homeDir;

    const personalAcct = (await (
      await fetch(`${srv.baseUrl}/v1/accounts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: 'agy-personal', provider: 'antigravity', label: 'AGY Personal' }),
      })
    ).json()) as SubscriptionAccountProfile;

    await fetch(`${srv.baseUrl}/v1/accounts/agy-work/activate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });

    await fetch(`${srv.baseUrl}/v1/failover/config`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        enabled: true,
        mode: 'auto_continue',
        maxHopsPerTurn: 2,
        cooldownMinutes: 15,
        persistRuntimeOnSwitch: true,
        triggers: {
          onRateLimit: true,
          onOverloaded: true,
          onAuthError: false,
          preEmptiveQuotaPercent: 0,
        },
        chain: [
          { runtimeId: 'antigravity', accountId: 'agy-personal', enabled: true },
        ],
      }),
    });

    const proj = (await (
      await fetch(`${srv.baseUrl}/v1/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'MultiAcct Repo', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    const s1 = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${proj.id}/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Multi Account Turn', runtimeId: 'antigravity' }),
      })
    ).json()) as Session;

    await fetch(`${srv.baseUrl}/v1/sessions/${s1.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Refactor routes', includeProjectContext: false }),
    });

    const done1 = await waitForSessionStatus(srv.baseUrl, srv.token, proj.id, s1.id, ['succeeded']);
    expect(done1.status).toBe('succeeded');
    expect(agyAdapter.getProfileHome()).toBe(personalAcct.homeDir);

    // Test confirm_first pause mode when primary hits quota
    await fetch(`${srv.baseUrl}/v1/failover/cooldowns/reset`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    await fetch(`${srv.baseUrl}/v1/accounts/agy-work/activate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    await fetch(`${srv.baseUrl}/v1/failover/config`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        enabled: true,
        mode: 'confirm_first',
        maxHopsPerTurn: 2,
        cooldownMinutes: 15,
        persistRuntimeOnSwitch: true,
        triggers: {
          onRateLimit: true,
          onOverloaded: true,
          onAuthError: false,
          preEmptiveQuotaPercent: 0,
        },
        chain: [
          { runtimeId: 'antigravity', accountId: 'agy-personal', enabled: true },
        ],
      }),
    });

    const s2 = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${proj.id}/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Confirm First Turn', runtimeId: 'antigravity' }),
      })
    ).json()) as Session;

    await fetch(`${srv.baseUrl}/v1/sessions/${s2.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Need manual confirm', includeProjectContext: false }),
    });

    const paused = await waitForSessionStatus(srv.baseUrl, srv.token, proj.id, s2.id, ['paused']);
    expect(paused.status).toBe('paused');
    const s2Events = (await (
      await fetch(`${srv.baseUrl}/v1/sessions/${s2.id}/events`, { headers })
    ).json()) as Array<{ type: string; payload: Record<string, unknown> }>;
    const suggestionEv = s2Events.find(
      (e) => e.type === 'session.status' && typeof e.payload.failoverSuggested === 'object',
    );
    expect(suggestionEv).toBeTruthy();
  });
});
