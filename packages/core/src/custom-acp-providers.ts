import {
  CustomAcpProviderConfigSchema,
  type CustomAcpProviderConfig,
} from '@sapcode/contracts';
import type { AgentRegistry } from '@sapcode/agent-core';
import { StrictAcpAdapter } from '@sapcode/agent-adapters';
import type { StorageClient } from '@sapcode/storage';

export const CUSTOM_ACP_PROVIDERS_SETTING_KEY = 'custom_acp_providers';

export async function loadCustomAcpProviders(
  storage: StorageClient,
): Promise<CustomAcpProviderConfig[]> {
  const row = await storage.getSystemSetting(CUSTOM_ACP_PROVIDERS_SETTING_KEY);
  if (!row) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(row.valueJson);
  } catch {
    return [];
  }
  const parsed = CustomAcpProviderConfigSchema.array().safeParse(raw);
  return parsed.success ? parsed.data : [];
}

export async function saveCustomAcpProviders(
  storage: StorageClient,
  providers: readonly CustomAcpProviderConfig[],
): Promise<void> {
  await storage.setSystemSetting(CUSTOM_ACP_PROVIDERS_SETTING_KEY, JSON.stringify(providers));
}

export function syncCustomAcpProvidersToRegistry(
  providers: readonly CustomAcpProviderConfig[],
  agentRegistry: AgentRegistry,
): void {
  const activeIds = new Set(providers.filter((p) => p.enabled).map((p) => p.id));
  for (const existing of agentRegistry.list()) {
    if (existing.source === 'custom-acp' && !activeIds.has(existing.runtimeId)) {
      agentRegistry.unregister(existing.runtimeId);
    }
  }
  for (const config of providers) {
    if (!config.enabled) continue;
    agentRegistry.register(
      new StrictAcpAdapter({
        runtimeId: config.id,
        displayName: config.displayName,
        command: config.command,
        args: config.args,
        healthArgs: config.healthArgs,
        source: 'custom-acp',
        subscriptionSupported: Boolean(config.loginCommand && config.loginCommand.length > 0),
        ...(config.loginCommand && config.loginCommand.length > 0
          ? { loginCommand: config.loginCommand }
          : {}),
      }),
    );
  }
}
