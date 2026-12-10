import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentHistoryMessage, AgentRegistry, AgentSendOptions } from '@sapcode/agent-core';
import { createHiddenCheckpoint } from '@sapcode/git';
import type {
  ApprovalDecisionInput,
  EventEnvelopeV1,
  SendTurnInput,
  Session,
  SessionStatus,
} from '@sapcode/contracts';
import { redactSecrets, verifyApprovalBinding } from '@sapcode/security';
import type { StorageClient } from '@sapcode/storage';
import { buildProjectContextBlock } from './context-builder.js';
import { memoryHitsToContextEntries, searchScopedMemory } from './memory-service.js';
import { loadActiveSkillInstructions } from './skills-manager.js';
import { readWorkspaceFile } from './workspace-files.js';

export function isGenericSessionTitle(title: string): boolean {
  const trimmed = title.trim();
  return /^(?:(?:codex|claude|antigravity|cursor|gemini|opencode|kiro|copilot|new|untitled)\s+thread|new\s+session|thread\s*#?\d+|session\s*#?\d+)$/iu.test(
    trimmed,
  );
}

export function synthesizeThreadTitle(prompt: string): string {
  const cleaned = redactSecrets(prompt)
    .replace(/@[^\s@]+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!cleaned) return 'Agent Session';
  const firstSentence = cleaned.split(/[.!?\n]/u)[0]?.trim() || cleaned;
  const candidate = firstSentence.length >= 6 ? firstSentence : cleaned;
  return candidate.length > 56 ? `${candidate.slice(0, 55)}…` : candidate;
}

export type SessionRunnerErrorCode =
  | 'SESSION_NOT_FOUND'
  | 'SESSION_NOT_INTERRUPTED'
  | 'PROJECT_NOT_FOUND'
  | 'TURN_ALREADY_ACTIVE'
  | 'TURN_NOT_ACTIVE'
  | 'STEER_UNSUPPORTED'
  | 'AGENT_NOT_FOUND'
  | 'APPROVAL_NOT_FOUND'
  | 'APPROVAL_DIGEST_MISMATCH';

export class SessionRunnerError extends Error {
  readonly code: SessionRunnerErrorCode;

  constructor(code: SessionRunnerErrorCode, message: string) {
    super(message);
    this.name = 'SessionRunnerError';
    this.code = code;
  }
}

interface ActiveTurn {
  readonly runId: string;
  readonly correlationId: string;
  readonly runtimeId: string;
  cancelled: boolean;
  finalStatus?: SessionStatus;
  promise: Promise<void>;
}

interface PendingApproval {
  readonly approvalId: string;
  readonly actionDigest: string;
  readonly runId: string;
  readonly correlationId: string;
  readonly expiresAt: string;
}

export class SessionRunner {
  readonly #storage: StorageClient;
  readonly #agentRegistry: AgentRegistry;
  readonly #onEvent: (sessionId: string, event: EventEnvelopeV1) => void;
  readonly #activeTurns = new Map<string, ActiveTurn>();
  readonly #ensuredSessions = new Set<string>();
  readonly #pendingApprovals = new Map<string, PendingApproval>();
  readonly #persistQueues = new Map<string, Promise<void>>();

  constructor(options: {
    readonly storage: StorageClient;
    readonly agentRegistry: AgentRegistry;
    readonly onEvent: (sessionId: string, event: EventEnvelopeV1) => void;
  }) {
    this.#storage = options.storage;
    this.#agentRegistry = options.agentRegistry;
    this.#onEvent = options.onEvent;
  }

