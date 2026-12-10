import type { AgentDescriptor } from '@sapcode/contracts';
import type { AgentAdapter } from './types.js';

export class AgentRegistry {
  readonly #adapters = new Map<string, AgentAdapter>();
  readonly #healthCache = new Map<string, { readonly health: Awaited<ReturnType<AgentAdapter['healthCheck']>>; readonly expiresAt: number }>();
  readonly #cacheTtlMs = 15_000;

  register(adapter: AgentAdapter): void {
    this.#adapters.set(adapter.runtimeId, adapter);
    this.#healthCache.delete(adapter.runtimeId);
  }

  unregister(runtimeId: string): boolean {
    this.#healthCache.delete(runtimeId);
    return this.#adapters.delete(runtimeId);
  }

  invalidateHealthCache(runtimeId?: string): void {
    if (runtimeId !== undefined) {
      this.#healthCache.delete(runtimeId);
    } else {
      this.#healthCache.clear();
    }
  }

  get(runtimeId: string): AgentAdapter | undefined {
    return this.#adapters.get(runtimeId);
  }

  list(): AgentAdapter[] {
    return [...this.#adapters.values()];
  }

  async listDescriptors(forceRefresh = false): Promise<AgentDescriptor[]> {
    const adapters = this.list();
    const now = Date.now();
    return Promise.all(
      adapters.map(async (adapter) => {
        const cached = this.#healthCache.get(adapter.runtimeId);
        const health =
          !forceRefresh && cached && cached.expiresAt > now
            ? cached.health
            : await adapter.healthCheck().then((fresh) => {
                this.#healthCache.set(adapter.runtimeId, {
                  health: fresh,
                  expiresAt: Date.now() + this.#cacheTtlMs,
                });
                return fresh;
              });
        const loginCommand = adapter.loginCommand
          ? [...adapter.loginCommand]
          : health.auth?.loginCommand;
        return {
          runtimeId: adapter.runtimeId,
          displayName: adapter.displayName,
          protocol: adapter.protocol,
          capabilities: adapter.discoverCapabilities(),
          health,
          ...(adapter.source !== undefined ? { source: adapter.source } : {}),
          ...(adapter.subscriptionSupported !== undefined
            ? { subscriptionSupported: adapter.subscriptionSupported }
            : {}),
          ...(loginCommand !== undefined && loginCommand.length > 0 ? { loginCommand } : {}),
        };
      }),
    );
  }
}
