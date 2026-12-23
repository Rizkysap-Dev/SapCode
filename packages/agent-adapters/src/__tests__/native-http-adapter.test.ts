import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { EventEnvelopeV1, NativeProviderConfig } from '@sapcode/contracts';
import { FailClosedUnavailableVault, InMemoryTestVault } from '@sapcode/security';
import { NativeHttpModelAdapter } from '../native-http-adapter.js';
import type { NativeMcpToolBridge } from '../native-tools.js';

const openServers: http.Server[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startMockServer(
  handler: http.RequestListener,
): Promise<{ readonly url: string; readonly server: http.Server }> {
  const server = http.createServer(handler);
  openServers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${addr.port}`, server };
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop();
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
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

function makeConfig(overrides: Partial<NativeProviderConfig> = {}): NativeProviderConfig {
  const now = new Date().toISOString();
  return {
    id: 'test-native',
    displayName: 'Test Native Provider',
    kind: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5-coder:7b',
    enabled: true,
    timeoutMs: 15_000,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('NativeHttpModelAdapter', () => {
  it('streams OpenAI-compatible SSE responses, sends bearer token from vault, and preserves multi-turn history', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const capturedAuthHeaders: Array<string | undefined> = [];

    const mock = await startMockServer((req, res) => {
      if (req.url === '/v1/models' && req.method === 'GET') {
        capturedAuthHeaders.push(req.headers.authorization);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'qwen2.5-coder:7b' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        capturedAuthHeaders.push(req.headers.authorization);
        let raw = '';
        req.on('data', (chunk) => {
          raw += chunk.toString('utf8');
        });
        req.on('end', () => {
          capturedBodies.push(JSON.parse(raw) as Record<string, unknown>);
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache',
          });
          res.write('data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n');
          res.write('data: {"choices":[{"delta":{"content":"SapCode"}}]}\n\n');
          res.write('data: [DONE]\n\n');
          res.end();
        });
        return;
      }
      res.writeHead(404).end();
    });

    const vault = new InMemoryTestVault();
    await vault.setSecret('local_token', 'sk-test-1234567890abcdef');

    const adapter = new NativeHttpModelAdapter({
      config: makeConfig({
        id: 'ollama-test',
        baseUrl: `${mock.url}/v1`,
        apiKeyRef: 'vault:local_token',
      }),
      vault,
    });

    const health = await adapter.healthCheck();
    expect(health.status).toBe('ready');
    expect(capturedAuthHeaders[0]).toBe('Bearer sk-test-1234567890abcdef');

    await adapter.createSession({
      sessionId: 'sess_native_1',
      cwd: process.cwd(),
      policyProfile: 'balanced',
    });

    const turn1Events: EventEnvelopeV1[] = [];
    await adapter.sendMessage('sess_native_1', 'First prompt', (ev) => {
      turn1Events.push(ev);
    });

    expect(turn1Events.map((e) => e.type)).toEqual([
      'message.delta',
      'message.delta',
      'message.completed',
    ]);
    expect(turn1Events[2]?.payload.text).toBe('Hello SapCode');

    const turn2Events: EventEnvelopeV1[] = [];
    await adapter.sendMessage('sess_native_1', 'Follow up', (ev) => {
      turn2Events.push(ev);
    });

    const secondBody = capturedBodies[1];
    expect(secondBody?.messages).toEqual([
      { role: 'user', content: 'First prompt' },
      { role: 'assistant', content: 'Hello SapCode' },
      { role: 'user', content: 'Follow up' },
    ]);
  });

  it('supports Anthropic Messages API headers and SSE deltas', async () => {
    let seenApiKey: string | undefined;
    let seenVersion: string | undefined;

    const mock = await startMockServer((req, res) => {
      seenApiKey = req.headers['x-api-key'] as string | undefined;
      seenVersion = req.headers['anthropic-version'] as string | undefined;
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'claude-sonnet-4-20250514' }] }));
        return;
      }
      if (req.url === '/v1/messages' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Anthropic "}}\n\n',
        );
        res.write(
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ready"}}\n\n',
        );
        res.write('event: message_stop\ndata: {"type":"message_stop"}\n\n');
        res.end();
        return;
      }
      res.writeHead(404).end();
    });

    const vault = new InMemoryTestVault();
    await vault.setSecret('anthropic_api_key', 'sk-ant-secret-999999');

    const adapter = new NativeHttpModelAdapter({
      config: makeConfig({
        id: 'anthropic-native',
        kind: 'anthropic-api',
        baseUrl: mock.url,
        defaultModel: 'claude-sonnet-4-20250514',
        apiKeyRef: 'vault:anthropic_api_key',
      }),
      vault,
    });

    const health = await adapter.healthCheck();
    expect(health.status).toBe('ready');
    expect(seenApiKey).toBe('sk-ant-secret-999999');
    expect(seenVersion).toBe('2023-06-01');

    await adapter.createSession({
      sessionId: 'sess_anth_1',
      cwd: process.cwd(),
      policyProfile: 'strict',
    });

    const events: EventEnvelopeV1[] = [];
    await adapter.sendMessage('sess_anth_1', 'Hi Claude', (ev) => events.push(ev));
    expect(events[events.length - 1]?.type).toBe('message.completed');
    expect(events[events.length - 1]?.payload.text).toBe('Anthropic ready');
  });

  it('fails closed when keychain secret is missing or vault is unavailable and redacts leaked tokens in errors', async () => {
    const emptyVault = new InMemoryTestVault();
    const adapterMissingKey = new NativeHttpModelAdapter({
      config: makeConfig({
        apiKeyRef: 'vault:missing_key',
      }),
      vault: emptyVault,
    });

    const authRequiredHealth = await adapterMissingKey.healthCheck();
    expect(authRequiredHealth.status).toBe('auth_required');
    expect(authRequiredHealth.diagnostic).toContain('vault:missing_key');

    await adapterMissingKey.createSession({
      sessionId: 'sess_missing',
      cwd: process.cwd(),
      policyProfile: 'balanced',
    });
    await expect(
      adapterMissingKey.sendMessage('sess_missing', 'ping', () => {}),
    ).rejects.toThrow(/missing_key/);

    const failClosedAdapter = new NativeHttpModelAdapter({
      config: makeConfig({
        apiKeyRef: 'vault:any_key',
      }),
      vault: new FailClosedUnavailableVault('linux'),
    });
    const unavailableHealth = await failClosedAdapter.healthCheck();
    expect(unavailableHealth.status).toBe('error');

    const errorServer = await startMockServer((_req, res) => {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('Upstream error using token sk-proj-topsecretvalue123456789');
    });
    const errAdapter = new NativeHttpModelAdapter({
      config: makeConfig({ baseUrl: `${errorServer.url}/v1` }),
      vault: emptyVault,
    });
    await errAdapter.createSession({
      sessionId: 'sess_err',
      cwd: process.cwd(),
      policyProfile: 'balanced',
    });
    await expect(
      errAdapter.sendMessage('sess_err', 'ping', () => {}),
    ).rejects.not.toThrow(/sk-proj-topsecretvalue123456789/);
  });

  it('cancels an in-flight streaming request cleanly', async () => {
    const slowServer = await startMockServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
    });

    const adapter = new NativeHttpModelAdapter({
      config: makeConfig({ baseUrl: `${slowServer.url}/v1` }),
      vault: new InMemoryTestVault(),
    });
    await adapter.createSession({
      sessionId: 'sess_cancel',
      cwd: process.cwd(),
      policyProfile: 'balanced',
    });

    const events: EventEnvelopeV1[] = [];
    const sendPromise = adapter.sendMessage('sess_cancel', 'slow', (ev) => {
      events.push(ev);
      if (ev.type === 'message.delta') {
        void adapter.cancel('sess_cancel');
      }
    });

    await expect(sendPromise).resolves.toBeUndefined();
    expect(events.some((e) => e.type === 'message.delta')).toBe(true);
  });

  it('executes OpenAI multi-step read_file -> write_file tool calls with structured approval gating', async () => {
    const workspace = makeTempDir('sapcode-tool-oai-');
    fs.writeFileSync(path.join(workspace, 'seed.txt'), 'secret=sk-live-abcdef1234567890\nalpha', 'utf8');

    const seenRequests: Array<Record<string, unknown>> = [];
    const mock = await startMockServer((req, res) => {
      let raw = '';
      req.on('data', (c) => {
        raw += c.toString('utf8');
      });
      req.on('end', () => {
        const body = JSON.parse(raw) as Record<string, unknown>;
        seenRequests.push(body);
        res.writeHead(200, { 'content-type': 'text/event-stream' });

        if (seenRequests.length === 1) {
          res.write(
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_r1","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":\\""}}]}}]}\n\n',
          );
          res.write(
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"seed.txt\\"}"}}]}}]}\n\n',
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        if (seenRequests.length === 2) {
          res.write(
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_w1","type":"function","function":{"name":"write_file","arguments":"{\\"path\\":\\"out/result.txt\\",\\"content\\":\\"created by agent\\"}"}}]}}]}\n\n',
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        res.write('data: {"choices":[{"delta":{"content":"Done writing file"}}]}\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });

    const adapter = new NativeHttpModelAdapter({
      config: makeConfig({ baseUrl: `${mock.url}/v1` }),
      vault: new InMemoryTestVault(),
    });
    expect(adapter.discoverCapabilities().structuredApprovals).toBe(true);

    await adapter.createSession({
      sessionId: 'sess_tool_oai',
      cwd: workspace,
      policyProfile: 'balanced',
    });

    const events: EventEnvelopeV1[] = [];
    await adapter.sendMessage('sess_tool_oai', 'Read seed and write out/result.txt', (ev) => {
      events.push(ev);
      if (ev.type === 'approval.requested') {
        const approvalId = String(ev.payload.approvalId);
        const actionDigest = String(ev.payload.actionDigest);
        void adapter.respondToApproval('sess_tool_oai', {
          approvalId,
          actionDigest,
          decision: 'allow',
          decidedBy: 'user',
        });
      }
    });

    expect(seenRequests).toHaveLength(3);
    const messagesInTurn2 = seenRequests[1]?.messages as Array<{ role: string; content?: string }>;
    const toolReadMsg = messagesInTurn2.find((m) => m.role === 'tool');
    expect(toolReadMsg?.content).not.toContain('sk-live-abcdef1234567890');
    expect(fs.readFileSync(path.join(workspace, 'out/result.txt'), 'utf8')).toBe('created by agent');
    expect(events.some((e) => e.type === 'approval.requested')).toBe(true);
    expect(events.filter((e) => e.type === 'tool.completed')).toHaveLength(2);
    expect(events.at(-1)?.payload.text).toBe('Done writing file');
  });

  it('blocks write_file on user deny or strict policy profile', async () => {
    const workspace = makeTempDir('sapcode-tool-deny-');
    let reqCount = 0;

    const mock = await startMockServer((_req, res) => {
      reqCount += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      if (reqCount === 1 || reqCount === 3) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: `call_deny_${reqCount}`,
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({ path: 'blocked.txt', content: 'nope' }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'Write aborted' } }],
        }),
      );
    });

    const adapter = new NativeHttpModelAdapter({
      config: makeConfig({ baseUrl: `${mock.url}/v1` }),
      vault: new InMemoryTestVault(),
    });

    // Case 1: Balanced + User Deny
    await adapter.createSession({
      sessionId: 'sess_deny_user',
      cwd: workspace,
      policyProfile: 'balanced',
    });
    const denyEvents: EventEnvelopeV1[] = [];
    await adapter.sendMessage('sess_deny_user', 'Write file', (ev) => {
      denyEvents.push(ev);
      if (ev.type === 'approval.requested') {
        void adapter.respondToApproval('sess_deny_user', {
          approvalId: String(ev.payload.approvalId),
          actionDigest: String(ev.payload.actionDigest),
          decision: 'deny',
          decidedBy: 'user',
        });
      }
    });
    expect(fs.existsSync(path.join(workspace, 'blocked.txt'))).toBe(false);
    expect(denyEvents.some((e) => e.type === 'tool.completed' && e.payload.deniedByUser === true)).toBe(true);

    // Case 2: Strict profile automatic deny
    await adapter.createSession({
      sessionId: 'sess_deny_strict',
      cwd: workspace,
      policyProfile: 'strict',
    });
    const strictEvents: EventEnvelopeV1[] = [];
    await adapter.sendMessage('sess_deny_strict', 'Write file', (ev) => strictEvents.push(ev));
    expect(fs.existsSync(path.join(workspace, 'blocked.txt'))).toBe(false);
    expect(
      strictEvents.some((e) => e.type === 'tool.completed' && e.payload.deniedByPolicy === true),
    ).toBe(true);
  });

  it('streams Anthropic tool_use blocks (patch_file), runs sandboxed commands, blocks path traversal, and calls MCP bridge', async () => {
    const workspace = makeTempDir('sapcode-tool-anth-');
    fs.writeFileSync(path.join(workspace, 'app.ts'), 'export const mode = "dev";\n', 'utf8');

    const mcpCalls: Array<{ toolName: string; args: Record<string, unknown> }> = [];
    const mockBridge: NativeMcpToolBridge = {
      async listTools() {
        return [
          {
            name: 'mcp__docs__lookup',
            serverId: 'srv_1',
            toolName: 'lookup',
            description: 'Lookup docs via MCP',
            parameters: { type: 'object', properties: { topic: { type: 'string' } } },
            category: 'process.exec',
          },
        ];
      },
      async callTool(_projectId, _serverId, toolName, args) {
        mcpCalls.push({ toolName, args });
        return { doc: `Notes for ${String(args.topic)}` };
      },
    };

    const capturedBodies: Array<Record<string, unknown>> = [];
    const mock = await startMockServer((req, res) => {
      let raw = '';
      req.on('data', (c) => {
        raw += c.toString('utf8');
      });
      req.on('end', () => {
        const body = JSON.parse(raw) as Record<string, unknown>;
        capturedBodies.push(body);
        res.writeHead(200, { 'content-type': 'text/event-stream' });

        if (capturedBodies.length === 1) {
          res.write(
            'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"patch_file","input":{}}}\n\n',
          );
          res.write(
            'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"app.ts\\",\\"target\\":\\"dev\\",\\"replacement\\":\\"prod\\"}"}}\n\n',
          );
          res.write(
            'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_2","name":"run_command","input":{}}}\n\n',
          );
          res.write(
            `event: content_block_delta\ndata: ${JSON.stringify({
              type: 'content_block_delta',
              index: 1,
              delta: {
                type: 'input_json_delta',
                partial_json: JSON.stringify({
                  command: process.execPath,
                  args: ['-e', 'console.log("sapcode-cmd-ok")'],
                }),
              },
            })}\n\n`,
          );
          res.write(
            'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_3","name":"write_file","input":{}}}\n\n',
          );
          res.write(
            'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"../escape.txt\\",\\"content\\":\\"bad\\"}"}}\n\n',
          );
          res.write(
            'event: content_block_start\ndata: {"type":"content_block_start","index":3,"content_block":{"type":"tool_use","id":"toolu_4","name":"mcp__docs__lookup","input":{}}}\n\n',
          );
          res.write(
            'event: content_block_delta\ndata: {"type":"content_block_delta","index":3,"delta":{"type":"input_json_delta","partial_json":"{\\"topic\\":\\"sandbox\\"}"}}\n\n',
          );
          res.end();
          return;
        }

        res.write(
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"All tools executed"}}' +
            '\n\n',
        );
        res.end();
      });
    });

    const adapter = new NativeHttpModelAdapter({
      config: makeConfig({
        id: 'anth-tools',
        kind: 'anthropic-api',
        baseUrl: mock.url,
        defaultModel: 'claude-sonnet-4-20250514',
      }),
      vault: new InMemoryTestVault(),
      mcpBridge: mockBridge,
    });
    expect(adapter.discoverCapabilities().mcpSupport).toBe(true);

    await adapter.createSession({
      sessionId: 'sess_anth_tools',
      projectId: 'proj_1',
      cwd: workspace,
      policyProfile: 'trusted',
      isolationTier: process.platform === 'win32' ? 'protocol_gated' : 'os_sandboxed',
    });

    const events: EventEnvelopeV1[] = [];
    await adapter.sendMessage('sess_anth_tools', 'Patch app and check workspace', (ev) =>
      events.push(ev),
    );

    expect(fs.readFileSync(path.join(workspace, 'app.ts'), 'utf8')).toBe(
      'export const mode = "prod";\n',
    );
    expect(mcpCalls).toEqual([{ toolName: 'lookup', args: { topic: 'sandbox' } }]);

    const cmdCompleted = events.find(
      (e) => e.type === 'tool.completed' && e.payload.tool === 'run_command',
    );
    expect(cmdCompleted?.payload.ok).toBe(true);
    const traversalCompleted = events.find(
      (e) => e.type === 'tool.completed' && e.payload.tool === 'write_file',
    );
    expect(traversalCompleted?.payload.ok).toBe(false);
    expect(events.at(-1)?.payload.text).toBe('All tools executed');
  });

  it('retries transient HTTP 429 responses with backoff, hydrates initialHistory, and aborts in-flight run_command on cancel', async () => {
    const workspace = makeTempDir('sapcode-retry-cancel-');
    let attempts = 0;
    const seenMessages: Array<unknown> = [];

    const retryServer = await startMockServer((req, res) => {
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [{ id: 'zeta-model' }, { id: 'alpha-model' }],
            models: [{ name: 'ollama-qwen' }],
          }),
        );
        return;
      }
      let raw = '';
      req.on('data', (c) => {
        raw += c.toString('utf8');
      });
      req.on('end', () => {
        attempts += 1;
        seenMessages.push((JSON.parse(raw) as { messages?: unknown }).messages);
        if (attempts === 1) {
          res.writeHead(429, { 'retry-after': '0', 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'rate limited' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"Recovered after 429"}}]}\n\n');
        res.write('data: {"usage":{"prompt_tokens":42,"completion_tokens":11}}\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });

    const adapter = new NativeHttpModelAdapter({
      config: makeConfig({ baseUrl: `${retryServer.url}/v1` }),
      vault: new InMemoryTestVault(),
      maxRetries: 2,
      retryBaseDelayMs: 5,
    });

    expect(await adapter.listModels()).toEqual(['alpha-model', 'ollama-qwen', 'zeta-model']);

    await adapter.createSession({
      sessionId: 'sess_hydrate',
      cwd: workspace,
      policyProfile: 'balanced',
      initialHistory: [
        { role: 'user', content: 'Prior question' },
        { role: 'assistant', content: 'Prior answer' },
      ],
    });

    const events: EventEnvelopeV1[] = [];
    await adapter.sendMessage('sess_hydrate', 'New question', (ev) => events.push(ev));
    expect(attempts).toBe(2);
    expect(seenMessages[1]).toEqual([
      { role: 'user', content: 'Prior question' },
      { role: 'assistant', content: 'Prior answer' },
      { role: 'user', content: 'New question' },
    ]);
    const lastEv = events.at(-1);
    expect(lastEv?.payload.text).toBe('Recovered after 429');
    expect(lastEv?.payload.usage).toMatchObject({ inputTokens: 42, outputTokens: 11 });
    expect(
      (lastEv?.payload.usage as { latencyMs?: number } | undefined)?.latencyMs,
    ).toBeGreaterThanOrEqual(0);

    // Now verify cancel(sessionId) aborts an in-flight long-running run_command quickly
    const cmdServer = await startMockServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_long_cmd',
                    type: 'function',
                    function: {
                      name: 'run_command',
                      arguments: JSON.stringify({
                        command: process.execPath,
                        args: ['-e', 'setTimeout(() => {}, 15000)'],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
      );
    });

    const cancelAdapter = new NativeHttpModelAdapter({
      config: makeConfig({ baseUrl: `${cmdServer.url}/v1` }),
      vault: new InMemoryTestVault(),
    });
    await cancelAdapter.createSession({
      sessionId: 'sess_kill_cmd',
      cwd: workspace,
      policyProfile: 'trusted',
    });

    const startedAt = Date.now();
    const runPromise = cancelAdapter.sendMessage('sess_kill_cmd', 'Sleep long', (ev) => {
      if (ev.type === 'tool.started') {
        setTimeout(() => {
          void cancelAdapter.cancel('sess_kill_cmd');
        }, 40);
      }
    });
    await expect(runPromise).resolves.toBeUndefined();
    expect(Date.now() - startedAt).toBeLessThan(3000);
  });

  it('sends multimodal image attachments for OpenAI & Anthropic and compacts follow-up history', async () => {
    const workspace = makeTempDir('sapcode-vision-');
    const openAiRequests: Array<{ messages: unknown[] }> = [];
    const openAiServer = await startMockServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += String(chunk);
      });
      req.on('end', () => {
        openAiRequests.push(JSON.parse(body) as { messages: unknown[] });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'Saw image' } }],
          }),
        );
      });
    });

    const oaAdapter = new NativeHttpModelAdapter({
      config: makeConfig({ baseUrl: `${openAiServer.url}/v1` }),
      vault: new InMemoryTestVault(),
    });
    await oaAdapter.createSession({
      sessionId: 'sess_vision_oa',
      cwd: workspace,
      policyProfile: 'balanced',
    });
    await oaAdapter.sendMessage(
      'sess_vision_oa',
      'Inspect this screenshot',
      () => undefined,
      {
        attachments: [
          {
            name: 'shot.png',
            mimeType: 'image/png',
            dataBase64: 'iVBORw0KGgo=',
          },
        ],
      },
    );
    expect(openAiRequests[0]?.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Inspect this screenshot' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
        ],
      },
    ]);

    // Follow-up turn must keep compact reference instead of re-sending base64
    await oaAdapter.sendMessage('sess_vision_oa', 'What changed?', () => undefined);
    expect(openAiRequests[1]?.messages[0]).toEqual({
      role: 'user',
      content: 'Inspect this screenshot\n[Attached images: shot.png]',
    });

    const anthropicRequests: Array<{ messages: unknown[] }> = [];
    const anthropicServer = await startMockServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += String(chunk);
      });
      req.on('end', () => {
        anthropicRequests.push(JSON.parse(body) as { messages: unknown[] });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            type: 'message',
            content: [{ type: 'text', text: 'Anthropic saw image' }],
          }),
        );
      });
    });

    const antAdapter = new NativeHttpModelAdapter({
      config: makeConfig({
        id: 'anthropic-vision',
        kind: 'anthropic-api',
        baseUrl: anthropicServer.url,
        defaultModel: 'claude-sonnet-4-5',
      }),
      vault: new InMemoryTestVault(),
    });
    await antAdapter.createSession({
      sessionId: 'sess_vision_ant',
      cwd: workspace,
      policyProfile: 'balanced',
    });
    await antAdapter.sendMessage(
      'sess_vision_ant',
      'Analyze diagram',
      () => undefined,
      {
        attachments: [
          {
            name: 'diagram.webp',
            mimeType: 'image/webp',
            dataBase64: 'UklGRg==',
          },
        ],
      },
    );
    expect(anthropicRequests[0]?.messages).toEqual([
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/webp', data: 'UklGRg==' },
          },
          { type: 'text', text: 'Analyze diagram' },
        ],
      },
    ]);
  });
});
