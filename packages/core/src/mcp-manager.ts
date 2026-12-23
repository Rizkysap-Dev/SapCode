import { spawn } from 'node:child_process';
import type {
  CreateMcpServerInput,
  McpHealthResult,
  McpServer,
  McpToolCallInput,
  UpdateMcpServerInput,
} from '@sapcode/contracts';
import { redactUnknown, VaultUnavailableError, type CredentialVault } from '@sapcode/security';

export type McpManagerErrorCode =
  | 'MCP_SERVER_NOT_FOUND'
  | 'MCP_SERVER_DISABLED'
  | 'MCP_TOOL_NOT_ALLOWED'
  | 'INVALID_MCP_CONFIG'
  | 'MCP_RPC_FAILED';

export class McpManagerError extends Error {
  readonly code: McpManagerErrorCode;

  constructor(code: McpManagerErrorCode, message: string) {
    super(message);
    this.name = 'McpManagerError';
    this.code = code;
  }
}

export function validateMcpServerConfig(
  input: Pick<CreateMcpServerInput | UpdateMcpServerInput, 'command' | 'url'> & {
    readonly transport: 'stdio' | 'http';
  },
): void {
  if (input.transport === 'stdio') {
    if (!input.command || input.command.trim().length === 0) {
      throw new McpManagerError('INVALID_MCP_CONFIG', 'stdio MCP servers require a non-empty command');
    }
    if (/[\r\n\0]/u.test(input.command)) {
      throw new McpManagerError('INVALID_MCP_CONFIG', 'MCP command contains invalid control characters');
    }
    return;
  }

  if (!input.url) {
    throw new McpManagerError('INVALID_MCP_CONFIG', 'http MCP servers require a valid URL');
  }
  const parsed = new URL(input.url);
  const isLoopback =
    parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new McpManagerError(
      'INVALID_MCP_CONFIG',
      'http MCP URLs must use HTTPS or loopback HTTP (127.0.0.1/localhost)',
    );
  }
}

interface JsonRpcResponse {
  readonly id?: number;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code?: number; readonly message?: string };
}

async function resolveMcpVaultEnv(
  envRefs: Record<string, string>,
  vault?: CredentialVault,
): Promise<Record<string, string>> {
  const resolved: Record<string, string> = {};
  const entries = Object.entries(envRefs);
  if (entries.length === 0 || !vault) {
    return resolved;
  }
  for (const [envVar, ref] of entries) {
    const key = ref.startsWith('vault:') ? ref.slice('vault:'.length) : ref;
    try {
      const secret = await vault.getSecret(key);
      if (secret !== null) {
        resolved[envVar] = secret;
      }
    } catch (err) {
      if (
        !(err instanceof VaultUnavailableError) &&
        !(err instanceof Error && err.name === 'VaultUnavailableError')
      ) {
        throw err;
      }
    }
  }
  return resolved;
}

function buildMcpHttpHeaders(resolvedEnv: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const rawAuth = resolvedEnv.AUTHORIZATION ?? resolvedEnv.Authorization;
  if (rawAuth) {
    headers.authorization = rawAuth;
  } else {
    const bearer = resolvedEnv.BEARER_TOKEN ?? resolvedEnv.API_KEY ?? resolvedEnv.TOKEN;
    if (bearer) {
      headers.authorization = `Bearer ${bearer}`;
    }
  }
  return headers;
}

