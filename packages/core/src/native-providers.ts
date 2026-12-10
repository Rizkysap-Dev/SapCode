import {
  NativeProviderConfigSchema,
  VaultKeySchema,
  type NativeProviderConfig,
} from '@sapcode/contracts';
import type { AgentRegistry } from '@sapcode/agent-core';
import {
  NativeHttpModelAdapter,
  type NativeExternalToolSpec,
  type NativeMcpToolBridge,
  type NativeSubAgentBridge,
  type SessionPolicyResolver,
} from '@sapcode/agent-adapters';
import type { CredentialVault } from '@sapcode/security';
import type { StorageClient } from '@sapcode/storage';
import { callMcpServerTool, McpManagerError, probeMcpServer } from './mcp-manager.js';

export const NATIVE_PROVIDERS_SETTING_KEY = 'native_providers';
export const VAULT_KEYS_SETTING_KEY = 'vault_keys';

export interface NativeProviderSyncOptions {
  readonly mcpBridge?: NativeMcpToolBridge;
  readonly subAgentBridge?: NativeSubAgentBridge;
  readonly resolveSessionPolicy?: SessionPolicyResolver;
}

function slugMcpPart(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/gu, '_').replace(/^_+|_+$/gu, '') || 'mcp';
}

export function createCoreNativeMcpBridge(
  storage: StorageClient,
  vault?: CredentialVault,
): NativeMcpToolBridge {
  return {
    async listTools(projectId: string): Promise<readonly NativeExternalToolSpec[]> {
      const servers = await storage.listMcpServers(projectId);
      const specs: NativeExternalToolSpec[] = [];
      for (const server of servers) {
        if (!server.enabled) continue;
        const probe = await probeMcpServer(server, vault).catch(() => null);
        if (!probe || probe.status !== 'healthy') continue;
        for (const toolName of probe.scopedTools) {
          specs.push({
            name: `mcp__${slugMcpPart(server.name)}__${slugMcpPart(toolName)}`,
            serverId: server.id,
            toolName,
            description: `MCP tool "${toolName}" on server "${server.name}"`,
            parameters: { type: 'object', additionalProperties: true },
            category: server.transport === 'http' ? 'network.egress' : 'process.exec',
          });
        }
      }
      return specs;
    },

    async callTool(
      projectId: string,
      serverId: string,
      toolName: string,
      args: Record<string, unknown>,
    ): Promise<unknown> {
      const servers = await storage.listMcpServers(projectId);
      const server = servers.find((s) => s.id === serverId);
      if (!server) {
        throw new McpManagerError('MCP_SERVER_NOT_FOUND', `MCP server not found: ${serverId}`);
      }
      const res = await callMcpServerTool(server, { toolName, arguments: args }, vault);
      return res.result;
    },
  };
}

export function createNativeProviderSyncOptions(
  storage: StorageClient,
  vault?: CredentialVault,
): NativeProviderSyncOptions {
  return {
    mcpBridge: createCoreNativeMcpBridge(storage, vault),
    resolveSessionPolicy: async (sessionId: string) => {
      const session = await storage.getSession(sessionId);
      return session?.policyProfile;
    },
  };
}

export async function loadNativeProviders(storage: StorageClient): Promise<NativeProviderConfig[]> {
  const row = await storage.getSystemSetting(NATIVE_PROVIDERS_SETTING_KEY);
  if (!row) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(row.valueJson);
  } catch {
    return [];
  }
  const parsed = NativeProviderConfigSchema.array().safeParse(raw);
  return parsed.success ? parsed.data : [];
}

export async function saveNativeProviders(
  storage: StorageClient,
  providers: readonly NativeProviderConfig[],
): Promise<void> {
  await storage.setSystemSetting(NATIVE_PROVIDERS_SETTING_KEY, JSON.stringify(providers));
}

export function syncNativeProvidersToRegistry(
  providers: readonly NativeProviderConfig[],
  agentRegistry: AgentRegistry,
  vault: CredentialVault,
  syncOptions: NativeProviderSyncOptions = {},
): void {
  const activeIds = new Set(providers.map((provider) => provider.id));
  for (const existing of agentRegistry.list()) {
    const isNativeProtocol =
      existing.protocol === 'openai-compatible' || existing.protocol === 'anthropic-api';
    if (isNativeProtocol && !activeIds.has(existing.runtimeId)) {
      agentRegistry.unregister(existing.runtimeId);
    }
  }
  for (const config of providers) {
    agentRegistry.register(
      new NativeHttpModelAdapter({
        config,
        vault,
        ...(syncOptions.mcpBridge !== undefined ? { mcpBridge: syncOptions.mcpBridge } : {}),
        ...(syncOptions.subAgentBridge !== undefined
          ? { subAgentBridge: syncOptions.subAgentBridge }
          : {}),
        ...(syncOptions.resolveSessionPolicy !== undefined
          ? { resolveSessionPolicy: syncOptions.resolveSessionPolicy }
          : {}),
      }),
    );
  }
}

export async function loadVaultKeyIndex(storage: StorageClient): Promise<string[]> {
  const row = await storage.getSystemSetting(VAULT_KEYS_SETTING_KEY);
  if (!row) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(row.valueJson);
  } catch {
    return [];
  }
  const parsed = VaultKeySchema.array().safeParse(raw);
  return parsed.success ? [...parsed.data].sort() : [];
}

export async function saveVaultKeyIndex(
  storage: StorageClient,
  keys: readonly string[],
): Promise<string[]> {
  const uniqueSorted = Array.from(new Set(keys)).sort();
  await storage.setSystemSetting(VAULT_KEYS_SETTING_KEY, JSON.stringify(uniqueSorted));
  return uniqueSorted;
}
