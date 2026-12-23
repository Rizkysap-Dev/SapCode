import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import type {
  AgentAuthInfo,
  AgentHealth,
  AgentLoginFlowResponse,
  AgentModelOption,
  CapabilityMatrix,
  EventEnvelopeV1,
  PermissionProfile,
} from '@sapcode/contracts';
import { SCHEMA_VERSION_V1 } from '@sapcode/contracts';
import {
  probeBinary,
  type AgentAdapter,
  type AgentEventListener,
  type AgentSessionConfig,
  type AgentSessionHandle,
  type ApprovalResponseInput,
} from '@sapcode/agent-core';
import {
  computeActionDigest,
  redactSecrets,
  redactUnknown,
  verifyApprovalBinding,
} from '@sapcode/security';
import { runShortCommand } from './cli-probe.js';

export interface ClaudeAdapterOptions {
  readonly command?: string;
  readonly apiKey?: string;
  readonly configDir?: string;
}

const DEFAULT_CLAUDE_MODELS: readonly AgentModelOption[] = [
  { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', efforts: ['low', 'medium', 'high', 'max'], isDefault: true },
  { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', efforts: ['low', 'medium', 'high', 'max'] },
  { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', efforts: ['low', 'medium', 'high'] },
  { id: 'sonnet', name: 'sonnet (latest alias)', efforts: ['low', 'medium', 'high', 'max'] },
  { id: 'opus', name: 'opus (latest alias)', efforts: ['low', 'medium', 'high', 'max'] },
  { id: 'haiku', name: 'haiku (latest alias)', efforts: ['low', 'medium', 'high'] },
];

export function parseClaudeAuthStatus(
  stdout: string,
  exitCode: number | null,
  hasApiKeyEnv: boolean,
  command = 'claude',
): AgentAuthInfo {
  const loginCommand = [command, 'auth', 'login'];
  const trimmed = stdout.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        loggedIn?: unknown;
        authMethod?: unknown;
        apiProvider?: unknown;
        email?: unknown;
      };
      if (parsed.loggedIn === true) {
        const method = typeof parsed.authMethod === 'string' && parsed.authMethod ? parsed.authMethod : 'claudeai';
        const plan =
          method === 'claudeai'
            ? 'Claude Pro / Max Subscription'
            : method === 'console'
              ? 'Anthropic Console'
              : method === 'sso'
                ? 'Claude Enterprise SSO'
                : 'Claude Account';
        return {
          status: 'authenticated',
          method,
          plan,
          ...(typeof parsed.email === 'string' && parsed.email ? { accountLabel: parsed.email } : {}),
          loginCommand,
        };
      }
      if (parsed.loggedIn === false) {
        if (hasApiKeyEnv) {
          return {
            status: 'authenticated',
            method: 'api_key',
            plan: 'ANTHROPIC_API_KEY',
            loginCommand,
          };
        }
        return {
          status: 'unauthenticated',
          method: typeof parsed.authMethod === 'string' && parsed.authMethod ? parsed.authMethod : 'none',
          plan: 'Claude Pro / Max / Console',
          loginCommand,
          loginHint: 'Run `claude auth login` to sign in with your Claude subscription or Anthropic Console.',
        };
      }
    } catch {
      // Fall through
    }
  }

  if (hasApiKeyEnv) {
    return {
      status: 'authenticated',
      method: 'api_key',
      plan: 'ANTHROPIC_API_KEY',
      loginCommand,
    };
  }

  if (exitCode !== 0 && /not logged in|unauthenticated|login/iu.test(trimmed)) {
    return {
      status: 'unauthenticated',
      method: 'none',
      plan: 'Claude Pro / Max / Console',
      loginCommand,
      loginHint: 'Run `claude auth login` to sign in with your Claude subscription or Anthropic Console.',
    };
  }

  return {
    status: 'unknown',
    plan: 'Claude Pro / Max / Console',
    loginCommand,
  };
}

function mapPolicyToClaudePermissionMode(profile: PermissionProfile): string {
  switch (profile) {
    case 'strict':
      return 'plan';
    case 'balanced':
    case 'custom':
      return 'default';
    case 'trusted':
      return 'acceptEdits';
    case 'unrestricted':
      return 'bypassPermissions';
  }
}

