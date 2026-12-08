import crypto from 'node:crypto';
import type {
  AgentHealth,
  CapabilityMatrix,
  EventEnvelopeV1,
} from '@sapcode/contracts';
import { SCHEMA_VERSION_V1 } from '@sapcode/contracts';
import { computeActionDigest, verifyApprovalBinding } from '@sapcode/security';
import type {
  AgentAdapter,
  AgentEventListener,
  AgentSessionConfig,
  AgentSessionHandle,
  ApprovalResponseInput,
} from './types.js';

export interface ReplayTurnFixture {
  readonly events: readonly Omit<EventEnvelopeV1, 'schemaVersion' | 'eventId' | 'seq' | 'sessionId' | 'timestamp'>[];
  readonly pendingApproval?: {
    readonly approvalId: string;
    readonly target: string;
    readonly args: Record<string, unknown>;
  };
}

/**
 * Deterministic replay adapter strictly for contract testing and CI.
 * Explicitly declares `protocol: "replay-fixture"` and never impersonates a live provider.
 */
export class ReplayFixtureAdapter implements AgentAdapter {
  readonly runtimeId = 'replay-fixture';
  readonly displayName = 'Replay Fixture (Deterministic CI)';
  readonly protocol = 'replay-fixture' as const;

  readonly #sessions = new Map<
    string,
    {
      seq: number;
      cancelled: boolean;
      pendingApproval?: {
        readonly approvalId: string;
        readonly actionDigest: string;
        readonly expiresAt: string;
        resolve: (decision: 'allow' | 'deny') => void;
      };
    }
  >();
  readonly #fixture: ReplayTurnFixture;

  constructor(fixture: ReplayTurnFixture) {
    this.#fixture = fixture;
  }

  discoverCapabilities(): CapabilityMatrix {
    return {
      runtimeId: this.runtimeId,
      streaming: true,
      structuredApprovals: true,
      cancellation: true,
      sessionResume: false,
      mcpSupport: false,
      isolationTier: 'protocol_gated',
    };
  }

  async healthCheck(): Promise<AgentHealth> {
    return {
      runtimeId: this.runtimeId,
      status: 'ready',
      version: 'fixture-1.0',
    };
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSessionHandle> {
    this.#sessions.set(config.sessionId, { seq: 0, cancelled: false });
    return { sessionId: config.sessionId, runtimeId: this.runtimeId };
  }

  async sendMessage(
    sessionId: string,
    _prompt: string,
    onEvent: AgentEventListener,
  ): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state) throw new Error(`Session not found: ${sessionId}`);
    state.cancelled = false;

    for (const item of this.#fixture.events) {
      if (state.cancelled) {
        state.seq += 1;
        onEvent({
          schemaVersion: SCHEMA_VERSION_V1,
          eventId: `evt_${crypto.randomUUID()}`,
          seq: state.seq,
          correlationId: item.correlationId,
          sessionId,
          runId: item.runId,
          timestamp: new Date().toISOString(),
          type: 'session.status',
          payload: { status: 'cancelled' },
        });
        return;
      }

      state.seq += 1;
      onEvent({
        schemaVersion: SCHEMA_VERSION_V1,
        eventId: `evt_${crypto.randomUUID()}`,
        seq: state.seq,
        correlationId: item.correlationId,
        sessionId,
        runId: item.runId,
        timestamp: new Date().toISOString(),
        type: item.type,
        payload: item.payload,
      });
    }

    if (this.#fixture.pendingApproval && !state.cancelled) {
      const actionDigest = computeActionDigest({
        sessionId,
        category: 'process.exec',
        target: this.#fixture.pendingApproval.target,
        args: this.#fixture.pendingApproval.args,
      });
      const expiresAt = new Date(Date.now() + 60_000).toISOString();

      const decision = await new Promise<'allow' | 'deny'>((resolve) => {
        state.pendingApproval = {
          approvalId: this.#fixture.pendingApproval!.approvalId,
          actionDigest,
          expiresAt,
          resolve,
        };
        state.seq += 1;
        onEvent({
          schemaVersion: SCHEMA_VERSION_V1,
          eventId: `evt_${crypto.randomUUID()}`,
          seq: state.seq,
          correlationId: 'cor_replay',
          sessionId,
          runId: 'run_replay',
          timestamp: new Date().toISOString(),
          type: 'approval.requested',
          payload: {
            approvalId: this.#fixture.pendingApproval!.approvalId,
            actionDigest,
            expiresAt,
            target: this.#fixture.pendingApproval!.target,
          },
        });
      });

      state.seq += 1;
      onEvent({
        schemaVersion: SCHEMA_VERSION_V1,
        eventId: `evt_${crypto.randomUUID()}`,
        seq: state.seq,
        correlationId: 'cor_replay',
        sessionId,
        runId: 'run_replay',
        timestamp: new Date().toISOString(),
        type: 'approval.resolved',
        payload: { decision },
      });
    }
  }

  async respondToApproval(sessionId: string, response: ApprovalResponseInput): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state?.pendingApproval) {
      throw new Error(`No pending approval for session ${sessionId}`);
    }
    const check = verifyApprovalBinding(
      {
        approvalId: response.approvalId,
        sessionId,
        actionDigest: response.actionDigest,
        expiresAt: state.pendingApproval.expiresAt,
        decision: response.decision,
        decidedBy: response.decidedBy,
      },
      sessionId,
      state.pendingApproval.actionDigest,
    );
    if (!check.ok && check.reason !== 'APPROVAL_DENIED') {
      throw new Error(check.reason);
    }
    const resolver = state.pendingApproval.resolve;
    delete state.pendingApproval;
    resolver(response.decision);
  }

  async cancel(sessionId: string): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state) return;
    state.cancelled = true;
    if (state.pendingApproval) {
      const resolver = state.pendingApproval.resolve;
      delete state.pendingApproval;
      resolver('deny');
    }
  }

  async dispose(sessionId: string): Promise<void> {
    await this.cancel(sessionId);
    this.#sessions.delete(sessionId);
  }
}
