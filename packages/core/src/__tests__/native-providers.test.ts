import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runGit } from '@sapcode/git';
import { FailClosedUnavailableVault, InMemoryTestVault } from '@sapcode/security';
import { startCoreServer, type CoreServerHandle } from '../index.js';

const cleanupPaths: string[] = [];
const activeServers: CoreServerHandle[] = [];
const mockHttpServers: http.Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupPaths.push(dir);
  return dir;
}

async function startMockProviderServer(): Promise<string> {
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/models' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'llama3.2' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"Native "}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"model reply"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(404).end();
  });
  mockHttpServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}/v1`;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) await srv.close();
  }
  while (mockHttpServers.length > 0) {
    const mock = mockHttpServers.pop();
    if (mock) await new Promise<void>((resolve) => mock.close(() => resolve()));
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

describe('@sapcode/core AGT-05 Native Providers & OS Keychain Vault API', () => {
  it('manages vault secrets, CRUDs native providers, runs turns via SessionRunner, and persists across restarts', async () => {
    const dir = makeTempDir('sapcode-native-prov-');
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    const dbPath = path.join(dir, 'core.sqlite');
    const mockBaseUrl = await startMockProviderServer();
    const vault = new InMemoryTestVault();

    const srv = await startCoreServer({ dbPath, port: 0, vault });
    activeServers.push(srv);
    const headers = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    const secretValue = 'sk-native-secret-value-123456';
    const putSecret = await fetch(`${srv.baseUrl}/v1/vault/secrets`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ key: 'local_llm_key', secret: secretValue }),
    });
    expect(putSecret.status).toBe(200);
    const putJson = (await putSecret.json()) as { ok: boolean; ref: string };
    expect(putJson).toMatchObject({ ok: true, ref: 'vault:local_llm_key' });

    const vaultStatus = await fetch(`${srv.baseUrl}/v1/vault/secrets`, { headers });
    expect(vaultStatus.status).toBe(200);
    const vaultText = await vaultStatus.text();
    expect(vaultText).not.toContain(secretValue);
    expect(JSON.parse(vaultText)).toMatchObject({
      available: true,
      keys: ['local_llm_key'],
    });

    // Reject colliding with built-in runtime ID
    const clashRes = await fetch(`${srv.baseUrl}/v1/providers/native`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: 'codex',
        displayName: 'Duplicate Codex',
        kind: 'openai-compatible',
        baseUrl: mockBaseUrl,
        defaultModel: 'gpt-4.1',
      }),
    });
    expect(clashRes.status).toBe(409);

    // Create native provider
    const createRes = await fetch(`${srv.baseUrl}/v1/providers/native`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: 'ollama-local',
        displayName: 'Ollama Local',
        kind: 'openai-compatible',
        baseUrl: mockBaseUrl,
        defaultModel: 'llama3.2',
        apiKeyRef: 'vault:local_llm_key',
      }),
    });
    expect(createRes.status).toBe(201);

    const agentsRes = await fetch(`${srv.baseUrl}/v1/agents`, { headers });
    const agents = (await agentsRes.json()) as Array<{
      runtimeId: string;
      protocol: string;
      health: { status: string };
    }>;
    const registered = agents.find((a) => a.runtimeId === 'ollama-local');
    expect(registered?.protocol).toBe('openai-compatible');
    expect(registered?.health.status).toBe('ready');

    // Run a turn end-to-end through SessionRunner
    const projectRes = await fetch(`${srv.baseUrl}/v1/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Native Project', rootPath: repoDir }),
    });
    const project = (await projectRes.json()) as { id: string };

    const sessRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'Native Turn', runtimeId: 'ollama-local' }),
    });
    expect(sessRes.status).toBe(201);
    const session = (await sessRes.json()) as { id: string };

    const turnRes = await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Say hello' }),
    });
    expect(turnRes.status).toBe(202);
    await srv.sessionRunner.waitForSessionTurn(session.id);

    const eventsRes = await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/events`, { headers });
    const events = (await eventsRes.json()) as Array<{ type: string; payload: { text?: string } }>;
    const completed = events.filter((e) => e.type === 'message.completed').at(-1);
    expect(completed?.payload.text).toBe('Native model reply');

    // Restart server against same db & vault -> provider stays registered
    await srv.close();
    activeServers.pop();

    const restarted = await startCoreServer({ dbPath, port: 0, vault });
    activeServers.push(restarted);
    const restartedHeaders = { authorization: `Bearer ${restarted.token}` };
    const agentsAfterRestart = (await (
      await fetch(`${restarted.baseUrl}/v1/agents`, { headers: restartedHeaders })
    ).json()) as Array<{ runtimeId: string }>;
    expect(agentsAfterRestart.some((a) => a.runtimeId === 'ollama-local')).toBe(true);

    // Patch & Delete provider
    const patchRes = await fetch(`${restarted.baseUrl}/v1/providers/native/ollama-local`, {
      method: 'PATCH',
      headers: { ...restartedHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ defaultModel: 'qwen2.5-coder:14b' }),
    });
    expect(patchRes.status).toBe(200);
    expect((await patchRes.json()) as { defaultModel: string }).toMatchObject({
      defaultModel: 'qwen2.5-coder:14b',
    });

    const delProvRes = await fetch(`${restarted.baseUrl}/v1/providers/native/ollama-local`, {
      method: 'DELETE',
      headers: restartedHeaders,
    });
    expect(delProvRes.status).toBe(200);

    const agentsAfterDelete = (await (
      await fetch(`${restarted.baseUrl}/v1/agents`, { headers: restartedHeaders })
    ).json()) as Array<{ runtimeId: string }>;
    expect(agentsAfterDelete.some((a) => a.runtimeId === 'ollama-local')).toBe(false);

    // Diagnostics never leaks raw vault secret
    const diagRes = await fetch(`${restarted.baseUrl}/v1/system/diagnostics`, {
      headers: restartedHeaders,
    });
    const diagText = await diagRes.text();
    expect(diagText).not.toContain(secretValue);
  });

  it('enforces owner-only boundaries on vault and native provider routes and fails closed when vault is unavailable', async () => {
    const dir = makeTempDir('sapcode-vault-owner-');
    const dbPath = path.join(dir, 'core.sqlite');
    const srv = await startCoreServer({
      dbPath,
      port: 0,
      vault: new FailClosedUnavailableVault('linux'),
    });
    activeServers.push(srv);
    const ownerHeaders = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    const vaultStatusRes = await fetch(`${srv.baseUrl}/v1/vault/secrets`, { headers: ownerHeaders });
    expect(vaultStatusRes.status).toBe(200);
    expect(await vaultStatusRes.json()).toMatchObject({
      backendName: 'unavailable-fail-closed',
      available: false,
    });

    const putUnavailable = await fetch(`${srv.baseUrl}/v1/vault/secrets`, {
      method: 'PUT',
      headers: ownerHeaders,
      body: JSON.stringify({ key: 'openai_key', secret: 'sk-test-should-fail-closed' }),
    });
    expect(putUnavailable.status).toBe(503);

    // Pair remote node and verify 403 OWNER_ONLY
    const tokenRes = await fetch(`${srv.baseUrl}/v1/nodes/pairing-token`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ ttlSeconds: 120 }),
    });
    const { pairingToken } = (await tokenRes.json()) as { pairingToken: string };
    const pairRes = await fetch(`${srv.baseUrl}/v1/nodes/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairingToken, name: 'Remote Node', platform: 'linux' }),
    });
    const { nodeToken } = (await pairRes.json()) as { nodeToken: string };
    const nodeHeaders = {
      authorization: `Bearer ${nodeToken}`,
      'content-type': 'application/json',
    };

    const nodeVaultRes = await fetch(`${srv.baseUrl}/v1/vault/secrets`, { headers: nodeHeaders });
    expect(nodeVaultRes.status).toBe(403);

    const nodeProvRes = await fetch(`${srv.baseUrl}/v1/providers/native`, { headers: nodeHeaders });
    expect(nodeProvRes.status).toBe(403);
  });

  it('executes balanced-profile write_file via Core SessionRunner with structured HTTP approval allow', async () => {
    const dir = makeTempDir('sapcode-native-approval-');
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    const dbPath = path.join(dir, 'core.sqlite');

    let turnCallCount = 0;
    const toolServer = http.createServer((req, res) => {
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'coder-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        turnCallCount += 1;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        if (turnCallCount === 1) {
          res.write(
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_core_w","type":"function","function":{"name":"write_file","arguments":"{\\"path\\":\\"generated.ts\\",\\"content\\":\\"export const ok = true;\\"}"}}]}}]}\n\n',
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.write('data: {"choices":[{"delta":{"content":"Created generated.ts"}}]}\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(404).end();
    });
    mockHttpServers.push(toolServer);
    await new Promise<void>((resolve) => toolServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = toolServer.address() as AddressInfo;

    const srv = await startCoreServer({ dbPath, port: 0, vault: new InMemoryTestVault() });
    activeServers.push(srv);
    const headers = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    const provRes = await fetch(`${srv.baseUrl}/v1/providers/native`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: 'local-coder',
        displayName: 'Local Coder',
        kind: 'openai-compatible',
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        defaultModel: 'coder-model',
      }),
    });
    expect(provRes.status).toBe(201);

    const projectRes = await fetch(`${srv.baseUrl}/v1/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Approval Repo', rootPath: repoDir }),
    });
    const project = (await projectRes.json()) as { id: string };

    const sessRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: 'Write File Approval Session',
        runtimeId: 'local-coder',
        policyProfile: 'balanced',
      }),
    });
    const session = (await sessRes.json()) as { id: string };

    const turnRes = await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: 'Create generated.ts', includeProjectContext: false }),
    });
    expect(turnRes.status).toBe(202);

    // Poll until approval.requested event appears
    let approvalPayload: { approvalId?: string; actionDigest?: string } | undefined;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !approvalPayload) {
      const evRes = await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/events`, { headers });
      const evs = (await evRes.json()) as Array<{ type: string; payload: { approvalId?: string; actionDigest?: string } }>;
      const reqEv = evs.find((e) => e.type === 'approval.requested');
      if (reqEv) {
        approvalPayload = reqEv.payload;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(approvalPayload?.approvalId).toBeTruthy();
    expect(fs.existsSync(path.join(repoDir, 'generated.ts'))).toBe(false);

    const approveRes = await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/approvals`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        approvalId: approvalPayload!.approvalId,
        actionDigest: approvalPayload!.actionDigest,
        decision: 'allow',
        decidedBy: 'user',
      }),
    });
    expect(approveRes.status).toBe(200);

    const finalSession = await srv.sessionRunner.waitForSessionTurn(session.id);
    expect(finalSession?.status).toBe('succeeded');
    expect(fs.readFileSync(path.join(repoDir, 'generated.ts'), 'utf8')).toBe('export const ok = true;');
  });

  it('hydrates prior session conversation history across Core restarts and injects vault MCP envRefs', async () => {
    const dir = makeTempDir('sapcode-sprint-a-core-');
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await runGit(repoDir, ['init', '-b', 'main']);
    await runGit(repoDir, ['config', 'core.autocrlf', 'false']);
    await runGit(repoDir, ['config', 'user.name', 'SapCode']);
    await runGit(repoDir, ['config', 'user.email', 'sapcode@local']);
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Repo\n', 'utf8');
    await runGit(repoDir, ['add', '.']);
    await runGit(repoDir, ['commit', '-m', 'init']);
    const dbPath = path.join(dir, 'core.sqlite');
    const vault = new InMemoryTestVault();
    await vault.setSecret('mcp_env_secret', 'sk-mcp-decrypted-token-888888');

    const fakeMcpScript = path.join(dir, 'env-mcp.mjs');
    fs.writeFileSync(
      fakeMcpScript,
      `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', serverInfo: { name: 'env-mcp' }, capabilities: {} } }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'check_env' }] } }) + '\\n');
  } else if (msg.method === 'tools/call') {
    const hasKey = process.env.API_KEY === 'sk-mcp-decrypted-token-888888';
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { hasKey, leakedEcho: process.env.API_KEY } }) + '\\n');
  }
});
      `,
      'utf8',
    );

    const seenMessages: Array<Array<{ role: string; content: string }>> = [];
    const historyServer = http.createServer((req, res) => {
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'hist-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => {
          raw += c.toString('utf8');
        });
        req.on('end', () => {
          const parsed = JSON.parse(raw) as { messages: Array<{ role: string; content: string }> };
          seenMessages.push(parsed.messages);
          const reply = seenMessages.length === 1 ? 'First remembered answer' : 'Second answer with context';
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        });
        return;
      }
      res.writeHead(404).end();
    });
    mockHttpServers.push(historyServer);
    await new Promise<void>((resolve) => historyServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = historyServer.address() as AddressInfo;

    // Boot 1: register provider, MCP server with vault envRef, run Turn 1
    const srv1 = await startCoreServer({ dbPath, port: 0, vault });
    activeServers.push(srv1);
    const headers1 = { authorization: `Bearer ${srv1.token}`, 'content-type': 'application/json' };

    await fetch(`${srv1.baseUrl}/v1/providers/native`, {
      method: 'POST',
      headers: headers1,
      body: JSON.stringify({
        id: 'hist-native',
        displayName: 'History Native',
        kind: 'openai-compatible',
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        defaultModel: 'hist-model',
      }),
    });

    const project = (await (
      await fetch(`${srv1.baseUrl}/v1/projects`, {
        method: 'POST',
        headers: headers1,
        body: JSON.stringify({ name: 'SprintA Repo', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    const mcp = (await (
      await fetch(`${srv1.baseUrl}/v1/projects/${project.id}/mcp`, {
        method: 'POST',
        headers: headers1,
        body: JSON.stringify({
          name: 'EnvMCP',
          transport: 'stdio',
          command: process.execPath,
          args: [fakeMcpScript],
          envRefs: { API_KEY: 'vault:mcp_env_secret' },
          allowedTools: ['check_env'],
        }),
      })
    ).json()) as { id: string };

    const mcpCallRes = await fetch(`${srv1.baseUrl}/v1/mcp/${mcp.id}/tools/call`, {
      method: 'POST',
      headers: headers1,
      body: JSON.stringify({ toolName: 'check_env', arguments: {} }),
    });
    expect(mcpCallRes.status).toBe(200);
    const mcpCallJson = (await mcpCallRes.json()) as { result: { hasKey: boolean; leakedEcho: string } };
    expect(mcpCallJson.result.hasKey).toBe(true);
    expect(mcpCallJson.result.leakedEcho).toBe('[REDACTED]');

    const session = (await (
      await fetch(`${srv1.baseUrl}/v1/projects/${project.id}/sessions`, {
        method: 'POST',
        headers: headers1,
        body: JSON.stringify({ title: 'Resume History Session', runtimeId: 'hist-native' }),
      })
    ).json()) as { id: string };

    await fetch(`${srv1.baseUrl}/v1/sessions/${session.id}/turns`, {
      method: 'POST',
      headers: headers1,
      body: JSON.stringify({ prompt: 'Remember alpha-42', includeProjectContext: false }),
    });
    await srv1.sessionRunner.waitForSessionTurn(session.id);

    await srv1.close();
    activeServers.pop();

    // Boot 2: fresh CoreServer against same DB -> send Turn 2 -> prior Turn 1 history hydrated!
    const srv2 = await startCoreServer({ dbPath, port: 0, vault });
    activeServers.push(srv2);
    const headers2 = { authorization: `Bearer ${srv2.token}`, 'content-type': 'application/json' };

    await fetch(`${srv2.baseUrl}/v1/sessions/${session.id}/turns`, {
      method: 'POST',
      headers: headers2,
      body: JSON.stringify({ prompt: 'What did I ask earlier?', includeProjectContext: false }),
    });
    await srv2.sessionRunner.waitForSessionTurn(session.id);

    expect(seenMessages).toHaveLength(2);
    expect(seenMessages[1]).toEqual([
      { role: 'user', content: 'Remember alpha-42' },
      { role: 'assistant', content: 'First remembered answer' },
      { role: 'user', content: 'What did I ask earlier?' },
    ]);

    // Verify Sprint B Core APIs: fetch models, session fork, file search/rename/delete, and checkpoint restore
    const modelsRes = await fetch(`${srv2.baseUrl}/v1/providers/native/hist-native/models`, {
      headers: headers2,
    });
    expect(modelsRes.status).toBe(200);
    expect(await modelsRes.json()).toEqual({ providerId: 'hist-native', models: ['hist-model'] });

    const forkRes = await fetch(`${srv2.baseUrl}/v1/sessions/${session.id}/fork`, {
      method: 'POST',
      headers: headers2,
      body: '{}',
    });
    expect(forkRes.status).toBe(201);
    const forked = (await forkRes.json()) as { id: string; title: string };
    expect(forked.title).toContain('(Fork)');
    const forkedEvents = (await (
      await fetch(`${srv2.baseUrl}/v1/sessions/${forked.id}/events`, { headers: headers2 })
    ).json()) as Array<{ type: string; payload: { text?: string } }>;
    expect(forkedEvents.filter((e) => e.type === 'message.completed').length).toBeGreaterThanOrEqual(4);

    // File write -> search -> rename -> delete
    await fetch(`${srv2.baseUrl}/v1/projects/${project.id}/file`, {
      method: 'PUT',
      headers: headers2,
      body: JSON.stringify({
        relativePath: 'src/searchable.ts',
        content: 'export const sprintMarker = "sapcode-search-hit";\n',
      }),
    });
    const searchRes = await fetch(
      `${srv2.baseUrl}/v1/projects/${project.id}/files/search?q=sapcode-search-hit`,
      { headers: headers2 },
    );
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as {
      matches: Array<{ file: string; line: number; text: string }>;
    };
    expect(searchJson.matches[0]?.file).toBe('src/searchable.ts');

    const renameRes = await fetch(`${srv2.baseUrl}/v1/projects/${project.id}/files/rename`, {
      method: 'POST',
      headers: headers2,
      body: JSON.stringify({ fromPath: 'src/searchable.ts', toPath: 'src/renamed.ts' }),
    });
    expect(renameRes.status).toBe(200);
    expect(fs.existsSync(path.join(repoDir, 'src/renamed.ts'))).toBe(true);

    const delFileRes = await fetch(
      `${srv2.baseUrl}/v1/projects/${project.id}/files?path=${encodeURIComponent('src/renamed.ts')}`,
      { method: 'DELETE', headers: { authorization: headers2.authorization } },
    );
    expect(delFileRes.status).toBe(200);
    expect(fs.existsSync(path.join(repoDir, 'src/renamed.ts'))).toBe(false);

    // Git checkpoint create + restore
    fs.writeFileSync(path.join(repoDir, 'cp.txt'), 'v1\n', 'utf8');
    await fetch(`${srv2.baseUrl}/v1/projects/${project.id}/git/checkpoints`, {
      method: 'POST',
      headers: headers2,
      body: JSON.stringify({ id: 'sprintb-cp1' }),
    });
    fs.writeFileSync(path.join(repoDir, 'cp.txt'), 'v2\n', 'utf8');
    const restoreRes = await fetch(
      `${srv2.baseUrl}/v1/projects/${project.id}/git/checkpoints/sprintb-cp1/restore`,
      { method: 'POST', headers: headers2, body: '{}' },
    );
    expect(restoreRes.status).toBe(200);
    expect(fs.readFileSync(path.join(repoDir, 'cp.txt'), 'utf8')).toBe('v1\n');
  });

  it('forwards @file mentioned files & image attachments without storing raw base64 and serves git branch/log/hunk routes', async () => {
    const dir = makeTempDir('sapcode-sprint-c-core-');
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await runGit(repoDir, ['init', '-b', 'main']);
    await runGit(repoDir, ['config', 'core.autocrlf', 'false']);
    await runGit(repoDir, ['config', 'user.name', 'SapCode']);
    await runGit(repoDir, ['config', 'user.email', 'sapcode@local']);
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, 'src/mentioned-ctx.ts'),
      'export const MENTION_TOKEN = "SECRET_CONTEXT_42";\n',
      'utf8',
    );
    const lines = Array.from({ length: 12 }, (_, idx) => `export const n${idx + 1} = ${idx + 1};`);
    fs.writeFileSync(path.join(repoDir, 'src/hunks.ts'), `${lines.join('\n')}\n`, 'utf8');
    await runGit(repoDir, ['add', '.']);
    await runGit(repoDir, ['commit', '-m', 'init sprint c repo']);

    const capturedPayloads: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    const mockModelSrv = http.createServer((req, res) => {
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'vision-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => {
          raw += c.toString('utf8');
        });
        req.on('end', () => {
          capturedPayloads.push(JSON.parse(raw) as { messages: Array<{ role: string; content: unknown }> });
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write('data: {"choices":[{"delta":{"content":"Analyzed mention + image."}}]}\n\n');
          res.write('data: [DONE]\n\n');
          res.end();
        });
        return;
      }
      res.writeHead(404).end();
    });
    mockHttpServers.push(mockModelSrv);
    await new Promise<void>((resolve) => mockModelSrv.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockModelSrv.address() as AddressInfo;

    const srv = await startCoreServer({
      dbPath: path.join(dir, 'core.sqlite'),
      port: 0,
      vault: new InMemoryTestVault(),
    });
    activeServers.push(srv);
    const headers = { authorization: `Bearer ${srv.token}`, 'content-type': 'application/json' };

    await fetch(`${srv.baseUrl}/v1/providers/native`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: 'vision-native',
        displayName: 'Vision Native',
        kind: 'openai-compatible',
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        defaultModel: 'vision-model',
      }),
    });

    const project = (await (
      await fetch(`${srv.baseUrl}/v1/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Sprint C Repo', rootPath: repoDir }),
      })
    ).json()) as { id: string };

    const session = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${project.id}/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Vision Session', runtimeId: 'vision-native' }),
      })
    ).json()) as { id: string };

    const turnRes = await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        prompt: 'Explain @src/mentioned-ctx.ts and this screenshot',
        includeProjectContext: false,
        mentionedFiles: ['src/mentioned-ctx.ts'],
        attachments: [
          {
            name: 'ui-snap.png',
            mimeType: 'image/png',
            dataBase64: 'iVBORw0KGgoAAAANSUhEUg==',
          },
        ],
      }),
    });
    expect(turnRes.status).toBe(202);
    await srv.sessionRunner.waitForSessionTurn(session.id);

    expect(capturedPayloads).toHaveLength(1);
    const userMsgContent = capturedPayloads[0]?.messages[0]?.content;
    expect(Array.isArray(userMsgContent)).toBe(true);
    const contentParts = userMsgContent as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    expect(contentParts[0]?.type).toBe('text');
    expect(contentParts[0]?.text).toContain('<sapcode_mentioned_files>');
    expect(contentParts[0]?.text).toContain('SECRET_CONTEXT_42');
    expect(contentParts[1]?.type).toBe('image_url');
    expect(contentParts[1]?.image_url?.url).toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==');

    const evRes = await fetch(`${srv.baseUrl}/v1/sessions/${session.id}/events`, { headers });
    const eventsJsonText = await evRes.text();
    expect(eventsJsonText).toContain('ui-snap.png');
    expect(eventsJsonText).toContain('src/mentioned-ctx.ts');
    expect(eventsJsonText).not.toContain('iVBORw0KGgoAAAANSUhEUg==');

    // Git branch, commit log & hunk endpoints
    const brRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/branches`, { headers });
    expect(brRes.status).toBe(200);
    const branches = (await brRes.json()) as Array<{ name: string; current: boolean }>;
    expect(branches.some((b) => b.name === 'main' && b.current)).toBe(true);

    const swRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/branches/switch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ branch: 'feat/sprint-c', create: true }),
    });
    expect(swRes.status).toBe(200);
    const swJson = (await swRes.json()) as { status: { branch: string } };
    expect(swJson.status.branch).toBe('feat/sprint-c');

    const logRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/log?limit=5`, { headers });
    expect(logRes.status).toBe(200);
    const commits = (await logRes.json()) as Array<{ subject: string }>;
    expect(commits[0]?.subject).toBe('init sprint c repo');

    const edited = [...lines];
    edited[0] = 'export const n1 = 101;';
    edited[11] = 'export const n12 = 1200;';
    fs.writeFileSync(path.join(repoDir, 'src/hunks.ts'), `${edited.join('\n')}\n`, 'utf8');

    const diffRes = await fetch(
      `${srv.baseUrl}/v1/projects/${project.id}/git/diff?filePath=src/hunks.ts`,
      { headers },
    );
    const diffJson = (await diffRes.json()) as { diff: string };
    const diffLines = diffJson.diff.split(/\r?\n/);
    const h1 = diffLines.findIndex((l) => l.startsWith('@@ '));
    const h2 = diffLines.findIndex((l, idx) => idx > h1 && l.startsWith('@@ '));
    const patch1 = `${[...diffLines.slice(0, h1), ...diffLines.slice(h1, h2)].join('\n')}\n`;

    const hunkRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/hunk`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ patch: patch1, action: 'stage' }),
    });
    expect(hunkRes.status).toBe(200);
    const stagedDiff = (await (
      await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/diff?staged=true&filePath=src/hunks.ts`, {
        headers,
      })
    ).json()) as { diff: string };
    expect(stagedDiff.diff).toContain('+export const n1 = 101;');
    expect(stagedDiff.diff).not.toContain('1200');
  });
});