  async startTurn(
    sessionId: string,
    input: SendTurnInput,
    overrides: { readonly systemInstructions?: string; readonly cwdOverride?: string } = {},
  ): Promise<{ readonly accepted: true; readonly sessionId: string; readonly runId: string; readonly runtimeId: string }> {
    if (this.#activeTurns.has(sessionId)) {
      throw new SessionRunnerError('TURN_ALREADY_ACTIVE', `Session ${sessionId} already has an active turn`);
    }

    const session = await this.#storage.getSession(sessionId);
    if (!session) {
      throw new SessionRunnerError('SESSION_NOT_FOUND', `Session not found: ${sessionId}`);
    }

    const project = await this.#storage.getProject(session.projectId);
    if (!project) {
      throw new SessionRunnerError('PROJECT_NOT_FOUND', `Project not found: ${session.projectId}`);
    }

    const requestedRuntime =
      input.runtimeId ??
      (session.runtimeId !== 'unassigned' ? session.runtimeId : undefined) ??
      this.#agentRegistry.list()[0]?.runtimeId;

    const adapter = requestedRuntime ? this.#agentRegistry.get(requestedRuntime) : undefined;
    if (!adapter) {
      throw new SessionRunnerError(
        'AGENT_NOT_FOUND',
        `No registered adapter found for runtime: ${requestedRuntime ?? 'none'}`,
      );
    }

    const runId = `run_${crypto.randomUUID()}`;
    const correlationId = `cor_${crypto.randomUUID()}`;

    let autoTitle: string | undefined;
    if (isGenericSessionTitle(session.title)) {
      const existingEvents = await this.#storage.listEventsAfter(sessionId, 0);
      const hasPriorUserMsg = existingEvents.some(
        (ev) => ev.type === 'message.completed' && ev.payload.role === 'user',
      );
      if (!hasPriorUserMsg) {
        const synthesized = synthesizeThreadTitle(input.prompt);
        const renamed = await this.#storage.updateSession(sessionId, { title: synthesized }).catch(() => null);
        if (renamed) {
          autoTitle = renamed.title;
        }
      }
    }

    let autoCheckpointId: string | undefined;
    if (fs.existsSync(path.join(project.rootPath, '.git'))) {
      const checkpointId = `auto-${runId.slice(4, 16)}`;
      const created = await createHiddenCheckpoint(project.rootPath, checkpointId).catch(() => null);
      if (created) {
        autoCheckpointId = checkpointId;
      }
    }

    const ensureKey = `${sessionId}:${adapter.runtimeId}`;
    if (!this.#ensuredSessions.has(ensureKey)) {
      const priorEvents = await this.#storage.listEventsAfter(sessionId, 0);
      const initialHistory: AgentHistoryMessage[] = [];
      for (const ev of priorEvents) {
        if (ev.type !== 'message.completed') continue;
        const text = typeof ev.payload.text === 'string' ? ev.payload.text : '';
        if (!text) continue;
        const role = ev.payload.role === 'user' ? 'user' : 'assistant';
        initialHistory.push({ role, content: text });
      }
      const trimmedHistory = initialHistory.slice(-40);

      await adapter.createSession({
        sessionId,
        projectId: project.id,
        cwd: overrides.cwdOverride ?? project.rootPath,
        policyProfile: session.policyProfile,
        isolationTier: session.isolationTier,
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.effort !== undefined ? { effort: input.effort } : {}),
        ...(trimmedHistory.length > 0 ? { initialHistory: trimmedHistory } : {}),
      });
      this.#ensuredSessions.add(ensureKey);
    }

