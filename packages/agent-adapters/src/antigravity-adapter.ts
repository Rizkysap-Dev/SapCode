import type {
  AgentHealth,
  AgentLoginFlowResponse,
  AgentModelOption,
  AgentUsageWindow,
  CapabilityMatrix,
} from '@sapcode/contracts';
import {
  probeBinary,
  type AgentAdapter,
  type AgentEventListener,
  type AgentSendOptions,
  type AgentSessionConfig,
  type AgentSessionHandle,
  type ApprovalResponseInput,
} from '@sapcode/agent-core';
import { StrictAcpAdapter } from './acp-adapter.js';
import { runShortCommand } from './cli-probe.js';

export interface AntigravityAdapterOptions {
  readonly command?: string;
  readonly geminiDir?: string;
  readonly probeUsageInHealth?: boolean;
}

const DEFAULT_ANTIGRAVITY_MODELS: readonly AgentModelOption[] = [
  { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)', isDefault: true },
  { id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
  { id: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
  { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
  { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
  { id: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' },
];

export function parseAgyModelsOutput(stdout: string): AgentModelOption[] {
  const models: AgentModelOption[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.toLowerCase().startsWith('fetching ')) continue;
    const parts = line.split(/\t+/u);
    const id = parts[0]?.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = parts[1]?.trim() || id;
    models.push({
      id,
      name,
      ...(models.length === 0 ? { isDefault: true } : {}),
    });
  }
  return models;
}

interface AgyUsageBucketRaw {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly window?: unknown;
  readonly remaining_fraction?: unknown;
  readonly reset_time?: unknown;
}

interface AgyUsageGroupRaw {
  readonly name?: unknown;
  readonly buckets?: unknown;
}

export function parseAgyUsageJson(stdout: string): {
  readonly ok: boolean;
  readonly windows: AgentUsageWindow[];
} {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith('{')) {
    return { ok: false, windows: [] };
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return { ok: false, windows: [] };
  }
  if (parsed.status !== 'SUCCESS') {
    return { ok: false, windows: [] };
  }
  const commandObj = parsed.command as { data?: { groups?: unknown } } | undefined;
  const groups = Array.isArray(commandObj?.data?.groups)
    ? (commandObj.data.groups as AgyUsageGroupRaw[])
    : [];
  const windows: AgentUsageWindow[] = [];
  for (const group of groups) {
    const groupName = typeof group.name === 'string' && group.name.trim() ? group.name.trim() : 'Antigravity';
    const buckets = Array.isArray(group.buckets) ? (group.buckets as AgyUsageBucketRaw[]) : [];
    for (const bucket of buckets) {
      const remaining = typeof bucket.remaining_fraction === 'number' ? bucket.remaining_fraction : NaN;
      if (!Number.isFinite(remaining)) continue;
      const usedPercent = Math.max(0, Math.min(100, Math.round((1 - remaining) * 100)));
      const windowRaw = typeof bucket.window === 'string' ? bucket.window : '';
      const windowLabel =
        windowRaw === '5h'
          ? '5-hour'
          : windowRaw === 'weekly'
            ? 'Weekly'
            : typeof bucket.name === 'string' && bucket.name.trim()
              ? bucket.name.trim()
              : 'Quota';
      const id =
        typeof bucket.id === 'string' && bucket.id.trim()
          ? bucket.id.trim()
          : `${groupName.toLowerCase().replace(/[^a-z0-9]+/gu, '-')}-${windowLabel.toLowerCase()}`;
      const resetStr = typeof bucket.reset_time === 'string' ? bucket.reset_time.trim() : '';
      const resetMs = resetStr ? Date.parse(resetStr) : Number.NaN;
      const resetsAt = Number.isFinite(resetMs) && resetMs > 0 ? new Date(resetMs).toISOString() : undefined;
      windows.push({
        id,
        label: `${groupName} · ${windowLabel}`,
        usedPercent,
        ...(resetsAt !== undefined ? { resetsAt } : {}),
      });
    }
  }
  return { ok: windows.length > 0, windows };
}

function looksUnauthenticated(output: string): boolean {
  return /(?:not logged in|unauthenticated|sign in|login required|no active account|401)/iu.test(
    output,
  );
}

/**
 * Official Antigravity (`agy acp`) subscription adapter invoking the user's unmodified local `agy` binary.
 */
export class AntigravityAcpAdapter implements AgentAdapter {
  readonly runtimeId = 'antigravity';
  readonly displayName = 'Antigravity (agy)';
  readonly protocol = 'acp' as const;
  readonly source = 'builtin' as const;
  readonly subscriptionSupported = true;
  readonly loginCommand: readonly string[];

  readonly #command: string;
  readonly #probeUsageInHealth: boolean;
  readonly #acp: StrictAcpAdapter;
  #geminiDir: string | undefined = undefined;
  #cachedUsage: { readonly status: 'authenticated' | 'unauthenticated' | 'unknown'; readonly windows: AgentUsageWindow[]; readonly fetchedAt: number } | null = null;

  constructor(options: AntigravityAdapterOptions = {}) {
    this.#command = options.command ?? 'agy';
    this.#probeUsageInHealth = options.probeUsageInHealth ?? false;
    if (options.geminiDir !== undefined) {
      this.#geminiDir = options.geminiDir;
    }
    this.loginCommand = [this.#command, 'acp', '--login'];
    this.#acp = new StrictAcpAdapter({
      runtimeId: this.runtimeId,
      displayName: this.displayName,
      command: this.#command,
      args: ['acp'],
      healthArgs: ['--version'],
      source: 'builtin',
      subscriptionSupported: true,
      loginCommand: this.loginCommand,
      extraArgsForSession: (config) => {
        const extra: string[] = [];
        if (this.#geminiDir) extra.push('--gemini-dir', this.#geminiDir);
        if (config.policyProfile === 'strict') extra.push('--sandbox');
        if (config.policyProfile === 'unrestricted') extra.push('--dangerously-skip-permissions');
        return extra;
      },
    });
  }

  setProfileHome(homeDir: string | undefined): void {
    this.#geminiDir = homeDir !== undefined && homeDir.trim().length > 0 ? homeDir : undefined;
    this.#cachedUsage = null;
  }

  getProfileHome(): string | undefined {
    return this.#geminiDir;
  }

  #buildLoginCmd(): string[] {
    return [
      this.#command,
      'acp',
      ...(this.#geminiDir ? ['--gemini-dir', this.#geminiDir] : []),
      '--login',
    ];
  }

  discoverCapabilities(): CapabilityMatrix {
    return this.#acp.discoverCapabilities();
  }

  async healthCheck(): Promise<AgentHealth> {
    const base = await probeBinary(this.runtimeId, this.#command, ['--version']);
    if (base.status !== 'ready') {
      return {
        ...base,
        auth: {
          status: 'unknown',
          plan: 'Antigravity Subscription',
          loginCommand: [...this.loginCommand],
        },
      };
    }

    if (this.#cachedUsage && Date.now() - this.#cachedUsage.fetchedAt < 60_000) {
      if (this.#cachedUsage.status === 'unauthenticated') {
        return {
          ...base,
          status: 'auth_required',
          diagnostic: 'Sign in with Google via agy acp --login',
          auth: {
            status: 'unauthenticated',
            method: 'google',
            plan: 'Antigravity Subscription',
            loginCommand: [...this.loginCommand],
            loginHint: 'Run `agy acp --login` to sign in with Google.',
          },
        };
      }
      if (this.#cachedUsage.status === 'authenticated') {
        return {
          ...base,
          auth: {
            status: 'authenticated',
            method: 'google',
            plan: 'Antigravity Subscription',
            loginCommand: [...this.loginCommand],
          },
          usageWindows: this.#cachedUsage.windows,
        };
      }
    }

    const loginCmd = this.#buildLoginCmd();
    if (!this.#probeUsageInHealth) {
      return {
        ...base,
        auth: {
          status: 'unknown',
          method: 'google',
          plan: 'Antigravity Subscription',
          ...(this.#geminiDir ? { accountLabel: `profile:${this.#geminiDir.split('/').pop()}` } : {}),
          loginCommand: loginCmd,
        },
      };
    }

    const usageArgs = [
      ...(this.#geminiDir ? ['--gemini-dir', this.#geminiDir] : []),
      'usage',
      '--json',
    ];
    const usageRes = await runShortCommand(this.#command, usageArgs, { timeoutMs: 3_000 });
    const parsed = parseAgyUsageJson(usageRes.stdout);
    if (usageRes.exitCode === 0 && parsed.ok) {
      this.#cachedUsage = { status: 'authenticated', windows: parsed.windows, fetchedAt: Date.now() };
      return {
        ...base,
        auth: {
          status: 'authenticated',
          method: 'google',
          plan: 'Antigravity Subscription',
          ...(this.#geminiDir ? { accountLabel: `profile:${this.#geminiDir.split('/').pop()}` } : {}),
          loginCommand: loginCmd,
        },
        usageWindows: parsed.windows,
      };
    }

    const combined = `${usageRes.stdout}\n${usageRes.stderr}`;
    if (looksUnauthenticated(combined)) {
      this.#cachedUsage = { status: 'unauthenticated', windows: [], fetchedAt: Date.now() };
      return {
        ...base,
        status: 'auth_required',
        diagnostic: 'Sign in with Google via agy acp --login',
        auth: {
          status: 'unauthenticated',
          method: 'google',
          plan: 'Antigravity Subscription',
          ...(this.#geminiDir ? { accountLabel: `profile:${this.#geminiDir.split('/').pop()}` } : {}),
          loginCommand: loginCmd,
          loginHint: 'Run `agy acp --login` to sign in with Google.',
        },
      };
    }

    return {
      ...base,
      auth: {
        status: 'unknown',
        method: 'google',
        plan: 'Antigravity Subscription',
        ...(this.#geminiDir ? { accountLabel: `profile:${this.#geminiDir.split('/').pop()}` } : {}),
        loginCommand: loginCmd,
      },
    };
  }

  async listModelOptions(): Promise<AgentModelOption[]> {
    const modelArgs = [
      ...(this.#geminiDir ? ['--gemini-dir', this.#geminiDir] : []),
      'models',
    ];
    const res = await runShortCommand(this.#command, modelArgs, { timeoutMs: 6_000 });
    if (res.exitCode === 0) {
      const parsed = parseAgyModelsOutput(res.stdout);
      if (parsed.length > 0) return parsed;
    }
    return [...DEFAULT_ANTIGRAVITY_MODELS];
  }

  async readUsageLimits(): Promise<AgentUsageWindow[]> {
    const usageArgs = [
      ...(this.#geminiDir ? ['--gemini-dir', this.#geminiDir] : []),
      'usage',
      '--json',
    ];
    const res = await runShortCommand(this.#command, usageArgs, { timeoutMs: 5_000 });
    if (res.exitCode === 0) {
      const parsed = parseAgyUsageJson(res.stdout);
      if (parsed.ok) {
        this.#cachedUsage = { status: 'authenticated', windows: parsed.windows, fetchedAt: Date.now() };
        return parsed.windows;
      }
    }
    if (looksUnauthenticated(`${res.stdout}\n${res.stderr}`)) {
      this.#cachedUsage = { status: 'unauthenticated', windows: [], fetchedAt: Date.now() };
    }
    return [];
  }

  async startLogin(): Promise<AgentLoginFlowResponse> {
    const cmd = this.#buildLoginCmd();
    return {
      runtimeId: this.runtimeId,
      mode: 'terminal',
      command: cmd,
      instructions: `Complete Google sign-in in the terminal (\`${cmd.join(' ')}\`), then refresh runtimes.`,
    };
  }

  createSession(config: AgentSessionConfig): Promise<AgentSessionHandle> {
    return this.#acp.createSession(config);
  }

  sendMessage(
    sessionId: string,
    prompt: string,
    onEvent: AgentEventListener,
    _options?: AgentSendOptions,
  ): Promise<void> {
    return this.#acp.sendMessage(sessionId, prompt, onEvent);
  }

  respondToApproval(sessionId: string, response: ApprovalResponseInput): Promise<void> {
    return this.#acp.respondToApproval(sessionId, response);
  }

  cancel(sessionId: string): Promise<void> {
    return this.#acp.cancel(sessionId);
  }

  dispose(sessionId: string): Promise<void> {
    return this.#acp.dispose(sessionId);
  }
}
