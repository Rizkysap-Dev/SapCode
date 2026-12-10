import crypto from 'node:crypto';
import type { AgentRegistry } from '@sapcode/agent-core';
import {
  FailoverConfigSchema,
  type FailoverConfig,
  type FailoverCooldown,
  type FailoverHistoryEntry,
  type FailoverMode,
  type FailoverReason,
  type FailoverStatusResponse,
  type FailoverStep,
} from '@sapcode/contracts';
import { redactSecrets } from '@sapcode/security';
import type { StorageClient } from '@sapcode/storage';

export const FAILOVER_CONFIG_SETTING_KEY = 'failover_config_v1';

interface CooldownRecord {
  readonly key: string;
  readonly runtimeId: string;
  readonly accountId?: string;
  readonly reason: FailoverReason;
  readonly untilMs: number;
  readonly detail?: string;
}

export function makeFailoverKey(runtimeId: string, accountId?: string): string {
  return accountId ? `${runtimeId}::${accountId}` : runtimeId;
}

export function classifyFailoverReason(message: string): FailoverReason | null {
  const lower = message.toLowerCase();
  if (!lower.trim()) return null;

  if (
    /quota exceeded|usage limit|insufficient_quota|out of quota|credit balance is too low|billing hard limit|resource_exhausted|monthly limit/iu.test(
      lower,
    )
  ) {
    return 'quota_exhausted';
  }
  if (
    /\b429\b|rate[-_\s]?limit|too many requests|requests per minute|tokens per minute|retry after/iu.test(
      lower,
    )
  ) {
    return 'rate_limit';
  }
  if (
    /\b503\b|\b529\b|overloaded|capacity|temporarily unavailable|server_error|service unavailable/iu.test(
      lower,
    )
  ) {
    return 'overloaded';
  }
  if (
    /\b401\b|\b403\b|invalid api[-_\s]?key|authentication failed|unauthorized|token expired|auth required|please log in|not authenticated/iu.test(
      lower,
    )
  ) {
    return 'auth_error';
  }
  return null;
}

export function shouldTriggerFailover(
  reason: FailoverReason | null,
  config: FailoverConfig,
): boolean {
  if (!config.enabled || !reason) return false;
  switch (reason) {
    case 'rate_limit':
    case 'quota_exhausted':
      return config.triggers.onRateLimit;
    case 'overloaded':
      return config.triggers.onOverloaded;
    case 'auth_error':
      return config.triggers.onAuthError;
    case 'preemptive_quota':
      return config.triggers.preEmptiveQuotaPercent > 0;
  }
}

export async function loadFailoverConfig(storage: StorageClient): Promise<FailoverConfig> {
  const row = await storage.getSystemSetting(FAILOVER_CONFIG_SETTING_KEY);
  if (!row) {
    return FailoverConfigSchema.parse({});
  }
  let raw: unknown;
  try {
    raw = JSON.parse(row.valueJson);
  } catch {
    return FailoverConfigSchema.parse({});
  }
  const parsed = FailoverConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : FailoverConfigSchema.parse({});
}

export async function saveFailoverConfig(
  storage: StorageClient,
  config: FailoverConfig,
): Promise<FailoverConfig> {
  const validated = FailoverConfigSchema.parse(config);
  await storage.setSystemSetting(FAILOVER_CONFIG_SETTING_KEY, JSON.stringify(validated));
  return validated;
}

export class FailoverManager {
  #config: FailoverConfig;
  readonly #cooldowns = new Map<string, CooldownRecord>();
  readonly #history: FailoverHistoryEntry[] = [];

  constructor(initialConfig?: FailoverConfig) {
    this.#config = initialConfig ? FailoverConfigSchema.parse(initialConfig) : FailoverConfigSchema.parse({});
  }

  getConfig(): FailoverConfig {
    return this.#config;
  }

  updateConfig(next: FailoverConfig): FailoverConfig {
    this.#config = FailoverConfigSchema.parse(next);
    return this.#config;
  }