    const includeCtx = input.includeProjectContext ?? true;
    const maxCtxChars = input.maxContextChars ?? 8_000;
    let builtCtx = { text: '', includedCount: 0 };
    if (includeCtx) {
      const [ctxEntries, memHits] = await Promise.all([
        this.#storage.listContextEntries(project.id, { limit: 50 }),
        searchScopedMemory(this.#storage, project, {
          query: input.prompt,
          includeStale: false,
          limit: 5,
        }),
      ]);
      const memEntries = memoryHitsToContextEntries(project.id, memHits);
      builtCtx = buildProjectContextBlock([...ctxEntries, ...memEntries], maxCtxChars);
    }
    const activeSkills = await loadActiveSkillInstructions(this.#storage, project, {
      runtimeId: adapter.runtimeId,
      ...(input.skillIds !== undefined ? { skillIds: input.skillIds } : {}),
    });

    const mentionedIncluded: string[] = [];
    const mentionedBlocks: string[] = [];
    let remainingMentionChars = 24_000;
    if (input.mentionedFiles && input.mentionedFiles.length > 0) {
      for (const relPath of Array.from(new Set(input.mentionedFiles))) {
        if (remainingMentionChars <= 0) break;
        try {
          const fileData = await readWorkspaceFile(project.rootPath, relPath);
          if (fileData.isBinary) continue;
          const cap = Math.min(8_000, remainingMentionChars);
          const snippet =
            fileData.content.length > cap
              ? `${fileData.content.slice(0, cap)}\n...[truncated]`
              : fileData.content;
          mentionedIncluded.push(fileData.relativePath);
          mentionedBlocks.push(`--- ${fileData.relativePath} ---\n${snippet}`);
          remainingMentionChars -= snippet.length;
        } catch {
          // Ignore missing or out-of-bounds mentioned files
        }
      }
    }
    const mentionedFilesSection =
      mentionedBlocks.length > 0
        ? `<sapcode_mentioned_files>\n${mentionedBlocks.join('\n\n')}\n</sapcode_mentioned_files>`
        : '';

    const promptParts = [
      overrides.systemInstructions
        ? `<sapcode_agent_instructions>\n${overrides.systemInstructions}\n</sapcode_agent_instructions>`
        : '',
      activeSkills.text,
      builtCtx.text,
      mentionedFilesSection,
      input.prompt,
    ].filter((part) => part.length > 0);
    const effectivePrompt = promptParts.join('\n\n');

    const attachmentNames =
      input.attachments && input.attachments.length > 0
        ? input.attachments.map((a) => a.name)
        : [];
    const sendOptions: AgentSendOptions | undefined =
      input.attachments && input.attachments.length > 0
        ? { attachments: input.attachments }
        : undefined;

    await this.#appendAndBroadcast(
      sessionId,
      {
        correlationId,
        runId,
        type: 'message.completed',
        payload: {
          role: 'user',
          text: input.prompt,
          runtimeId: adapter.runtimeId,
          contextEntriesIncluded: builtCtx.includedCount,
          skillsApplied: activeSkills.skillNames,
          ...(mentionedIncluded.length > 0 ? { mentionedFiles: mentionedIncluded } : {}),
          ...(attachmentNames.length > 0 ? { attachmentNames } : {}),
          ...(autoCheckpointId !== undefined ? { checkpointId: autoCheckpointId } : {}),
        },
      },
      { nextStatus: 'running' },
    );

    await this.#appendAndBroadcast(
      sessionId,
      {
        correlationId,
        runId,
        type: 'session.status',
        payload: {
          status: 'running',
          runtimeId: adapter.runtimeId,
          ...(autoTitle !== undefined ? { updatedTitle: autoTitle } : {}),
        },
      },
      { nextStatus: 'running' },
    );

    const turnState: ActiveTurn = {
      runId,
      correlationId,
      runtimeId: adapter.runtimeId,
      cancelled: false,
      promise: Promise.resolve(),
    };
    this.#activeTurns.set(sessionId, turnState);
    turnState.promise = this.#executeTurn(
      sessionId,
      effectivePrompt,
      adapter,
      turnState,
      sendOptions,
    );

    return {
      accepted: true,
      sessionId,
      runId,
      runtimeId: adapter.runtimeId,
    };
  }

  async respondToApproval(sessionId: string, input: ApprovalDecisionInput): Promise<{ readonly ok: true }> {
    const key = `${sessionId}:${input.approvalId}`;
    const pending = this.#pendingApprovals.get(key);
    if (!pending) {
      throw new SessionRunnerError('APPROVAL_NOT_FOUND', `Approval not pending: ${input.approvalId}`);
    }

    const binding = verifyApprovalBinding(
      {
        approvalId: pending.approvalId,
        sessionId,
        actionDigest: pending.actionDigest,
        decision: 'allow',
        decidedBy: input.decidedBy,
        expiresAt: pending.expiresAt,
      },
      sessionId,
      input.actionDigest,
    );

    if (!binding.ok) {
      await this.#storage.recordAudit({
        actor: input.decidedBy,
        action: 'approval.respond',
        target: `${sessionId}:${input.approvalId}`,
        decision: 'deny',
        correlationId: pending.correlationId,
      });
      throw new SessionRunnerError(
        'APPROVAL_DIGEST_MISMATCH',
        `Approval digest verification failed (${binding.reason})`,
      );
    }

    const turn = this.#activeTurns.get(sessionId);
    const runtimeId = turn?.runtimeId;
    const adapter = runtimeId ? this.#agentRegistry.get(runtimeId) : undefined;
    if (!adapter) {
      throw new SessionRunnerError('AGENT_NOT_FOUND', `Active adapter not found for session: ${sessionId}`);
    }

    this.#pendingApprovals.delete(key);

    await adapter.respondToApproval(sessionId, {
      approvalId: input.approvalId,
      actionDigest: input.actionDigest,
      decision: input.decision,
      decidedBy: input.decidedBy,
    });

    await this.#enqueuePersist(sessionId, async () => {
      await this.#appendAndBroadcast(
        sessionId,
        {
          correlationId: pending.correlationId,
          runId: pending.runId,
          type: 'approval.resolved',
          payload: {
            approvalId: input.approvalId,
            actionDigest: input.actionDigest,
            decision: input.decision,
            decidedBy: input.decidedBy,
          },
        },
        { nextStatus: 'running', outboxKind: 'approval.resolved' },
      );
    });

    await this.#storage.recordAudit({
      actor: input.decidedBy,
      action: `approval.${input.decision}`,
      target: `${sessionId}:${input.approvalId}`,
      decision: input.decision,
      correlationId: pending.correlationId,
    });

    return { ok: true };
  }

  async steerTurn(sessionId: string, prompt: string): Promise<{ readonly steered: true }> {
    const turn = this.#activeTurns.get(sessionId);
    if (!turn) {
      throw new SessionRunnerError('TURN_NOT_ACTIVE', `Session ${sessionId} has no active turn to steer`);
    }
    const adapter = this.#agentRegistry.get(turn.runtimeId);
    if (!adapter || !adapter.steerTurn) {
      throw new SessionRunnerError(
        'STEER_UNSUPPORTED',
        `Runtime "${turn.runtimeId}" does not support mid-turn steering`,
      );
    }
    await adapter.steerTurn(sessionId, prompt);
    await this.#enqueuePersist(sessionId, async () => {
      await this.#appendAndBroadcast(
        sessionId,
        {
          correlationId: turn.correlationId,
          runId: turn.runId,
          type: 'message.completed',
          payload: { role: 'user', text: prompt, steered: true },
        },
        { nextStatus: 'running', outboxKind: 'message.steered' },
      );
    });
    return { steered: true };
  }

  async cancelSession(sessionId: string): Promise<{ readonly cancelled: boolean }> {
    const turn = this.#activeTurns.get(sessionId);
    if (!turn) {
      return { cancelled: false };
    }
    turn.cancelled = true;
    turn.finalStatus = 'cancelled';

    for (const key of Array.from(this.#pendingApprovals.keys())) {
      if (key.startsWith(`${sessionId}:`)) {
        this.#pendingApprovals.delete(key);
      }
    }

    const adapter = this.#agentRegistry.get(turn.runtimeId);
    if (adapter) {
      await adapter.cancel(sessionId).catch(() => undefined);
    }

    await this.#enqueuePersist(sessionId, async () => {
      await this.#appendAndBroadcast(
        sessionId,
        {
          correlationId: turn.correlationId,
          runId: turn.runId,
          type: 'session.status',
          payload: { status: 'cancelled' },
        },
        { nextStatus: 'cancelled' },
      );
    });

    return { cancelled: true };
  }

  async emergencyStopAll(): Promise<{ readonly cancelledSessions: number }> {
    const activeIds = Array.from(this.#activeTurns.keys());
    let count = 0;
    for (const sessionId of activeIds) {
      const res = await this.cancelSession(sessionId);
      if (res.cancelled) {
        count += 1;
      }
    }
    await Promise.allSettled(Array.from(this.#activeTurns.values(), (t) => t.promise));
    return { cancelledSessions: count };
  }

  async waitForSessionTurn(sessionId: string): Promise<Session | null> {
    const turn = this.#activeTurns.get(sessionId);
    if (turn) {
      await turn.promise.catch(() => undefined);
    }
    return this.#storage.getSession(sessionId);
  }

  async recoverSessionToPaused(
    sessionId: string,
  ): Promise<{ readonly sessionId: string; readonly status: 'paused' }> {
    const session = await this.#storage.getSession(sessionId);
    if (!session) {
      throw new SessionRunnerError('SESSION_NOT_FOUND', `Session not found: ${sessionId}`);
    }
    if (session.status !== 'interrupted_unknown') {
      throw new SessionRunnerError(
        'SESSION_NOT_INTERRUPTED',
        `Session ${sessionId} has status ${session.status}, expected interrupted_unknown`,
      );
    }

    const correlationId = `cor_recover_${crypto.randomUUID()}`;
    await this.#appendAndBroadcast(
      sessionId,
      {
        correlationId,
        runId: `run_recover_${crypto.randomUUID()}`,
        type: 'session.status',
        payload: { status: 'paused', recoveredFrom: 'interrupted_unknown' },
      },
      { nextStatus: 'paused' },
    );

    await this.#storage.recordAudit({
      actor: 'local-owner',
      action: 'session.recover',
      target: sessionId,
      decision: 'allow',
      correlationId,
    });

    return { sessionId, status: 'paused' };
  }

  async #executeTurn(
    sessionId: string,
    prompt: string,
    adapter: NonNullable<ReturnType<AgentRegistry['get']>>,
    turnState: ActiveTurn,
    sendOptions?: AgentSendOptions,
  ): Promise<void> {
    try {
      await adapter.sendMessage(
        sessionId,
        prompt,
        (adapterEvent) => {
        void this.#enqueuePersist(sessionId, async () => {
          let nextStatus: SessionStatus | undefined;

          if (adapterEvent.type === 'approval.requested') {
            const approvalId =
              typeof adapterEvent.payload.approvalId === 'string'
                ? adapterEvent.payload.approvalId
                : `apr_${crypto.randomUUID()}`;
            const actionDigest =
              typeof adapterEvent.payload.actionDigest === 'string'
                ? adapterEvent.payload.actionDigest
                : '';
            const expiresAt =
              typeof adapterEvent.payload.expiresAt === 'string'
                ? adapterEvent.payload.expiresAt
                : new Date(Date.now() + 10 * 60_000).toISOString();

            this.#pendingApprovals.set(`${sessionId}:${approvalId}`, {
              approvalId,
              actionDigest,
              runId: turnState.runId,
              correlationId: turnState.correlationId,
              expiresAt,
            });
            nextStatus = 'awaiting_approval';
          } else if (adapterEvent.type === 'session.status') {
            const rawStatus = adapterEvent.payload.status;
            if (
              rawStatus === 'queued' ||
              rawStatus === 'running' ||
              rawStatus === 'awaiting_approval' ||
              rawStatus === 'paused' ||
              rawStatus === 'succeeded' ||
              rawStatus === 'failed' ||
              rawStatus === 'cancelled' ||
              rawStatus === 'disconnected' ||
              rawStatus === 'interrupted_unknown'
            ) {
              nextStatus = rawStatus;
              turnState.finalStatus = rawStatus;
            }
          } else if (adapterEvent.type === 'error') {
            nextStatus = 'failed';
            turnState.finalStatus = 'failed';
          }

          await this.#appendAndBroadcast(
            sessionId,
            {
              correlationId: turnState.correlationId,
              runId: turnState.runId,
              type: adapterEvent.type,
              payload: adapterEvent.payload,
            },
            nextStatus !== undefined ? { nextStatus } : {},
          );
        });
        },
        sendOptions,
      );

      await this.#flushPersistQueue(sessionId);

      if (
        !turnState.cancelled &&
        turnState.finalStatus !== 'succeeded' &&
        turnState.finalStatus !== 'failed' &&
        turnState.finalStatus !== 'cancelled'
      ) {
        await this.#appendAndBroadcast(
          sessionId,
          {
            correlationId: turnState.correlationId,
            runId: turnState.runId,
            type: 'session.status',
            payload: { status: 'succeeded' },
          },
          { nextStatus: 'succeeded' },
        );
      }
    } catch (err) {
      await this.#flushPersistQueue(sessionId);
      if (!turnState.cancelled) {
        const message = err instanceof Error ? err.message : String(err);
        await this.#appendAndBroadcast(
          sessionId,
          {
            correlationId: turnState.correlationId,
            runId: turnState.runId,
            type: 'error',
            payload: { message },
          },
          { nextStatus: 'failed' },
        );
        await this.#appendAndBroadcast(
          sessionId,
          {
            correlationId: turnState.correlationId,
            runId: turnState.runId,
            type: 'session.status',
            payload: { status: 'failed' },
          },
          { nextStatus: 'failed' },
        );
      }
    } finally {
      for (const key of Array.from(this.#pendingApprovals.keys())) {
        if (key.startsWith(`${sessionId}:`)) {
          this.#pendingApprovals.delete(key);
        }
      }
      if (this.#activeTurns.get(sessionId)?.runId === turnState.runId) {
        this.#activeTurns.delete(sessionId);
      }
    }
  }

  #enqueuePersist(sessionId: string, task: () => Promise<void>): Promise<void> {
    const prev = this.#persistQueues.get(sessionId) ?? Promise.resolve();
    const next = prev.then(task, task);
    this.#persistQueues.set(sessionId, next);
    return next;
  }

  async #flushPersistQueue(sessionId: string): Promise<void> {
    const pending = this.#persistQueues.get(sessionId);
    if (pending) {
      await pending;
    }
  }

  async #appendAndBroadcast(
    sessionId: string,
    input: {
      readonly correlationId: string;
      readonly runId: string;
      readonly type: EventEnvelopeV1['type'];
      readonly payload: Record<string, unknown>;
    },
    options: { readonly nextStatus?: SessionStatus; readonly outboxKind?: string },
  ): Promise<void> {
    const persisted = await this.#storage.appendEventWithOutbox(sessionId, input, options);
    this.#onEvent(sessionId, persisted);
  }
}
