import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { EventEnvelopeV1, NativeProviderConfig } from '@sapcode/contracts';
import { FailClosedUnavailableVault, InMemoryTestVault } from '@sapcode/security';
import { NativeHttpModelAdapter } from '../native-http-adapter.js';

const openServers: http.Server[] = [];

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
});
