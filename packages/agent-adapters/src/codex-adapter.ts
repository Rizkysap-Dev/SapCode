import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import type {
  AgentHealth,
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

export interface CodexAdapterOptions {
  readonly command?: string;
  readonly codexHome?: string;
}

interface CodexSessionState {
  readonly config: AgentSessionConfig;
  child: ChildProcessWithoutNullStreams | null;
  threadId: string | null;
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

  readonly #command: string;
  readonly #codexHome?: string;
  readonly #sessions = new Map<string, CodexSessionState>();

  constructor(options: CodexAdapterOptions = {}) {
    this.#command = options.command ?? 'codex';
    if (options.codexHome !== undefined) {
      this.#codexHome = options.codexHome;
    }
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

  healthCheck(): Promise<AgentHealth> {
    return probeBinary(this.runtimeId, this.#command, ['--version']);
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
          params: { clientInfo: { name: 'sapcode', version: '0.1.0' } },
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
    });

    const state: CodexSessionState = {
      config,
      child,
      threadId: null,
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
      clientInfo: { name: 'sapcode', version: '0.1.0' },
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
      await this.#sendRpcRequest(state, 'turn/start', {
        threadId: state.threadId,
        cwd: state.config.cwd,
        input: [{ type: 'text', text: prompt }],
        ...(state.config.model ? { model: state.config.model } : {}),
      });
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
