import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ReplayFixtureAdapter } from '@sapcode/agent-core';
import type { EventEnvelopeV1, ExternalSessionSummary, GitPrStatusResponse, ImportExternalSessionResponse } from '@sapcode/contracts';
import { runGit } from '@sapcode/git';
import {
  parseClaudeProjectJsonl,
  parseCodexRolloutJsonl,
  startCoreServer,
  type CoreServerHandle,
} from '../index.js';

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
    if (p) {
      try {
        fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      } catch {
        // Ignore transient Windows handle release delay on temp directories
      }
    }
  }
});

describe('@sapcode/core v0.2 Features (Turn Checkpoints, External Importer, Commit Synth & PR)', () => {
  it('parses Codex & Claude JSONL transcripts with secret redaction, imports sessions safely, records turn checkpoints, and generates commit messages', async () => {
    const dir = makeTempDir('sapcode-v02-');
    const repoDir = path.join(dir, 'repo');
    const codexDir = path.join(dir, 'codex-sessions', '2026', '12', '10');
    const claudeDir = path.join(dir, 'claude-projects', '-tmp-proj');
    const claudeSubDir = path.join(claudeDir, 'subagents');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(codexDir, { recursive: true });
    fs.mkdirSync(claudeSubDir, { recursive: true });

    // Initialize real git repo with initial commit
    await runGit(repoDir, ['init', '-b', 'main']);
    await runGit(repoDir, ['config', 'user.email', 'test@sapcode.local']);
    await runGit(repoDir, ['config', 'user.name', 'SapCode Test']);
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Repo\n', 'utf8');
    await runGit(repoDir, ['add', 'README.md']);
    await runGit(repoDir, ['commit', '-m', 'chore: init']);

    const codexRaw = [
      JSON.stringify({
        type: 'session_meta',
        timestamp: '2026-12-10T10:00:00Z',
        payload: { id: 'codex_ext_1', cwd: repoDir, timestamp: '2026-12-10T10:00:00Z' },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-12-10T10:00:05Z',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '<environment_context>skip</environment_context>' }],
        },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-12-10T10:00:10Z',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Audit auth token sk-secret1234567890abcdef' }],
        },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-12-10T10:00:15Z',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Checked auth cleanly.' }],
        },
      }),
    ].join('\n');
    fs.writeFileSync(path.join(codexDir, 'rollout-1.jsonl'), codexRaw, 'utf8');

    const parsedCodex = parseCodexRolloutJsonl(codexRaw);
    expect(parsedCodex.externalId).toBe('codex_ext_1');
    expect(parsedCodex.messages).toEqual([
      { role: 'user', text: 'Audit auth token [REDACTED]' },
      { role: 'assistant', text: 'Checked auth cleanly.' },
    ]);

    const claudeRaw = [
      JSON.stringify({
        type: 'user',
        sessionId: 'claude_ext_1',
        cwd: repoDir,
        timestamp: '2026-12-10T11:00:00Z',
        message: { role: 'user', content: 'Refactor login helper' },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'claude_ext_1',
        cwd: repoDir,
        timestamp: '2026-12-10T11:00:10Z',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Done refactoring helper.' }] },
      }),
    ].join('\n');
    fs.writeFileSync(path.join(claudeDir, 'claude_ext_1.jsonl'), claudeRaw, 'utf8');
    fs.writeFileSync(path.join(claudeSubDir, 'agent-ignored.jsonl'), claudeRaw, 'utf8');

    const parsedClaude = parseClaudeProjectJsonl(claudeRaw);
    expect(parsedClaude.externalId).toBe('claude_ext_1');
    expect(parsedClaude.messages).toHaveLength(2);

    const { AgentRegistry } = await import('@sapcode/agent-core');
    const registry = new AgentRegistry();
    registry.register(
      new ReplayFixtureAdapter({
        events: [
          { correlationId: 'c1', runId: 'r1', type: 'message.delta', payload: { text: 'Done! ' } },
          { correlationId: 'c1', runId: 'r1', type: 'message.completed', payload: { text: 'Done!' } },
        ],
      }),
    );

    const srv = await startCoreServer({
      dbPath: path.join(dir, 'core.sqlite'),
      port: 0,
      agentRegistry: registry,
      externalSessionsOptions: {
        codexSessionsDir: path.join(dir, 'codex-sessions'),
        claudeProjectsDir: path.join(dir, 'claude-projects'),
      },
    });
    activeServers.push(srv);
    const headers = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    const projRes = await fetch(`${srv.baseUrl}/v1/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'v02-repo', rootPath: repoDir }),
    });
    const project = (await projRes.json()) as { id: string };

    // 1. Auto-checkpoint ID recorded on user turn event
    const sessRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'Turn Check', runtimeId: 'replay-fixture' }),
    });
    const session = (await sessRes.json()) as { id: string };
    const turnRes = await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Create checkpoint test', includeProjectContext: false }),
    });
    expect(turnRes.ok).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    const events = (await (
      await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/events?afterSeq=0`, { headers })
    ).json()) as EventEnvelopeV1[];
    const userMsg = events.find((e) => e.type === 'message.completed' && e.payload.role === 'user');
    expect(typeof userMsg?.payload.checkpointId).toBe('string');
    expect(String(userMsg?.payload.checkpointId)).toMatch(/^auto-/u);

    // 2. External sessions list + import + redaction
    const extList = (await (
      await fetch(`${srv.baseUrl}/v1/external-sessions`, { headers })
    ).json()) as ExternalSessionSummary[];
    expect(extList.map((e) => e.externalId)).toEqual(['claude_ext_1', 'codex_ext_1']);

    const impRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/sessions/import-external`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ source: 'codex', externalId: 'codex_ext_1' }),
    });
    expect(impRes.status).toBe(201);
    const impJson = (await impRes.json()) as ImportExternalSessionResponse;
    expect(impJson.importedMessages).toBe(2);
    const impEvents = (await (
      await fetch(`${srv.baseUrl}/v1/sessions/${impJson.session.id}/events?afterSeq=0`, { headers })
    ).json()) as EventEnvelopeV1[];
    expect(JSON.stringify(impEvents)).not.toContain('sk-secret1234567890abcdef');
    expect(JSON.stringify(impEvents)).toContain('[REDACTED]');

    // Owner-only 403 guard for paired node
    const pairTok = (await (
      await fetch(`${srv.baseUrl}/v1/nodes/pairing-token`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ttlSeconds: 120 }),
      })
    ).json()) as { pairingToken: string };
    const paired = (await (
      await fetch(`${srv.baseUrl}/v1/nodes/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          pairingToken: pairTok.pairingToken,
          name: 'node-v02',
          platform: 'darwin',
          role: 'client',
        }),
      })
    ).json()) as { nodeToken: string };
    const nodeHeaders = { authorization: `Bearer ${paired.nodeToken}` };
    expect((await fetch(`${srv.baseUrl}/v1/external-sessions`, { headers: nodeHeaders })).status).toBe(403);
    expect(
      (
        await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/pr`, {
          method: 'POST',
          headers: { ...nodeHeaders, 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Blocked' }),
        })
      ).status,
    ).toBe(403);

    // 3. Smart commit message generator & non-blocking PR status probe
    fs.writeFileSync(path.join(repoDir, 'feature.ts'), 'export const x = 1;\n', 'utf8');
    await runGit(repoDir, ['add', 'feature.ts']);
    const msgRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/commit-message`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ staged: true }),
    });
    expect(msgRes.status).toBe(200);
    const msgJson = (await msgRes.json()) as { message: string; staged: boolean; filesChanged: number };
    expect(msgJson.message).toBe('feat: add feature.ts');
    expect(msgJson.staged).toBe(true);
    expect(msgJson.filesChanged).toBe(1);

    const prRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/pr`, { headers });
    expect(prRes.status).toBe(200);
    const prJson = (await prRes.json()) as GitPrStatusResponse;
    expect(prJson.pr).toBeNull();
  });
});