  #pruneExpired(nowMs = Date.now()): void {
    for (const [key, rec] of this.#cooldowns.entries()) {
      if (rec.untilMs <= nowMs) {
        this.#cooldowns.delete(key);
      }
    }
  }

  markCooldown(
    runtimeId: string,
    reason: FailoverReason,
    detail?: string,
    accountId?: string,
    nowMs = Date.now(),
  ): FailoverCooldown {
    this.#pruneExpired(nowMs);
    const key = makeFailoverKey(runtimeId, accountId);
    const untilMs = nowMs + this.#config.cooldownMinutes * 60_000;
    const redactedDetail = detail ? redactSecrets(detail).replace(/\s+/gu, ' ').trim().slice(0, 240) : undefined;
    const rec: CooldownRecord = {
      key,
      runtimeId,
      ...(accountId !== undefined ? { accountId } : {}),
      reason,
      untilMs,
      ...(redactedDetail ? { detail: redactedDetail } : {}),
    };
    this.#cooldowns.set(key, rec);
    return {
      key,
      runtimeId,
      ...(accountId !== undefined ? { accountId } : {}),
      reason,
      until: new Date(untilMs).toISOString(),
      remainingSeconds: Math.max(0, Math.ceil((untilMs - nowMs) / 1000)),
      ...(redactedDetail ? { detail: redactedDetail } : {}),
    };
  }

  getActiveCooldown(runtimeId: string, accountId?: string, nowMs = Date.now()): CooldownRecord | null {
    this.#pruneExpired(nowMs);
    const exactKey = makeFailoverKey(runtimeId, accountId);
    return this.#cooldowns.get(exactKey) ?? null;
  }

  isCoolingDown(runtimeId: string, accountId?: string, nowMs = Date.now()): boolean {
    return this.getActiveCooldown(runtimeId, accountId, nowMs) !== null;
  }

  listActiveCooldowns(nowMs = Date.now()): FailoverCooldown[] {
    this.#pruneExpired(nowMs);
    return Array.from(this.#cooldowns.values()).map((rec) => ({
      key: rec.key,
      runtimeId: rec.runtimeId,
      ...(rec.accountId !== undefined ? { accountId: rec.accountId } : {}),
      reason: rec.reason,
      until: new Date(rec.untilMs).toISOString(),
      remainingSeconds: Math.max(0, Math.ceil((rec.untilMs - nowMs) / 1000)),
      ...(rec.detail !== undefined ? { detail: rec.detail } : {}),
    }));
  }

  clearCooldowns(key?: string): void {
    if (key) {
      this.#cooldowns.delete(key);
      return;
    }
    this.#cooldowns.clear();
  }

  recordHistory(entry: {
    readonly sessionId: string;
    readonly fromRuntimeId: string;
    readonly fromAccountId?: string;
    readonly toRuntimeId: string;
    readonly toModel?: string;
    readonly toAccountId?: string;
    readonly reason: FailoverReason;
    readonly mode: FailoverMode;
    readonly detail?: string;
  }): FailoverHistoryEntry {
    const cleanDetail = entry.detail
      ? redactSecrets(entry.detail).replace(/\s+/gu, ' ').trim().slice(0, 240)
      : undefined;
    const item: FailoverHistoryEntry = {
      id: `fo_${crypto.randomUUID()}`,
      sessionId: entry.sessionId,
      fromRuntimeId: entry.fromRuntimeId,
      ...(entry.fromAccountId !== undefined ? { fromAccountId: entry.fromAccountId } : {}),
      toRuntimeId: entry.toRuntimeId,
      ...(entry.toModel !== undefined ? { toModel: entry.toModel } : {}),
      ...(entry.toAccountId !== undefined ? { toAccountId: entry.toAccountId } : {}),
      reason: entry.reason,
      mode: entry.mode,
      ...(cleanDetail ? { detail: cleanDetail } : {}),
      timestamp: new Date().toISOString(),
    };
    this.#history.unshift(item);
    if (this.#history.length > 50) {
      this.#history.length = 50;
    }
    return item;
  }

  getStatus(): FailoverStatusResponse {
    return {
      config: this.#config,
      cooldowns: this.listActiveCooldowns(),
      history: [...this.#history],
    };
  }

  selectNextFallbackStep(
    attemptedKeys: ReadonlySet<string>,
    registry: AgentRegistry,
  ): FailoverStep | null {
    for (const step of this.#config.chain) {
      if (!step.enabled) continue;
      if (!registry.get(step.runtimeId)) continue;
      const key = makeFailoverKey(step.runtimeId, step.accountId);
      if (attemptedKeys.has(key)) continue;
      if (this.isCoolingDown(step.runtimeId, step.accountId)) continue;
      return step;
    }
    return null;
  }
}
