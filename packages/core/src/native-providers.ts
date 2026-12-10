import {
  NativeProviderConfigSchema,
  VaultKeySchema,
  type NativeProviderConfig,
} from '@sapcode/contracts';
import type { AgentRegistry } from '@sapcode/agent-core';
import { NativeHttpModelAdapter } from '@sapcode/agent-adapters';
import type { CredentialVault } from '@sapcode/security';
import type { StorageClient } from '@sapcode/storage';

export const NATIVE_PROVIDERS_SETTING_KEY = 'native_providers';
export const VAULT_KEYS_SETTING_KEY = 'vault_keys';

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
    agentRegistry.register(new NativeHttpModelAdapter({ config, vault }));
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