export function parseClaudeStreamLine(
  line: string,
  ctx: {
    readonly sessionId: string;
    readonly runId: string;
    readonly correlationId: string;
    readonly seq: number;
  },
): EventEnvelopeV1 | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return null;

  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }

  const rawType = typeof raw.type === 'string' ? raw.type : 'unknown';
  if (rawType === 'system' || rawType === 'rate_limit_event' || rawType === 'control_request') {
    return null;
  }

  let type: EventEnvelopeV1['type'] = 'message.delta';
  if (rawType === 'result') {
    type = raw.is_error === true ? 'error' : 'message.completed';
  } else if (rawType === 'tool_use') {
    type = 'tool.started';
  } else if (rawType === 'tool_result') {
    type = 'tool.completed';
  } else if (rawType === 'error') {
    type = 'error';
  }

  const sanitized = redactUnknown(raw) as Record<string, unknown>;
  let extractedText: string | undefined;
  if (typeof sanitized.text === 'string' && sanitized.text.length > 0) {
    extractedText = sanitized.text;
  } else if (rawType === 'result' && typeof raw.result === 'string' && raw.result.length > 0) {
    extractedText = redactSecrets(raw.result);
  } else if (rawType === 'assistant' && typeof raw.message === 'object' && raw.message !== null) {
    const content = (raw.message as { content?: unknown }).content;
    if (Array.isArray(content)) {
      const parts = content
        .filter(
          (item): item is { text: string } =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as { text?: unknown }).text === 'string',
        )
        .map((item) => item.text);
      if (parts.length > 0) {
        extractedText = redactSecrets(parts.join(''));
      }
    }
  }

  const payload =
    extractedText !== undefined ? { ...sanitized, text: extractedText } : sanitized;

  return {
    schemaVersion: SCHEMA_VERSION_V1,
    eventId: `evt_${crypto.randomUUID()}`,
    seq: ctx.seq,
    correlationId: ctx.correlationId,
    sessionId: ctx.sessionId,
    runId: ctx.runId,
    timestamp: new Date().toISOString(),
    type,
    payload,
  };
}

interface ClaudeSessionState {
  readonly config: AgentSessionConfig;
  activeChild: ChildProcessWithoutNullStreams | null;
  providerSessionId?: string;
  activeListener: AgentEventListener | null;
  readonly pendingApprovals: Map<
    string,
    {
      readonly requestId: string;
      readonly actionDigest: string;
      readonly expiresAt: string;
      readonly input: Record<string, unknown>;
      readonly runId: string;
      readonly correlationId: string;
    }
  >;
  seq: number;
}

/**
 * Strictly policy-compliant adapter invoking the user's unmodified local `claude` binary
 * (Claude Pro/Max/Team/Enterprise subscription or Anthropic Console / `ANTHROPIC_API_KEY`).
 * Supports bidirectional `stream-json` control requests for mid-turn tool approvals.
 */
export class ClaudeCodeCliAdapter implements AgentAdapter {
  readonly runtimeId = 'claude';
  readonly displayName = 'Anthropic Claude Code';
  readonly protocol = 'claude-cli' as const;
  readonly source = 'builtin' as const;
  readonly subscriptionSupported = true;
  readonly loginCommand: readonly string[];

  readonly #command: string;
  readonly #apiKey?: string;
  #configDir: string | undefined = undefined;
  readonly #sessions = new Map<string, ClaudeSessionState>();

