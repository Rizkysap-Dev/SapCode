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
import { computeActionDigest, redactUnknown, verifyApprovalBinding } from '@sapcode/security';

export interface StrictAcpAdapterOptions {
  readonly runtimeId: string;
  readonly displayName: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly healthArgs?: readonly string[];
}

interface AcpSessionState {
  readonly config: AgentSessionConfig;
  child: ChildProcessWithoutNullStreams;
  providerSessionId?: string;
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
}

/**
 * Strict Agent Client Protocol (ACP) JSON-RPC 2.0 client over stdio.
 * Zero per-agent hacks: relies strictly on official ACP lifecycle & capability negotiation.
 */
export class StrictAcpAdapter implements AgentAdapter {
  readonly runtimeId: string;
  readonly displayName: string;
  readonly protocol = 'acp' as const;

  readonly #command: string;
  readonly #args: readonly string[];
  readonly #healthArgs: readonly string[];
  readonly #sessions = new Map<string, AcpSessionState>();

  constructor(options: StrictAcpAdapterOptions) {
    this.runtimeId = options.runtimeId;
    this.displayName = options.displayName;
    this.#command = options.command;
    this.#args = options.args ?? ['--acp'];
    this.#healthArgs = options.healthArgs ?? ['--version'];
  }

  discoverCapabilities(): CapabilityMatrix {
    return {
      runtimeId: this.runtimeId,
      streaming: true,
      structuredApprovals: true,
      cancellation: true,
      sessionResume: false,
      mcpSupport: true,
      isolationTier: 'protocol_gated',
    };
  }

  healthCheck(): Promise<AgentHealth> {
    return probeBinary(this.runtimeId, this.#command, this.#healthArgs);
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSessionHandle> {
    const child = spawn(this.#command, [...this.#args], {
      cwd: config.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...(config.env ?? {}) },
    });

    const state: AcpSessionState = {
      config,
      child,
      seq: 0,
      nextRpcId: 1,
      pendingRequests: new Map(),
      pendingApprovals: new Map(),
      activeListener: null,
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
          this.#handleIncoming(config.sessionId, state, msg);
        } catch {
          // Ignore malformed non-JSON line
        }
      }
    });

    child.on('exit', (code) => {
      for (const req of state.pendingRequests.values()) {
        req.reject(new Error(`ACP process exited (${code ?? 'null'})`));
      }
      state.pendingRequests.clear();
    });

    await this.#sendRequest(state, 'initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'sapcode', version: '0.1.0' },
      clientCapabilities: {},
    });

    const newSess = (await this.#sendRequest(state, 'session/new', {
      cwd: config.cwd,
      mcpServers: [],
    })) as { sessionId?: string } | undefined;

    if (newSess?.sessionId) {
      state.providerSessionId = newSess.sessionId;
    }

    return {
      sessionId: config.sessionId,
      runtimeId: this.runtimeId,
      ...(state.providerSessionId ? { providerSessionId: state.providerSessionId } : {}),
    };
  }

  async sendMessage(
    sessionId: string,
    prompt: string,
    onEvent: AgentEventListener,
  ): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state) throw new Error(`ACP session not found: ${sessionId}`);
    state.activeListener = onEvent;

    const result = await this.#sendRequest(state, 'session/prompt', {
      sessionId: state.providerSessionId ?? sessionId,
      prompt: [{ type: 'text', text: prompt }],
    });

    this.#emit(sessionId, state, 'message.completed', {
      result: redactUnknown(result),
    });
  }

  async respondToApproval(sessionId: string, response: ApprovalResponseInput): Promise<void> {
    const state = this.#sessions.get(sessionId);
    const pending = state?.pendingApprovals.get(response.approvalId);
    if (!state || !pending) {
      throw new Error(`No pending ACP approval: ${response.approvalId}`);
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
        result: {
          outcome:
            response.decision === 'allow'
              ? { outcome: 'selected', optionId: 'allow_once' }
              : { outcome: 'cancelled' },
        },
      }) + '\n',
    );
    this.#emit(sessionId, state, 'approval.resolved', {
      approvalId: response.approvalId,
      decision: response.decision,
    });
  }

  async cancel(sessionId: string): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state) return;
    if (state.child.exitCode === null) {
      state.child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: state.providerSessionId ?? sessionId },
        }) + '\n',
      );
      state.child.kill('SIGTERM');
    }
  }

  async dispose(sessionId: string): Promise<void> {
    await this.cancel(sessionId);
    this.#sessions.delete(sessionId);
  }

  #sendRequest(
    state: AcpSessionState,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const id = state.nextRpcId++;
    return new Promise((resolve, reject) => {
      state.pendingRequests.set(id, { resolve, reject });
      state.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  #handleIncoming(
    sessionId: string,
    state: AcpSessionState,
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

    const params = (msg.params ?? {}) as Record<string, unknown>;
    if ((typeof id === 'number' || typeof id === 'string') && method === 'session/request_permission') {
      const approvalId = `apr_${crypto.randomUUID()}`;
      const actionDigest = computeActionDigest({
        sessionId,
        category: 'process.exec',
        target: 'session/request_permission',
        args: params,
      });
      const expiresAt = new Date(Date.now() + 120_000).toISOString();
      state.pendingApprovals.set(approvalId, { rpcId: id, actionDigest, expiresAt });
      this.#emit(sessionId, state, 'approval.requested', {
        approvalId,
        actionDigest,
        expiresAt,
        request: redactUnknown(params),
      });
      return;
    }

    if (method === 'session/update') {
      this.#emit(sessionId, state, 'message.delta', redactUnknown(params) as Record<string, unknown>);
    }
  }

  #emit(
    sessionId: string,
    state: AcpSessionState,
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
