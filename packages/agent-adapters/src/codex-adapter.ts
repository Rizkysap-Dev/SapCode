import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import type {
  AgentAuthInfo,
  AgentHealth,
  AgentLoginFlowResponse,
  AgentModelOption,
  AgentUsageWindow,
  CapabilityMatrix,
  EventEnvelopeV1,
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

export interface CodexAdapterOptions {
  readonly command?: string;
  readonly codexHome?: string;
}

const DEFAULT_CODEX_MODELS: readonly AgentModelOption[] = [
  { id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex', efforts: ['low', 'medium', 'high', 'xhigh'], isDefault: true },
  { id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'o3', name: 'o3', efforts: ['low', 'medium', 'high'] },
  { id: 'o4-mini', name: 'o4-mini', efforts: ['low', 'medium', 'high'] },
];

export function parseCodexLoginStatus(
  stdout: string,
  stderr: string,
  exitCode: number | null,
  command = 'codex',
): AgentAuthInfo {
  const combined = `${stdout}\n${stderr}`.trim();
  const loginCommand = [command, 'login'];
  if (
    /not logged in|logged out|login required|unauthenticated|missing auth/iu.test(combined) ||
    (exitCode !== 0 && exitCode !== null)
  ) {
    return {
      status: 'unauthenticated',
      plan: 'ChatGPT Subscription / API Key',
      loginCommand,
      loginHint: 'Run `codex login` to sign in with your ChatGPT account or OpenAI API key.',
    };
  }
  if (/logged in using chatgpt/iu.test(combined)) {
    return {
      status: 'authenticated',
      method: 'chatgpt',
      plan: 'ChatGPT Subscription',
      loginCommand,
    };
  }
  if (/logged in using api key/iu.test(combined) || /\blogged in\b/iu.test(combined)) {
    return {
      status: 'authenticated',
      method: 'api_key',
      plan: 'OpenAI API Key',
      loginCommand,
    };
  }
  return {
    status: 'unknown',
    plan: 'ChatGPT Subscription / API Key',
    loginCommand,
  };
}

function isoFromEpochSeconds(val: unknown): string | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return undefined;
  return new Date(val * 1000).toISOString();
}

export function parseCodexRateLimits(raw: unknown): AgentUsageWindow[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as {
    readonly rateLimitsByLimitId?: Record<string, Record<string, unknown>>;
    readonly rateLimits?: Record<string, unknown>;
    readonly primary?: Record<string, unknown>;
    readonly secondary?: Record<string, unknown>;
  };
  const snap = (obj.rateLimitsByLimitId?.codex ?? obj.rateLimits ?? obj) as Record<string, unknown>;
  const windows: AgentUsageWindow[] = [];
  for (const [id, label] of [
    ['primary', 'Codex · Session'],
    ['secondary', 'Codex · Weekly'],
  ] as const) {
    const win = snap[id] as { usedPercent?: unknown; resetsAt?: unknown; windowDurationMins?: unknown } | undefined;
    if (!win || typeof win.usedPercent !== 'number' || !Number.isFinite(win.usedPercent)) continue;
    const resetsAt = isoFromEpochSeconds(win.resetsAt);
    const durMins = typeof win.windowDurationMins === 'number' ? win.windowDurationMins : undefined;
    const derivedLabel =
      durMins !== undefined && durMins >= 30 * 24 * 60
        ? 'Codex · Monthly'
        : durMins !== undefined && durMins >= 7 * 24 * 60
          ? 'Codex · Weekly'
          : label;
    windows.push({
      id,
      label: derivedLabel,
      usedPercent: Math.max(0, Math.min(100, Math.round(win.usedPercent))),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    });
  }
  const indiv = snap.individualLimit as { remainingPercent?: unknown; resetsAt?: unknown } | undefined;
  if (indiv && typeof indiv.remainingPercent === 'number' && Number.isFinite(indiv.remainingPercent)) {
    const resetsAt = isoFromEpochSeconds(indiv.resetsAt);
    windows.push({
      id: 'individual',
      label: 'Codex · Monthly Credit',
      usedPercent: Math.max(0, Math.min(100, Math.round(100 - indiv.remainingPercent))),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    });
  }
  return windows;
}

export function parseCodexModelList(raw: unknown): AgentModelOption[] {
  if (!raw || typeof raw !== 'object') return [];
  const items = (raw as { data?: unknown }).data;
  if (!Array.isArray(items)) return [];
  const models: AgentModelOption[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as {
      id?: unknown;
      model?: unknown;
      slug?: unknown;
      displayName?: unknown;
      name?: unknown;
      isDefault?: unknown;
      supportedReasoningEfforts?: unknown;
    };
    const idRaw =
      typeof rec.id === 'string'
        ? rec.id
        : typeof rec.model === 'string'
          ? rec.model
          : typeof rec.slug === 'string'
            ? rec.slug
            : '';
    const id = idRaw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name =
      typeof rec.displayName === 'string' && rec.displayName.trim()
        ? rec.displayName.trim()
        : typeof rec.name === 'string' && rec.name.trim()
          ? rec.name.trim()
          : id;
    const efforts = Array.isArray(rec.supportedReasoningEfforts)
      ? rec.supportedReasoningEfforts
          .map((e) =>
            typeof e === 'string'
              ? e
              : e && typeof e === 'object' && typeof (e as { reasoningEffort?: unknown }).reasoningEffort === 'string'
                ? (e as { reasoningEffort: string }).reasoningEffort
                : '',
          )
          .filter((e): e is string => e.length > 0)
      : undefined;
    models.push({
      id,
      name,
      ...(efforts && efforts.length > 0 ? { efforts } : {}),
      ...(rec.isDefault === true ? { isDefault: true } : {}),
    });
  }
  return models;
}

interface CodexSessionState {
  readonly config: AgentSessionConfig;
  child: ChildProcessWithoutNullStreams | null;
  threadId: string | null;
  turnId: string | null;
  cancelled: boolean;
  seq: number;
  nextRpcId: number;
  pendingRequests: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>;
  pendingApprovals: Map<
    string,
    {
      readonly rpcId: string | number;
      readonly actionDigest: string;
      readonly expiresAt: string;
    }
  >;
  activeListener: AgentEventListener | null;
  activeTurnDone: { resolve: () => void; reject: (e: Error) => void } | null;
}

export class CodexAppServerAdapter implements AgentAdapter {
  readonly runtimeId = 'codex';
  readonly displayName = 'OpenAI Codex';
  readonly protocol = 'codex-app-server' as const;
  readonly source = 'builtin' as const;
  readonly subscriptionSupported = true;
  readonly loginCommand: readonly string[];

  readonly #command: string;
  #codexHome: string | undefined = undefined;
  readonly #sessions = new Map<string, CodexSessionState>();

  constructor(options: CodexAdapterOptions = {}) {
    this.#command = options.command ?? 'codex';
    this.loginCommand = [this.#command, 'login'];
    if (options.codexHome !== undefined) {
      this.#codexHome = options.codexHome;
    }
  }

  setProfileHome(homeDir: string | undefined): void {
    this.#codexHome = homeDir !== undefined && homeDir.trim().length > 0 ? homeDir : undefined;
  }

  getProfileHome(): string | undefined {
    return this.#codexHome;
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
    if (base.status !== 'ready') {
      return {
        ...base,
        auth: {
          status: 'unknown',
          plan: 'ChatGPT Subscription / API Key',
          loginCommand: [...this.loginCommand],
        },
      };
    }

    const statusRes = await runShortCommand(this.#command, ['login', 'status'], {
      timeoutMs: 3_000,
      ...(this.#codexHome ? { env: { CODEX_HOME: this.#codexHome } } : {}),
    });
    if (statusRes.errorCode === 'ETIMEDOUT') {
      return {
        ...base,
        auth: {
          status: 'unknown',
          plan: 'ChatGPT Subscription / API Key',
          loginCommand: [...this.loginCommand],
        },
      };
    }
    const auth = parseCodexLoginStatus(
      statusRes.stdout,
      statusRes.stderr,
      statusRes.exitCode,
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

  async #runOneShotRpc(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 5_000,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.#command, ['app-server', '--listen', 'stdio://'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          ...(this.#codexHome ? { CODEX_HOME: this.#codexHome } : {}),
        },
        ...(process.platform === 'win32' && /\.(cmd|bat)$/iu.test(this.#command) ? { shell: true } : {}),
      });
      let buf = '';
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        if (child.exitCode === null && !child.killed) {
          child.kill('SIGTERM');
          const hard = setTimeout(() => {
            if (child.exitCode === null && !child.killed) child.kill('SIGKILL');
          }, 400);
          hard.unref();
        }
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`Codex RPC ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('{')) continue;
          try {
            const msg = JSON.parse(trimmed) as { id?: unknown; result?: unknown; error?: unknown };
            if (msg.id === 1) {
              child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n');
              child.stdin.write(
                JSON.stringify({ jsonrpc: '2.0', id: 2, method, params }) + '\n',
              );
            } else if (msg.id === 2) {
              if (settled) return;
              settled = true;
              cleanup();
              if (msg.error !== undefined) {
                reject(new Error(JSON.stringify(msg.error)));
              } else {
                resolve(msg.result);
              }
              return;
            }
          } catch {
            // Wait for valid JSON line
          }
        }
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });

      child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { clientInfo: { name: 'sapcode', version: '0.2.1' } },
        }) + '\n',
      );
    });
  }

  async listModelOptions(): Promise<AgentModelOption[]> {
    try {
      const result = await this.#runOneShotRpc('model/list', {}, 5_000);
      const parsed = parseCodexModelList(result);
      if (parsed.length > 0) return parsed;
    } catch {
      // Fallback to curated models if CLI is missing or offline
    }
    return [...DEFAULT_CODEX_MODELS];
  }

  async readUsageLimits(): Promise<AgentUsageWindow[]> {
    try {
      const result = await this.#runOneShotRpc('account/rateLimits/read', {}, 5_000);
      return parseCodexRateLimits(result);
    } catch {
      return [];
    }
  }

  async startLogin(): Promise<AgentLoginFlowResponse> {
    const cmd = this.#codexHome
      ? ['env', `CODEX_HOME=${this.#codexHome}`, this.#command, 'login']
      : [...this.loginCommand];
    return {
      runtimeId: this.runtimeId,
      mode: 'terminal',
      command: cmd,
      instructions: `Run \`${cmd.join(' ')}\` in the terminal to sign in with your ChatGPT Plus/Pro/Team subscription or OpenAI API key.`,
    };
  }

  async steerTurn(sessionId: string, prompt: string): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state?.child || !state.threadId || !state.turnId) {
      throw new Error(`No active Codex turn to steer for session: ${sessionId}`);
    }
    await this.#sendRpcRequest(state, 'turn/steer', {
      threadId: state.threadId,
      turnId: state.turnId,
      input: [{ type: 'text', text: prompt }],
    });
  }

  async probeInitialize(cwd: string, timeoutMs = 5_000): Promise<{
    readonly ok: boolean;
    readonly result?: Record<string, unknown>;
    readonly error?: string;
  }> {
    return new Promise((resolve) => {
      const child = spawn(this.#command, ['app-server', '--listen', 'stdio://'], {
        cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          ...(this.#codexHome ? { CODEX_HOME: this.#codexHome } : {}),
        },
        ...(process.platform === 'win32' && /\.(cmd|bat)$/iu.test(this.#command) ? { shell: true } : {}),
      });

      let buf = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill('SIGKILL');
        resolve({ ok: false, error: `Timed out after ${timeoutMs}ms` });
      }, timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        for (const line of buf.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('{')) continue;
          try {
            const msg = JSON.parse(trimmed) as { id?: unknown; result?: Record<string, unknown> };
            if (msg.id === 1 && msg.result) {
              settled = true;
              clearTimeout(timer);
              child.kill('SIGTERM');
              resolve({ ok: true, result: msg.result });
              return;
            }
          } catch {
            // Wait for complete line
          }
        }
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, error: err.message });
      });

      child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { clientInfo: { name: 'sapcode', version: '0.2.1' } },
        }) + '\n',
      );
    });
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSessionHandle> {
    const child = spawn(this.#command, ['app-server', '--listen', 'stdio://'], {
      cwd: config.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...(this.#codexHome ? { CODEX_HOME: this.#codexHome } : {}),
        ...(config.env ?? {}),
      },
      ...(process.platform === 'win32' && /\.(cmd|bat)$/iu.test(this.#command) ? { shell: true } : {}),
    });

    const state: CodexSessionState = {
      config,
      child,
      threadId: null,
      turnId: null,
      cancelled: false,
      seq: 0,
      nextRpcId: 1,
      pendingRequests: new Map(),
      pendingApprovals: new Map(),
      activeListener: null,
      activeTurnDone: null,
    };
    this.#sessions.set(config.sessionId, state);

    let buffer = '';
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          const msg = JSON.parse(trimmed) as Record<string, unknown>;
          this.#handleRpcMessage(config.sessionId, state, msg);
        } catch {
          // Ignore non-JSON noise
        }
      }
    });

    child.on('error', (err) => {
      for (const p of state.pendingRequests.values()) {
        p.reject(err);
      }
      state.pendingRequests.clear();
      const done = state.activeTurnDone;
      state.activeTurnDone = null;
      done?.reject(err);
      state.child = null;
    });

    child.on('exit', (code) => {
      const exitErr = new Error(`Codex app-server exited (${code ?? 'null'})`);
      for (const p of state.pendingRequests.values()) {
        p.reject(exitErr);
      }
      state.pendingRequests.clear();
      const done = state.activeTurnDone;
      state.activeTurnDone = null;
      if (done) {
        if (state.cancelled) {
          done.resolve();
        } else {
          done.reject(exitErr);
        }
      }
      state.child = null;
    });

    await this.#sendRpcRequest(state, 'initialize', {
      clientInfo: { name: 'sapcode', version: '0.2.1' },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n');

    const threadRes = (await this.#sendRpcRequest(state, 'thread/start', {
      cwd: config.cwd,
      ...(config.model ? { model: config.model } : {}),
    })) as { thread?: { id?: unknown }; threadId?: unknown } | undefined;

    const extractedThreadId =
      typeof threadRes?.thread?.id === 'string'
        ? threadRes.thread.id
        : typeof threadRes?.threadId === 'string'
          ? threadRes.threadId
          : null;
    state.threadId = extractedThreadId;

    return {
      sessionId: config.sessionId,
      runtimeId: this.runtimeId,
      ...(state.threadId ? { providerSessionId: state.threadId } : {}),
    };
  }

  async sendMessage(
    sessionId: string,
    prompt: string,
    onEvent: AgentEventListener,
  ): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state?.child || !state.threadId) {
      throw new Error(`Codex session not active: ${sessionId}`);
    }
    state.cancelled = false;
    state.activeListener = onEvent;

    const turnDonePromise = new Promise<void>((resolve, reject) => {
      state.activeTurnDone = { resolve, reject };
    });

    try {
      const turnRes = (await this.#sendRpcRequest(state, 'turn/start', {
        threadId: state.threadId,
        cwd: state.config.cwd,
        input: [{ type: 'text', text: prompt }],
        ...(state.config.model ? { model: state.config.model } : {}),
        ...(state.config.effort ? { reasoningEffort: state.config.effort } : {}),
      })) as { turn?: { id?: unknown }; turnId?: unknown } | undefined;
      const startedTurnId =
        typeof turnRes?.turn?.id === 'string'
          ? turnRes.turn.id
          : typeof turnRes?.turnId === 'string'
            ? turnRes.turnId
            : null;
      if (startedTurnId) {
        state.turnId = startedTurnId;
      }
    } catch (err) {
      state.activeTurnDone = null;
      throw err;
    }

    await turnDonePromise;
  }

  async respondToApproval(sessionId: string, response: ApprovalResponseInput): Promise<void> {
    const state = this.#sessions.get(sessionId);
    const pending = state?.pendingApprovals.get(response.approvalId);
    if (!state?.child || !pending) {
      throw new Error(`Pending Codex approval not found: ${response.approvalId}`);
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
    state.child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: pending.rpcId,
        result: { decision: response.decision === 'allow' ? 'accept' : 'decline' },
      }) + '\n',
    );
  }

  async cancel(sessionId: string): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state) return;
    state.cancelled = true;
    const done = state.activeTurnDone;
    state.activeTurnDone = null;
    done?.resolve();
    if (!state.child) return;
    state.child.kill('SIGTERM');
    const killTimer = setTimeout(() => {
      if (state.child && !state.child.killed) {
        state.child.kill('SIGKILL');
      }
    }, 500);
    killTimer.unref();
  }

  async dispose(sessionId: string): Promise<void> {
    await this.cancel(sessionId);
    this.#sessions.delete(sessionId);
  }

  #sendRpcRequest(
    state: CodexSessionState,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    if (!state.child) {
      return Promise.reject(new Error('Codex child process is not running'));
    }
    const id = state.nextRpcId++;
    return new Promise((resolve, reject) => {
      state.pendingRequests.set(id, { resolve, reject });
      state.child?.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  #handleRpcMessage(
    sessionId: string,
    state: CodexSessionState,
    msg: Record<string, unknown>,
  ): void {
    const id = msg.id;
    const method = typeof msg.method === 'string' ? msg.method : undefined;

    if ((typeof id === 'number' || typeof id === 'string') && !method) {
      const numericId = typeof id === 'number' ? id : Number(id);
      const pending = state.pendingRequests.get(numericId);
      if (pending) {
        state.pendingRequests.delete(numericId);
        if (msg.error !== undefined) {
          pending.reject(new Error(JSON.stringify(msg.error)));
        } else {
          pending.resolve(msg.result);
        }
      }
      return;
    }

    if (!method) return;
    const params = (msg.params ?? {}) as Record<string, unknown>;

    if ((typeof id === 'number' || typeof id === 'string') && method.includes('approval')) {
      if (!state.activeListener) return;
      const approvalId = `apr_${crypto.randomUUID()}`;
      const actionDigest = computeActionDigest({
        sessionId,
        category: 'process.exec',
        target: method,
        args: params,
      });
      const expiresAt = new Date(Date.now() + 120_000).toISOString();
      state.pendingApprovals.set(approvalId, { rpcId: id, actionDigest, expiresAt });
      this.#emit(sessionId, state, 'approval.requested', {
        approvalId,
        actionDigest,
        expiresAt,
        method,
        params: redactUnknown(params),
      });
      return;
    }

    if (method === 'turn/completed') {
      state.turnId = null;
      const turnObj = params.turn as { status?: unknown; error?: unknown } | undefined;
      if (turnObj?.status === 'failed' && state.activeListener) {
        this.#emit(sessionId, state, 'error', redactUnknown(params) as Record<string, unknown>);
      }
      const done = state.activeTurnDone;
      state.activeTurnDone = null;
      done?.resolve();
      return;
    }

    if (!state.activeListener) return;

    if (method === 'item/agentMessage/delta') {
      this.#emit(sessionId, state, 'message.delta', redactUnknown(params) as Record<string, unknown>);
      return;
    }

    if (method === 'item/completed') {
      const itemObj = params.item as { type?: unknown; text?: unknown } | undefined;
      if (itemObj?.type === 'agentMessage' && typeof itemObj.text === 'string') {
        const redacted = redactUnknown(params) as Record<string, unknown>;
        this.#emit(sessionId, state, 'message.completed', {
          ...redacted,
          text: redactSecrets(itemObj.text),
        });
        return;
      }
      this.#emit(sessionId, state, 'tool.completed', redactUnknown(params) as Record<string, unknown>);
      return;
    }

    const type: EventEnvelopeV1['type'] = method.includes('completed')
      ? 'tool.completed'
      : method.includes('delta')
        ? 'message.delta'
        : 'tool.started';

    this.#emit(sessionId, state, type, redactUnknown(params) as Record<string, unknown>);
  }

  #emit(
    sessionId: string,
    state: CodexSessionState,
    type: EventEnvelopeV1['type'],
    payload: Record<string, unknown>,
  ): void {
    state.seq += 1;
    state.activeListener?.({
      schemaVersion: SCHEMA_VERSION_V1,
      eventId: `evt_${crypto.randomUUID()}`,
      seq: state.seq,
      correlationId: `cor_${sessionId}`,
      sessionId,
      runId: `run_${sessionId}`,
      timestamp: new Date().toISOString(),
      type,
      payload,
    });
  }
}