  constructor(options: ClaudeAdapterOptions = {}) {
    this.#command = options.command ?? 'claude';
    this.loginCommand = [this.#command, 'auth', 'login'];
    if (options.apiKey !== undefined) {
      this.#apiKey = options.apiKey;
    }
    if (options.configDir !== undefined) {
      this.#configDir = options.configDir;
    }
  }

  setProfileHome(homeDir: string | undefined): void {
    this.#configDir = homeDir !== undefined && homeDir.trim().length > 0 ? homeDir : undefined;
  }

  getProfileHome(): string | undefined {
    return this.#configDir;
  }

  discoverCapabilities(): CapabilityMatrix {
    return {
      runtimeId: this.runtimeId,
      streaming: true,
      structuredApprovals: true,
      cancellation: true,
      sessionResume: true,
      mcpSupport: true,
      isolationTier: 'protocol_gated',
    };
  }

  async healthCheck(): Promise<AgentHealth> {
    const base = await probeBinary(this.runtimeId, this.#command, ['--version']);
    const hasApiKeyEnv = Boolean(this.#apiKey || process.env.ANTHROPIC_API_KEY);
    if (base.status !== 'ready') {
      return {
        ...base,
        auth: {
          status: hasApiKeyEnv ? 'authenticated' : 'unknown',
          plan: 'Claude Pro / Max / Console',
          loginCommand: [...this.loginCommand],
        },
      };
    }

    const statusRes = await runShortCommand(this.#command, ['auth', 'status'], {
      timeoutMs: 3_500,
      ...(this.#configDir ? { env: { CLAUDE_CONFIG_DIR: this.#configDir } } : {}),
    });
    if (statusRes.errorCode === 'ETIMEDOUT') {
      return {
        ...base,
        auth: {
          status: hasApiKeyEnv ? 'authenticated' : 'unknown',
          plan: 'Claude Pro / Max / Console',
          loginCommand: [...this.loginCommand],
        },
      };
    }

    const auth = parseClaudeAuthStatus(
      statusRes.stdout,
      statusRes.exitCode,
      hasApiKeyEnv,
      this.#command,
    );
    if (auth.status === 'unauthenticated') {
      return {
        ...base,
        status: 'auth_required',
        ...(auth.loginHint ? { diagnostic: auth.loginHint } : {}),
        auth,
      };
    }
    return {
      ...base,
      auth,
    };
  }

  async listModelOptions(): Promise<AgentModelOption[]> {
    return [...DEFAULT_CLAUDE_MODELS];
  }

  async startLogin(): Promise<AgentLoginFlowResponse> {
    const cmd = this.#configDir
      ? ['env', `CLAUDE_CONFIG_DIR=${this.#configDir}`, this.#command, 'auth', 'login']
      : [...this.loginCommand];
    return {
      runtimeId: this.runtimeId,
      mode: 'terminal',
      command: cmd,
      instructions: `Run \`${cmd.join(' ')}\` in the terminal to sign in with your Claude Pro/Max/Team subscription or Anthropic Console.`,
    };
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSessionHandle> {
    this.#sessions.set(config.sessionId, {
      config,
      activeChild: null,
      activeListener: null,
      pendingApprovals: new Map(),
      seq: 0,
      ...(config.resumeProviderSessionId ? { providerSessionId: config.resumeProviderSessionId } : {}),
    });
    return {
      sessionId: config.sessionId,
      runtimeId: this.runtimeId,
      ...(config.resumeProviderSessionId ? { providerSessionId: config.resumeProviderSessionId } : {}),
    };
  }

  async sendMessage(
    sessionId: string,
    prompt: string,
    onEvent: AgentEventListener,
  ): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state) throw new Error(`Claude session not found: ${sessionId}`);

    state.activeListener = onEvent;
    const args = [
      '--print',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      mapPolicyToClaudePermissionMode(state.config.policyProfile),
      '--permission-prompt-tool',
      'stdio',
    ];
    if (state.config.model) {
      args.push('--model', state.config.model);
    }
    if (state.config.effort && ['low', 'medium', 'high', 'max'].includes(state.config.effort)) {
      args.push('--effort', state.config.effort);
    }
    if (state.providerSessionId) {
      args.push('--resume', state.providerSessionId);
    }

    const runId = `run_${crypto.randomUUID()}`;
    const correlationId = `cor_${sessionId}`;

    await new Promise<void>((resolve, reject) => {
      const child = spawn(this.#command, args, {
        cwd: state.config.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          ...(this.#apiKey ? { ANTHROPIC_API_KEY: this.#apiKey } : {}),
          ...(this.#configDir ? { CLAUDE_CONFIG_DIR: this.#configDir } : {}),
          ...(state.config.env ?? {}),
        },
        ...(process.platform === 'win32' && /\.(cmd|bat)$/iu.test(this.#command) ? { shell: true } : {}),
      });
      state.activeChild = child;
      child.stdin.on('error', () => undefined);

      let buf = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('{')) continue;

          try {
            const raw = JSON.parse(trimmed) as Record<string, unknown>;
            if (raw.type === 'control_request' && typeof raw.request_id === 'string') {
              const req = (raw.request ?? {}) as Record<string, unknown>;
              if (req.subtype === 'can_use_tool') {
                const toolName = typeof req.tool_name === 'string' ? req.tool_name : 'tool';
                const toolInput =
                  req.input && typeof req.input === 'object'
                    ? (req.input as Record<string, unknown>)
                    : {};
                const approvalId = `apr_${crypto.randomUUID()}`;
                const actionDigest = computeActionDigest({
                  sessionId,
                  category: 'process.exec',
                  target: toolName,
                  args: toolInput,
                });
                const expiresAt = new Date(Date.now() + 120_000).toISOString();
                state.pendingApprovals.set(approvalId, {
                  requestId: raw.request_id,
                  actionDigest,
                  expiresAt,
                  input: toolInput,
                  runId,
                  correlationId,
                });
                state.seq += 1;
                onEvent({
                  schemaVersion: SCHEMA_VERSION_V1,
                  eventId: `evt_${crypto.randomUUID()}`,
                  seq: state.seq,
                  correlationId,
                  sessionId,
                  runId,
                  timestamp: new Date().toISOString(),
                  type: 'approval.requested',
                  payload: {
                    approvalId,
                    actionDigest,
                    expiresAt,
                    toolName,
                    input: redactUnknown(toolInput),
                  },
                });
                continue;
              }
            }
          } catch {
            // Handled below
          }

          state.seq += 1;
          const ev = parseClaudeStreamLine(line, {
            sessionId,
            runId,
            correlationId,
            seq: state.seq,
          });
          if (ev) {
            if (typeof ev.payload.session_id === 'string') {
              state.providerSessionId = ev.payload.session_id;
            }
            onEvent(ev);
            if (ev.type === 'message.completed' || (ev.type === 'error' && ev.payload.type === 'result')) {
              try {
                child.stdin.end();
              } catch {
                // ignore
              }
            }
          } else {
            state.seq -= 1;
          }
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        state.activeChild = null;
        reject(err);
      });

      child.on('exit', (code, signal) => {
        state.activeChild = null;
        if (code === 0 || signal === 'SIGTERM' || signal === 'SIGKILL') {
          resolve();
          return;
        }
        reject(new Error(`Claude CLI failed (code=${code ?? 'null'}): ${stderr.trim()}`));
      });

      child.stdin.write(
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: prompt },
        }) + '\n',
      );
    });
  }

  async respondToApproval(sessionId: string, response: ApprovalResponseInput): Promise<void> {
    const state = this.#sessions.get(sessionId);
    const pending = state?.pendingApprovals.get(response.approvalId);
    if (!state?.activeChild || !pending) {
      throw new Error(`No pending Claude approval: ${response.approvalId}`);
    }

    const check = verifyApprovalBinding(
      {
        approvalId: response.approvalId,
        sessionId,
        actionDigest: response.actionDigest,
        expiresAt: pending.expiresAt,
        decision: response.decision,
        decidedBy: response.decidedBy,
      },
      sessionId,
      pending.actionDigest,
    );
    if (!check.ok && check.reason !== 'APPROVAL_DENIED') {
      throw new Error(check.reason);
    }

    state.pendingApprovals.delete(response.approvalId);
    state.activeChild.stdin.write(
      JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: pending.requestId,
          response:
            response.decision === 'allow'
              ? { behavior: 'allow', updatedInput: pending.input }
              : { behavior: 'deny', message: 'Denied by user in SapCode' },
        },
      }) + '\n',
    );

    state.seq += 1;
    state.activeListener?.({
      schemaVersion: SCHEMA_VERSION_V1,
      eventId: `evt_${crypto.randomUUID()}`,
      seq: state.seq,
      correlationId: pending.correlationId,
      sessionId,
      runId: pending.runId,
      timestamp: new Date().toISOString(),
      type: 'approval.resolved',
      payload: {
        approvalId: response.approvalId,
        decision: response.decision,
      },
    });
  }

  async cancel(sessionId: string): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state?.activeChild) return;
    state.activeChild.kill('SIGTERM');
    const timer = setTimeout(() => {
      if (state.activeChild && !state.activeChild.killed) {
        state.activeChild.kill('SIGKILL');
      }
    }, 500);
    timer.unref();
  }

  async dispose(sessionId: string): Promise<void> {
    await this.cancel(sessionId);
    this.#sessions.delete(sessionId);
  }
}
