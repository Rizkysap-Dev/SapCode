import fs from 'node:fs';
import path from 'node:path';
import {
  SubscriptionAccountProfileSchema,
  type SubscriptionAccountProfile,
  type SubscriptionProviderKind,
} from '@sapcode/contracts';
import type { AgentRegistry } from '@sapcode/agent-core';
import type { StorageClient } from '@sapcode/storage';

export const SUBSCRIPTION_ACCOUNTS_SETTING_KEY = 'subscription_accounts';

export function resolveAccountProfileHomeDir(
  dbPath: string,
  provider: SubscriptionProviderKind,
  accountId: string,
): string {
  const baseDir = dbPath === ':memory:' ? process.cwd() : path.dirname(path.resolve(dbPath));
  const dir = path.join(baseDir, '.sapcode-accounts', provider, accountId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export async function loadSubscriptionAccounts(
  storage: StorageClient,
): Promise<SubscriptionAccountProfile[]> {
  const row = await storage.getSystemSetting(SUBSCRIPTION_ACCOUNTS_SETTING_KEY);
  if (!row) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(row.valueJson);
  } catch {
    return [];
  }
  const parsed = SubscriptionAccountProfileSchema.array().safeParse(raw);
  return parsed.success ? parsed.data : [];
}

export async function saveSubscriptionAccounts(
  storage: StorageClient,
  accounts: readonly SubscriptionAccountProfile[],
): Promise<void> {
  await storage.setSystemSetting(SUBSCRIPTION_ACCOUNTS_SETTING_KEY, JSON.stringify(accounts));
}

export function applyActiveAccountsToRegistry(
  accounts: readonly SubscriptionAccountProfile[],
  agentRegistry: AgentRegistry,
): void {
  const providers: readonly SubscriptionProviderKind[] = ['antigravity', 'codex', 'claude'];
  for (const provider of providers) {
    const adapter = agentRegistry.get(provider);
    if (!adapter?.setProfileHome) continue;
    const active = accounts.find((a) => a.provider === provider && a.active);
    adapter.setProfileHome(active?.homeDir);
    agentRegistry.invalidateHealthCache(provider);
  }
}
