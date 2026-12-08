import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import type {
  AgentHealth,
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
} from '@sapcode/agent-core';
import { redactSecrets, redactUnknown } from '@sapcode/security';

export interface ClaudeAdapterOptions {
  readonly command?: string;
  readonly apiKey?: string;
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
  if (rawType === 'system' || rawType === 'rate_limit_event') {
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

/**
 * Strictly policy-compliant adapter invoking the user's unmodified local `claude` binary
 * or explicit `ANTHROPIC_API_KEY`. Never bundles proprietary CLIs or harvests consumer OAuth tokens.
 */
export class ClaudeCodeCliAdapter implements AgentAdapter {
  readonly runtimeId = 'claude';
  readonly displayName = 'Anthropic Claude Code';
  readonly protocol = 'claude-cli' as const;

  readonly #command: string;
  readonly #apiKey?: string;
  readonly #sessions = new Map<
    string,
    {
      readonly config: AgentSessionConfig;
      activeChild: ChildProcess | null;
      providerSessionId?: string;
      seq: number;
    }
  >();

  constructor(options: ClaudeAdapterOptions = {}) {
    this.#command = options.command ?? 'claude';
    if (options.apiKey !== undefined) {
      this.#apiKey = options.apiKey;
    }
  }

  discoverCapabilities(): CapabilityMatrix {
    return {
      runtimeId: this.runtimeId,
      streaming: true,
      structuredApprovals: false, // Print/headless CLI mode requires permission-mode upfront or interactive PTY
      cancellation: true,
      sessionResume: true,
      mcpSupport: true,
      isolationTier: 'protocol_gated',
    };
  }

  healthCheck(): Promise<AgentHealth> {
    return probeBinary(this.runtimeId, this.#command, ['--version']);
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSessionHandle> {
    this.#sessions.set(config.sessionId, {
      config,
      activeChild: null,
      seq: 0,
    });
    return { sessionId: config.sessionId, runtimeId: this.runtimeId };
  }

  async sendMessage(
    sessionId: string,
    prompt: string,
    onEvent: AgentEventListener,
  ): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state) throw new Error(`Claude session not found: ${sessionId}`);

    const args = [
      '--print',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      mapPolicyToClaudePermissionMode(state.config.policyProfile),
    ];
    if (state.config.model) {
      args.push('--model', state.config.model);
    }
    if (state.providerSessionId) {
      args.push('--resume', state.providerSessionId);
    }
    args.push(prompt);

    const runId = `run_${crypto.randomUUID()}`;
    const correlationId = `cor_${sessionId}`;

    await new Promise<void>((resolve, reject) => {
      const child = spawn(this.#command, args, {
        cwd: state.config.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          ...(this.#apiKey ? { ANTHROPIC_API_KEY: this.#apiKey } : {}),
          ...(state.config.env ?? {}),
        },
      });
      state.activeChild = child;

      let buf = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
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
    });
  }

  async respondToApproval(): Promise<void> {
    throw new Error('ClaudeCodeCliAdapter headless stream-json mode does not accept mid-turn approvals');
  }

  async cancel(sessionId: string): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state?.activeChild) return;
    state.activeChild.kill('SIGTERM');
    setTimeout(() => {
      if (state.activeChild && !state.activeChild.killed) {
        state.activeChild.kill('SIGKILL');
      }
    }, 500);
  }

  async dispose(sessionId: string): Promise<void> {
    await this.cancel(sessionId);
    this.#sessions.delete(sessionId);
  }
}
