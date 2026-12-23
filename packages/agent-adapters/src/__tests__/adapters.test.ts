import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { EventEnvelopeV1 } from '@sapcode/contracts';
import {
  AntigravityAcpAdapter,
  ClaudeCodeCliAdapter,
  CodexAppServerAdapter,
  parseAgyModelsOutput,
  parseAgyUsageJson,
  parseClaudeAuthStatus,
  parseClaudeStreamLine,
  parseCodexLoginStatus,
  parseCodexModelList,
  parseCodexRateLimits,
  StrictAcpAdapter,
} from '../index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      } catch {
        // Ignore transient Windows handle release delay on temp directories
      }
    }
  }
});

describe('@sapcode/agent-adapters', () => {
  it('parses Claude stream-json events and redacts secrets', () => {
    const ev = parseClaudeStreamLine(
      JSON.stringify({ type: 'assistant', text: 'Key sk-secretkey1234567890abcdef' }),
      { sessionId: 's1', runId: 'r1', correlationId: 'c1', seq: 1 },
    );
    expect(ev?.type).toBe('message.delta');
    expect(ev?.payload.text).toBe('Key [REDACTED]');

    const nested = parseClaudeStreamLine(
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'Nested sk-secretkey1234567890abcdef' }] },
      }),
      { sessionId: 's1', runId: 'r1', correlationId: 'c1', seq: 2 },
    );
    expect(nested?.type).toBe('message.delta');
    expect(nested?.payload.text).toBe('Nested [REDACTED]');

    expect(
      parseClaudeStreamLine(
        JSON.stringify({ type: 'system', subtype: 'init' }),
        { sessionId: 's1', runId: 'r1', correlationId: 'c1', seq: 3 },
      ),
    ).toBeNull();

    const done = parseClaudeStreamLine(
      JSON.stringify({ type: 'result', is_error: false, result: 'Done!', duration_ms: 42 }),
      { sessionId: 's1', runId: 'r1', correlationId: 'c1', seq: 4 },
    );
    expect(done?.type).toBe('message.completed');
    expect(done?.payload.text).toBe('Done!');
  });

  it('drives full ACP stdio lifecycle with tamper-resistant approval round-trip', async () => {
    const dir = makeTempDir('sapcode-acp-fake-');
    const fakeServerPath = path.join(dir, 'fake-acp.mjs');
    fs.writeFileSync(
      fakeServerPath,
      `
      let buf = '';
      process.stdin.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const lines = buf.split('\\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const msg = JSON.parse(line);
          if (msg.method === 'initialize') {
            process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\\n');
          } else if (msg.method === 'session/new') {
            process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp_ses_1' } }) + '\\n');
          } else if (msg.method === 'session/prompt') {
            process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { text: 'Need permission' } }) + '\\n');
            process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'session/request_permission', params: { tool: 'write_file', path: 'a.ts' } }) + '\\n');
            global.__promptId = msg.id;
          } else if (msg.id === 99 && msg.result) {
            process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: global.__promptId, result: { stopReason: 'end_turn', approved: msg.result.outcome.outcome } }) + '\\n');
          }
        }
      });
      `,
    );

    const acp = new StrictAcpAdapter({
      runtimeId: 'fake-acp',
      displayName: 'Fake ACP',
      command: process.execPath,
      args: [fakeServerPath],
      healthArgs: ['--version'],
    });

    const health = await acp.healthCheck();
    expect(health.status).toBe('ready');

    const handle = await acp.createSession({
      sessionId: 'ses_acp',
      cwd: dir,
      policyProfile: 'balanced',
    });
    expect(handle.providerSessionId).toBe('acp_ses_1');

    const seen: EventEnvelopeV1[] = [];
    let tamperedRejected = false;

    await acp.sendMessage('ses_acp', 'Edit a.ts', (ev) => {
      seen.push(ev);
      if (ev.type === 'approval.requested') {
        const approvalId = String(ev.payload.approvalId);
        const digest = String(ev.payload.actionDigest);
        void acp
          .respondToApproval('ses_acp', {
            approvalId,
            actionDigest: '0'.repeat(64),
            decision: 'allow',
            decidedBy: 'user',
          })
          .catch(() => {
            tamperedRejected = true;
            void acp.respondToApproval('ses_acp', {
              approvalId,
              actionDigest: digest,
              decision: 'allow',
              decidedBy: 'user',
            });
          });
      }
    });

    expect(tamperedRejected).toBe(true);
    expect(seen.map((e) => e.type)).toEqual([
      'message.delta',
      'approval.requested',
      'approval.resolved',
      'message.completed',
    ]);
    await acp.dispose('ses_acp');
  });

  it('probes Codex and Claude Code cleanly and reports missing_binary when absent', async () => {
    const missingCodex = new CodexAppServerAdapter({ command: 'nonexistent-codex-bin-xyz' });
    expect((await missingCodex.healthCheck()).status).toBe('missing_binary');

    const missingClaude = new ClaudeCodeCliAdapter({ command: 'nonexistent-claude-bin-xyz' });
    expect((await missingClaude.healthCheck()).status).toBe('missing_binary');

    // Also run passive real probes against locally installed codex/claude if present
    const realCodex = new CodexAppServerAdapter();
    const codexHealth = await realCodex.healthCheck();
    if (codexHealth.status === 'ready') {
      const init = await realCodex.probeInitialize(os.tmpdir(), 8_000);
      expect(init.ok).toBe(true);
    }

    const realClaude = new ClaudeCodeCliAdapter();
    const claudeHealth = await realClaude.healthCheck();
    expect(['ready', 'auth_required', 'missing_binary', 'binary_crashed', 'error']).toContain(
      claudeHealth.status,
    );
  });

  it('drives CodexAppServerAdapter initialize -> initialized -> thread/start -> turn/start -> turn/completed lifecycle', async () => {
    const dir = makeTempDir('sapcode-codex-fake-');
    const fakeJs = path.join(dir, 'fake-codex.mjs');
    const runnerPath = process.platform === 'win32' ? path.join(dir, 'fake-codex.cmd') : fakeJs;
    fs.writeFileSync(
      fakeJs,
      `#!${process.execPath}
let buf = '';
let sawInitialized = false;
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  const lines = buf.split('\\n');
  buf = lines.pop() || '';
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'codex/fake' } }) + '\\n');
    } else if (msg.method === 'initialized') {
      sawInitialized = true;
    } else if (msg.method === 'thread/start') {
      if (!sawInitialized) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Not initialized' } }) + '\\n');
      } else {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_fake_1' } } }) + '\\n');
      }
    } else if (msg.method === 'turn/start') {
      if (msg.params?.threadId !== 'thr_fake_1' || msg.params?.input?.[0]?.type !== 'text') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'Invalid turn/start params' } }) + '\\n');
      } else {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'trn_1', status: 'inProgress' } } }) + '\\n');
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: 'Hello ', itemId: 'itm_1', threadId: 'thr_fake_1', turnId: 'trn_1' } }) + '\\n');
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'item/completed', params: { completedAtMs: Date.now(), threadId: 'thr_fake_1', turnId: 'trn_1', item: { id: 'itm_1', type: 'agentMessage', text: 'Hello Codex sk-secretkey1234567890abcdef' } } }) + '\\n');
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_fake_1', turn: { id: 'trn_1', status: 'completed' } } }) + '\\n');
      }
    }
  }
});
`,
      'utf8',
    );
    fs.chmodSync(fakeJs, 0o755);
    if (process.platform === 'win32') {
      fs.writeFileSync(runnerPath, `@echo off\r\n"${process.execPath}" "${fakeJs}" %*\r\n`, 'utf8');
    }

    const codex = new CodexAppServerAdapter({ command: runnerPath });
    const handle = await codex.createSession({
      sessionId: 'ses_codex_fake',
      cwd: dir,
      policyProfile: 'balanced',
    });
    expect(handle.providerSessionId).toBe('thr_fake_1');

    const events: EventEnvelopeV1[] = [];
    await codex.sendMessage('ses_codex_fake', 'Say hi', (ev) => events.push(ev));

    expect(events.map((e) => e.type)).toEqual(['message.delta', 'message.completed']);
    expect(events[0]?.payload.delta).toBe('Hello ');
    expect(events[1]?.payload.text).toBe('Hello Codex [REDACTED]');

    await codex.dispose('ses_codex_fake');
  });

  it('parses Antigravity models & usage JSON cleanly', () => {
    const models = parseAgyModelsOutput(
      `Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\n`,
    );
    expect(models).toEqual([
      { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)', isDefault: true },
      { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
    ]);

    const usage = parseAgyUsageJson(
      JSON.stringify({
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [
                  {
                    id: 'gemini-5h',
                    window: '5h',
                    remaining_fraction: 0.44,
                    reset_time: '2026-12-10T18:21:14Z',
                  },
                ],
              },
            ],
          },
        },
      }),
    );
    expect(usage.ok).toBe(true);
    expect(usage.windows).toEqual([
      {
        id: 'gemini-5h',
        label: 'Gemini Models · 5-hour',
        usedPercent: 56,
        resetsAt: '2026-12-10T18:21:14.000Z',
      },
    ]);
  });

  it('parses Codex & Claude subscription auth status, models, and rate limits cleanly', () => {
    expect(parseCodexLoginStatus('Logged in using ChatGPT\n', '', 0)).toMatchObject({
      status: 'authenticated',
      method: 'chatgpt',
      plan: 'ChatGPT Subscription',
    });
    expect(parseCodexLoginStatus('Not logged in', '', 1)).toMatchObject({
      status: 'unauthenticated',
      loginCommand: ['codex', 'login'],
    });
    expect(
      parseCodexRateLimits({
        rateLimitsByLimitId: {
          codex: {
            primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1796900000 },
            secondary: { usedPercent: 10, windowDurationMins: 10080 },
          },
        },
      }),
    ).toEqual([
      {
        id: 'primary',
        label: 'Codex · Session',
        usedPercent: 25,
        resetsAt: new Date(1796900000 * 1000).toISOString(),
      },
      {
        id: 'secondary',
        label: 'Codex · Weekly',
        usedPercent: 10,
      },
    ]);
    expect(
      parseCodexModelList({
        data: [
          {
            id: 'gpt-5.3-codex',
            displayName: 'GPT-5.3 Codex',
            isDefault: true,
            supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'xhigh' }],
          },
        ],
      }),
    ).toEqual([
      {
        id: 'gpt-5.3-codex',
        name: 'GPT-5.3 Codex',
        isDefault: true,
        efforts: ['low', 'xhigh'],
      },
    ]);

    expect(
      parseClaudeAuthStatus(
        JSON.stringify({ loggedIn: true, authMethod: 'claudeai', email: 'dev@example.com' }),
        0,
        false,
      ),
    ).toMatchObject({
      status: 'authenticated',
      method: 'claudeai',
      plan: 'Claude Pro / Max Subscription',
      accountLabel: 'dev@example.com',
    });
    expect(parseClaudeAuthStatus(JSON.stringify({ loggedIn: false }), 0, false)).toMatchObject({
      status: 'unauthenticated',
      loginCommand: ['claude', 'auth', 'login'],
    });
  });

  it('drives AntigravityAcpAdapter and Claude bidirectional stream-json approvals cleanly', async () => {
    const dir = makeTempDir('sapcode-agy-claude-fake-');
    const fakeAgy = path.join(dir, 'fake-agy.mjs');
    fs.writeFileSync(
      fakeAgy,
      `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === '--version') {
  process.stdout.write('agy 1.8.0\\n');
  process.exit(0);
}
if (args[0] === 'usage') {
  process.stdout.write(JSON.stringify({
    status: 'SUCCESS',
    command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'g5h', window: '5h', remaining_fraction: 0.8 }] }] } }
  }) + '\\n');
  process.exit(0);
}
if (args[0] === 'models') {
  process.stdout.write('gemini-4-neon-high\\tGemini 4 Neon (High)\\n');
  process.exit(0);
}
`,
      'utf8',
    );
    fs.chmodSync(fakeAgy, 0o755);
    const agyCmd = process.platform === 'win32' ? path.join(dir, 'fake-agy.cmd') : fakeAgy;
    if (process.platform === 'win32') {
      fs.writeFileSync(agyCmd, `@echo off\r\n"${process.execPath}" "${fakeAgy}" %*\r\n`, 'utf8');
    }

    const agy = new AntigravityAcpAdapter({ command: agyCmd, probeUsageInHealth: true });
    const agyHealth = await agy.healthCheck();
    expect(agyHealth.status).toBe('ready');
    expect(agyHealth.auth?.status).toBe('authenticated');
    expect(agyHealth.usageWindows?.[0]?.usedPercent).toBe(20);
    expect(await agy.listModelOptions()).toEqual([
      { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)', isDefault: true },
    ]);

    const fakeClaude = path.join(dir, 'fake-claude.mjs');
    fs.writeFileSync(
      fakeClaude,
      `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === '--version') {
  process.stdout.write('2.1.310 (Claude Code)\\n');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  process.stdout.write(JSON.stringify({ loggedIn: false, authMethod: 'none' }) + '\\n');
  process.exit(0);
}
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  const lines = buf.split('\\n');
  buf = lines.pop() || '';
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.type === 'user') {
      process.stdout.write(JSON.stringify({
        type: 'control_request',
        request_id: 'req_1',
        request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } }
      }) + '\\n');
    } else if (msg.type === 'control_response') {
      const behavior = msg.response?.response?.behavior;
      process.stdout.write(JSON.stringify({
        type: 'result',
        is_error: false,
        session_id: 'cl_ses_9',
        result: 'Approved:' + behavior
      }) + '\\n');
    }
  }
});
`,
      'utf8',
    );
    fs.chmodSync(fakeClaude, 0o755);
    const claudeCmd = process.platform === 'win32' ? path.join(dir, 'fake-claude.cmd') : fakeClaude;
    if (process.platform === 'win32') {
      fs.writeFileSync(claudeCmd, `@echo off\r\n"${process.execPath}" "${fakeClaude}" %*\r\n`, 'utf8');
    }

    const claude = new ClaudeCodeCliAdapter({ command: claudeCmd });
    const clHealth = await claude.healthCheck();
    expect(clHealth.status).toBe('auth_required');
    expect(clHealth.auth?.loginCommand).toEqual([claudeCmd, 'auth', 'login']);

    await claude.createSession({
      sessionId: 'ses_claude_ctrl',
      cwd: dir,
      policyProfile: 'balanced',
    });
    const clEvents: EventEnvelopeV1[] = [];
    await claude.sendMessage('ses_claude_ctrl', 'List files', (ev) => {
      clEvents.push(ev);
      if (ev.type === 'approval.requested') {
        void claude.respondToApproval('ses_claude_ctrl', {
          approvalId: String(ev.payload.approvalId),
          actionDigest: String(ev.payload.actionDigest),
          decision: 'allow',
          decidedBy: 'user',
        });
      }
    });
    expect(clEvents.map((e) => e.type)).toEqual([
      'approval.requested',
      'approval.resolved',
      'message.completed',
    ]);
    expect(clEvents[2]?.payload.text).toBe('Approved:allow');
    await claude.dispose('ses_claude_ctrl');
  });
});
