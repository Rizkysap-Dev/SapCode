import type { AgentDescriptor } from '@sapcode/contracts';
import type { AgentAdapter } from './types.js';

export class AgentRegistry {
  readonly #adapters = new Map<string, AgentAdapter>();

  register(adapter: AgentAdapter): void {
    this.#adapters.set(adapter.runtimeId, adapter);
  }

  unregister(runtimeId: string): boolean {
    return this.#adapters.delete(runtimeId);
  }

  get(runtimeId: string): AgentAdapter | undefined {
    return this.#adapters.get(runtimeId);
  }

  list(): AgentAdapter[] {
    return [...this.#adapters.values()];
  }

  async listDescriptors(): Promise<AgentDescriptor[]> {
    const adapters = this.list();
    return Promise.all(
      adapters.map(async (adapter) => ({
        runtimeId: adapter.runtimeId,
        displayName: adapter.displayName,
        protocol: adapter.protocol,
        capabilities: adapter.discoverCapabilities(),
        health: await adapter.healthCheck(),
      })),
    );
  }
}