async function runStdioMcpSequence(
  command: string,
  args: readonly string[],
  requests: readonly { readonly method: string; readonly params: Record<string, unknown> }[],
  timeoutMs = 5_000,
  extraEnv?: Record<string, string>,
): Promise<readonly JsonRpcResponse[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...(extraEnv ?? {}) },
    });

    const responses = new Map<number, JsonRpcResponse>();
    const expectedIds = new Set<number>([1]);
    requests.forEach((_, idx) => {
      expectedIds.add(idx + 2);
    });

    let stdoutBuffer = '';
    let stderrText = '';
    let settled = false;

    const cleanup = () => {
      child.stdin.end();
      child.kill('SIGTERM');
      setTimeout(() => {
        if (child.exitCode === null) {
          child.kill('SIGKILL');
        }
      }, 300).unref();
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new McpManagerError(
          'MCP_RPC_FAILED',
          `Timed out waiting for stdio MCP server (${timeoutMs}ms): ${stderrText.slice(0, 200)}`,
        ),
      );
    }, timeoutMs);

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      if (stderrText.length < 1_000) stderrText += chunk;
    });

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdoutBuffer += chunk;
      let nl = stdoutBuffer.indexOf('\n');
      while (nl !== -1) {
        const line = stdoutBuffer.slice(0, nl).trim();
        stdoutBuffer = stdoutBuffer.slice(nl + 1);
        nl = stdoutBuffer.indexOf('\n');
        if (!line) continue;
        try {
          const parsed = JSON.parse(line) as JsonRpcResponse;
          if (typeof parsed.id === 'number') {
            responses.set(parsed.id, parsed);
            if (parsed.error) {
              if (!settled) {
                settled = true;
                clearTimeout(timer);
                cleanup();
                reject(
                  new McpManagerError(
                    'MCP_RPC_FAILED',
                    parsed.error.message ?? 'MCP JSON-RPC returned error',
                  ),
                );
              }
              return;
            }
          }
        } catch {
          // Ignore non-JSON stdout banner lines
        }
      }

      if (!settled && Array.from(expectedIds).every((id) => responses.has(id))) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        const ordered = Array.from(expectedIds)
          .sort((a, b) => a - b)
          .map((id) => responses.get(id)!);
        resolve(ordered);
      }
    });

    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new McpManagerError('MCP_RPC_FAILED', `Failed to spawn MCP server: ${err.message}`));
    });

    child.once('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new McpManagerError(
          'MCP_RPC_FAILED',
          `MCP server exited early (code=${String(code)}): ${stderrText.slice(0, 200)}`,
        ),
      );
    });

    // Send standard MCP initialization handshake followed by queued calls
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'sapcode', version: '0.2.1' },
        },
      })}\n`,
    );
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
        params: {},
      })}\n`,
    );
    requests.forEach((req, idx) => {
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: idx + 2,
          method: req.method,
          params: req.params,
        })}\n`,
      );
    });
  });
}

export async function probeMcpServer(
  server: McpServer,
  vault?: CredentialVault,
): Promise<McpHealthResult> {
  if (!server.enabled) {
    return {
      serverId: server.id,
      status: 'disabled',
      discoveredTools: [],
      scopedTools: [],
      latencyMs: 0,
      diagnostic: 'MCP server is disabled',
    };
  }

  const start = Date.now();
  try {
    validateMcpServerConfig({
      transport: server.transport,
      command: server.command,
      url: server.url,
    });
    const resolvedEnv = await resolveMcpVaultEnv(server.envRefs, vault);

    if (server.transport === 'stdio') {
      const responses = await runStdioMcpSequence(
        server.command!,
        server.args,
        [{ method: 'tools/list', params: {} }],
        5_000,
        resolvedEnv,
      );
      const initResult = responses[0]?.result;
      const serverInfo = initResult?.serverInfo as { name?: unknown } | undefined;
      const serverName = typeof serverInfo?.name === 'string' ? serverInfo.name : server.name;

      const listResult = responses[1]?.result;
      const rawTools = Array.isArray(listResult?.tools) ? listResult.tools : [];
      const discoveredTools = rawTools
        .map((t) => (t && typeof t === 'object' ? (t as { name?: unknown }).name : undefined))
        .filter((name): name is string => typeof name === 'string' && name.length > 0);

      const scopedTools =
        server.allowedTools.length > 0
          ? discoveredTools.filter((t) => server.allowedTools.includes(t))
          : discoveredTools;

      return {
        serverId: server.id,
        status: 'healthy',
        serverName,
        discoveredTools,
        scopedTools,
        latencyMs: Date.now() - start,
      };
    }

    const res = await fetch(server.url!, {
      method: 'POST',
      headers: buildMcpHttpHeaders(resolvedEnv),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      }),
    });
    if (!res.ok) {
      throw new McpManagerError('MCP_RPC_FAILED', `HTTP MCP returned status ${res.status}`);
    }
    const payload = (await res.json()) as JsonRpcResponse;
    const rawTools = Array.isArray(payload.result?.tools) ? payload.result.tools : [];
    const discoveredTools = rawTools
      .map((t) => (t && typeof t === 'object' ? (t as { name?: unknown }).name : undefined))
      .filter((name): name is string => typeof name === 'string' && name.length > 0);
    const scopedTools =
      server.allowedTools.length > 0
        ? discoveredTools.filter((t) => server.allowedTools.includes(t))
        : discoveredTools;

    return {
      serverId: server.id,
      status: 'healthy',
      serverName: server.name,
      discoveredTools,
      scopedTools,
      latencyMs: Date.now() - start,
    };
  } catch (err) {
    return {
      serverId: server.id,
      status: 'error',
      discoveredTools: [],
      scopedTools: [],
      latencyMs: Date.now() - start,
      diagnostic: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function callMcpServerTool(
  server: McpServer,
  input: McpToolCallInput,
  vault?: CredentialVault,
): Promise<{ readonly serverId: string; readonly toolName: string; readonly result: unknown }> {
  if (!server.enabled) {
    throw new McpManagerError('MCP_SERVER_DISABLED', `MCP server "${server.name}" is disabled`);
  }
  if (server.allowedTools.length > 0 && !server.allowedTools.includes(input.toolName)) {
    throw new McpManagerError(
      'MCP_TOOL_NOT_ALLOWED',
      `Tool "${input.toolName}" is outside allowedTools scope for "${server.name}"`,
    );
  }
  validateMcpServerConfig({
    transport: server.transport,
    command: server.command,
    url: server.url,
  });
  const resolvedEnv = await resolveMcpVaultEnv(server.envRefs, vault);

  if (server.transport === 'stdio') {
    const responses = await runStdioMcpSequence(
      server.command!,
      server.args,
      [
        {
          method: 'tools/call',
          params: { name: input.toolName, arguments: input.arguments },
        },
      ],
      5_000,
      resolvedEnv,
    );
    return {
      serverId: server.id,
      toolName: input.toolName,
      result: redactUnknown(responses[1]?.result ?? {}),
    };
  }

  const res = await fetch(server.url!, {
    method: 'POST',
    headers: buildMcpHttpHeaders(resolvedEnv),
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: input.toolName, arguments: input.arguments },
    }),
  });
  if (!res.ok) {
    throw new McpManagerError('MCP_RPC_FAILED', `HTTP MCP tool call failed: ${res.status}`);
  }
  const payload = (await res.json()) as JsonRpcResponse;
  return {
    serverId: server.id,
    toolName: input.toolName,
    result: redactUnknown(payload.result ?? {}),
  };
}
