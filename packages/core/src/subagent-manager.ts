import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentRegistry } from '@sapcode/agent-core';
import {
  SubAgentRunSchema,
  type EventEnvelopeV1,
  type PermissionProfile,
  type SpawnSubAgentInput,
  type SubAgentPreset,
  type SubAgentRun,
  type SubAgentRunStatus,
} from '@sapcode/contracts';
import { createWorktree } from '@sapcode/git';
import { redactSecrets, validateDelegationCeiling } from '@sapcode/security';
import type { StorageClient } from '@sapcode/storage';
import type { SessionRunner } from './session-runner.js';

export const SUBAGENT_RUNS_SETTING_KEY = 'subagent_runs_v1';
export const MAX_SUBAGENT_DEPTH = 1;

export const BUILTIN_SUBAGENT_PRESETS: readonly SubAgentPreset[] = [
  {
    id: 'researcher',
    name: 'Codebase Researcher',
    role: 'researcher',
    description: 'Read-only deep codebase explorer that maps symbols, architecture, and call sites cleanly.',
    instructions:
      'You are a specialized Codebase Researcher sub-agent. Inspect only the necessary files and symbols, avoid modifying workspace files unless explicitly instructed in a worktree, and return a concise, factual summary with exact file paths and symbol names.',
    defaultPolicyProfile: 'strict',
    readOnly: true,
  },
  {
    id: 'reviewer',
    name: 'Code Reviewer',
    role: 'reviewer',
    description: 'Audits diffs and modules for bugs, edge cases, type safety, and maintainability regressions.',
    instructions:
      'You are a senior Code Reviewer sub-agent. Carefully examine the requested files or diff for correctness bugs, race conditions, security flaws, and missing edge cases. Cite exact files and actionable fixes.',
    defaultPolicyProfile: 'strict',
    readOnly: true,
  },
  {
    id: 'security',
    name: 'Security Auditor',
    role: 'security',
    description: 'Checks auth boundaries, path containment, secret redaction, and privilege escalation vectors.',
    instructions:
      'You are a Security Auditor sub-agent. Check for secret exposure, path traversal, command injection, auth bypass, and permission escalation. Report concrete findings with file/line references and mitigations.',
    defaultPolicyProfile: 'strict',
    readOnly: true,
  },
  {
    id: 'tester',
    name: 'Test Engineer',
    role: 'tester',
    description: 'Writes focused unit or integration tests and runs targeted verification suites.',
    instructions:
      'You are a Test Engineer sub-agent. Write minimal, deterministic unit/integration tests covering edge cases and failure modes, run the targeted test suite, and report exact pass/fail output.',
    defaultPolicyProfile: 'balanced',
    readOnly: false,
  },
];

export type SubAgentErrorCode =
  | 'SESSION_NOT_FOUND'
  | 'PROJECT_NOT_FOUND'
  | 'AGENT_NOT_FOUND'
  | 'CUSTOM_AGENT_NOT_FOUND'
  | 'DELEGATION_PRIVILEGE_ESCALATION'
  | 'MAX_SUBAGENT_DEPTH_EXCEEDED'
  | 'SUBAGENT_NOT_FOUND';

export class SubAgentError extends Error {
  readonly code: SubAgentErrorCode;

  constructor(code: SubAgentErrorCode, message: string) {
    super(message);
    this.name = 'SubAgentError';
    this.code = code;
  }
}

export async function loadSubAgentRuns(storage: StorageClient): Promise<SubAgentRun[]> {
  const row = await storage.getSystemSetting(SUBAGENT_RUNS_SETTING_KEY);
  if (!row) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(row.valueJson);
  } catch {
    return [];
  }
  const parsed = SubAgentRunSchema.array().safeParse(raw);
  return parsed.success ? parsed.data : [];
}

async function saveSubAgentRuns(
  storage: StorageClient,
  runs: readonly SubAgentRun[],
): Promise<void> {
  await storage.setSystemSetting(
    SUBAGENT_RUNS_SETTING_KEY,
    JSON.stringify(runs.slice(0, 100)),
  );
}

export class SubAgentManager {
  readonly #storage: StorageClient;
  readonly #agentRegistry: AgentRegistry;
  readonly #sessionRunner: SessionRunner;
  readonly #onParentEvent: (sessionId: string, event: EventEnvelopeV1) => void;
  #runs: SubAgentRun[];
  readonly #childDepthBySession = new Map<string, number>();
  readonly #inFlight = new Map<string, Promise<SubAgentRun>>();

  constructor(options: {
    readonly storage: StorageClient;
    readonly agentRegistry: AgentRegistry;
    readonly sessionRunner: SessionRunner;
    readonly onParentEvent: (sessionId: string, event: EventEnvelopeV1) => void;
    readonly initialRuns?: readonly SubAgentRun[];
  }) {
    this.#storage = options.storage;
    this.#agentRegistry = options.agentRegistry;
    this.#sessionRunner = options.sessionRunner;
    this.#onParentEvent = options.onParentEvent;
    this.#runs = [...(options.initialRuns ?? [])];
    for (const run of this.#runs) {
      this.#childDepthBySession.set(run.childSessionId, run.depth);
    }
  }

  listPresets(): readonly SubAgentPreset[] {
    return BUILTIN_SUBAGENT_PRESETS;
  }

  listByParentSession(parentSessionId: string): SubAgentRun[] {
    return this.#runs.filter((r) => r.parentSessionId === parentSessionId);
  }

  getRun(subAgentId: string): SubAgentRun | null {
    return this.#runs.find((r) => r.id === subAgentId) ?? null;
  }

  async #persistRuns(): Promise<void> {
    await saveSubAgentRuns(this.#storage, this.#runs);
  }

  async #emitParentToolEvent(
    parentSessionId: string,
    type: 'tool.started' | 'tool.completed',
    correlationId: string,
    runId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const persisted = await this.#storage
      .appendEventWithOutbox(parentSessionId, {
        correlationId,
        runId,
        type,
        payload,
      })
      .catch(() => null);
    if (persisted) {
      this.#onParentEvent(parentSessionId, persisted);
    }
  }

  async spawn(
    parentSessionId: string,
    input: SpawnSubAgentInput,
    opts: { readonly wait?: boolean } = {},
  ): Promise<SubAgentRun> {
    const parentSession = await this.#storage.getSession(parentSessionId);
    if (!parentSession) {
      throw new SubAgentError('SESSION_NOT_FOUND', `Parent session not found: ${parentSessionId}`);
    }

    const parentDepth = this.#childDepthBySession.get(parentSessionId) ?? 0;
    if (parentDepth >= MAX_SUBAGENT_DEPTH) {
      throw new SubAgentError(
        'MAX_SUBAGENT_DEPTH_EXCEEDED',
        `Sub-agent recursion limit (${MAX_SUBAGENT_DEPTH}) reached on session ${parentSessionId}.`,
      );
    }

    const project = await this.#storage.getProject(parentSession.projectId);
    if (!project) {
      throw new SubAgentError('PROJECT_NOT_FOUND', `Project not found: ${parentSession.projectId}`);
    }

    let customAgentInstructions = '';
    let customAgentRuntime: string | undefined;
    let customAgentModel: string | undefined;
    let customAgentPolicy: PermissionProfile | undefined;

    if (input.customAgentId) {
      const ca = await this.#storage.getCustomAgent(input.customAgentId);
      if (!ca) {
        throw new SubAgentError('CUSTOM_AGENT_NOT_FOUND', `Custom agent not found: ${input.customAgentId}`);
      }
      customAgentInstructions = ca.instructions;
      customAgentRuntime = ca.runtimeId;
      customAgentModel = ca.model ?? undefined;
      customAgentPolicy = ca.policyProfile;
    }

    const preset = input.presetId
      ? BUILTIN_SUBAGENT_PRESETS.find((p) => p.id === input.presetId)
      : undefined;

    const effectiveRuntime =
      input.runtimeId ??
      customAgentRuntime ??
      (parentSession.runtimeId !== 'unassigned' ? parentSession.runtimeId : undefined) ??
      this.#agentRegistry.list()[0]?.runtimeId;

    if (!effectiveRuntime || !this.#agentRegistry.get(effectiveRuntime)) {
      throw new SubAgentError(
        'AGENT_NOT_FOUND',
        `Unknown sub-agent runtime: ${effectiveRuntime ?? 'none'}`,
      );
    }

    const explicitPolicy = input.policyProfile ?? customAgentPolicy;
    const presetPolicy = preset?.defaultPolicyProfile;
    let effectivePolicy: PermissionProfile = explicitPolicy ?? presetPolicy ?? parentSession.policyProfile;
    const ceilingCheck = validateDelegationCeiling(parentSession.policyProfile, effectivePolicy);
    if (!ceilingCheck.ok) {
      if (explicitPolicy !== undefined) {
        throw new SubAgentError(
          'DELEGATION_PRIVILEGE_ESCALATION',
          `Sub-agent policy "${effectivePolicy}" exceeds parent ceiling "${parentSession.policyProfile}" (${ceilingCheck.escalatedCategories.join(', ')}).`,
        );
      }
      effectivePolicy = parentSession.policyProfile;
    }

    const role = input.role ?? preset?.role ?? 'specialist';
    const shortTitle =
      input.title ??
      redactSecrets(input.prompt).replace(/\s+/gu, ' ').trim().slice(0, 64) ??
      role;
    const effectiveModel = input.model ?? customAgentModel;
    const subAgentId = `sub_${crypto.randomUUID()}`;
    const depth = parentDepth + 1;

    let worktreePath: string | undefined;
    if (input.useIsolatedWorktree && fs.existsSync(path.join(project.rootPath, '.git'))) {
      const safeRole = role.toLowerCase().replace(/[^a-z0-9_-]+/gu, '-') || 'sub';
      const branchName = `sub/${subAgentId.slice(4, 12)}/${safeRole}`;
      const wtDir = path.join(os.tmpdir(), 'sapcode-subagent-wt', subAgentId, safeRole);
      const wt = await createWorktree(project.rootPath, {
        branchName,
        worktreePath: wtDir,
      });
      worktreePath = wt.path;
    }

    const childSession = await this.#storage.createSession(project.id, {
      title: `[SubAgent · ${role}] ${shortTitle}`.slice(0, 180),
      runtimeId: effectiveRuntime,
      policyProfile: effectivePolicy,
      isolationTier: parentSession.isolationTier,
    });
    this.#childDepthBySession.set(childSession.id, depth);

    const now = new Date().toISOString();
    const initialRun: SubAgentRun = {
      id: subAgentId,
      parentSessionId,
      childSessionId: childSession.id,
      projectId: project.id,
      role,
      ...(preset ? { presetId: preset.id } : {}),
      title: shortTitle,
      prompt: redactSecrets(input.prompt),
      runtimeId: effectiveRuntime,
      ...(effectiveModel ? { model: effectiveModel } : {}),
      policyProfile: effectivePolicy,
      ...(worktreePath ? { worktreePath } : {}),
      status: 'running',
      depth,
      createdAt: now,
      updatedAt: now,
    };
    this.#runs = [initialRun, ...this.#runs].slice(0, 100);
    await this.#persistRuns();

    const correlationId = `cor_sub_${subAgentId}`;
    const parentRunId = `run_sub_${subAgentId}`;
    await this.#emitParentToolEvent(parentSessionId, 'tool.started', correlationId, parentRunId, {
      callId: subAgentId,
      tool: 'subagent',
      target: `${role} (${effectiveRuntime})`,
      subAgentId,
      childSessionId: childSession.id,
      role,
      runtimeId: effectiveRuntime,
      title: shortTitle,
    });

    await this.#storage.recordAudit({
      actor: 'local-owner',
      action: 'subagent.spawn',
      target: `${parentSessionId}->${childSession.id}:${effectiveRuntime}`,
      decision: 'allow',
      correlationId,
    });

    const systemInstructions = [
      preset?.instructions ?? '',
      customAgentInstructions,
      `Parent session ID: ${parentSessionId}. Focus strictly on your delegated subtask and summarize findings clearly.`,
    ]
      .filter((s) => s.length > 0)
      .join('\n\n');

    const execPromise = (async (): Promise<SubAgentRun> => {
      let finalStatus: SubAgentRunStatus = 'succeeded';
      let summary = '';
      let errorText: string | undefined;

      try {
        await this.#sessionRunner.startTurn(
          childSession.id,
          {
            prompt: input.prompt,
            runtimeId: effectiveRuntime,
            includeProjectContext: true,
            maxContextChars: 8_000,
            ...(effectiveModel ? { model: effectiveModel } : {}),
          },
          {
            systemInstructions,
            ...(worktreePath ? { cwdOverride: worktreePath } : {}),
          },
        );

        const finished = await this.#sessionRunner.waitForSessionTurn(childSession.id);
        const childEvents = await this.#storage.listEventsAfter(childSession.id, 0, 200);
        const texts: string[] = [];
        for (const ev of childEvents) {
          if (ev.type === 'message.completed' && ev.payload.role !== 'user') {
            if (typeof ev.payload.text === 'string' && ev.payload.text.trim()) {
              texts.push(ev.payload.text.trim());
            }
          }
          if (ev.type === 'error' && typeof ev.payload.message === 'string') {
            errorText = redactSecrets(ev.payload.message);
          }
        }
        summary = redactSecrets(texts.join('\n\n')).slice(0, 4000);

        if (finished?.status === 'cancelled') {
          finalStatus = 'cancelled';
        } else if (finished?.status === 'failed') {
          finalStatus = 'failed';
          errorText = errorText ?? 'Sub-agent turn failed';
        } else {
          finalStatus = 'succeeded';
        }
      } catch (err) {
        finalStatus = 'failed';
        errorText = redactSecrets(err instanceof Error ? err.message : String(err));
      }

      const updatedAt = new Date().toISOString();
      const updatedRun: SubAgentRun = {
        ...initialRun,
        status: finalStatus,
        ...(summary ? { summary } : {}),
        ...(errorText ? { error: errorText } : {}),
        updatedAt,
      };
      this.#runs = this.#runs.map((r) => (r.id === subAgentId ? updatedRun : r));
      await this.#persistRuns();

      await this.#emitParentToolEvent(parentSessionId, 'tool.completed', correlationId, parentRunId, {
        callId: subAgentId,
        tool: 'subagent',
        target: `${role} (${effectiveRuntime})`,
        ok: finalStatus === 'succeeded',
        subAgentId,
        childSessionId: childSession.id,
        role,
        runtimeId: effectiveRuntime,
        status: finalStatus,
        ...(summary ? { summary } : {}),
        ...(errorText ? { error: errorText } : {}),
      });

      this.#inFlight.delete(subAgentId);
      return updatedRun;
    })();

    this.#inFlight.set(subAgentId, execPromise);

    if (opts.wait) {
      return await execPromise;
    }
    return initialRun;
  }

  async cancel(subAgentId: string): Promise<SubAgentRun> {
    const existing = this.getRun(subAgentId);
    if (!existing) {
      throw new SubAgentError('SUBAGENT_NOT_FOUND', `Sub-agent run not found: ${subAgentId}`);
    }
    await this.#sessionRunner.cancelSession(existing.childSessionId).catch(() => undefined);
    const updated: SubAgentRun = {
      ...existing,
      status: 'cancelled',
      updatedAt: new Date().toISOString(),
    };
    this.#runs = this.#runs.map((r) => (r.id === subAgentId ? updated : r));
    await this.#persistRuns();
    return updated;
  }

  async cancelChildrenOf(parentSessionId: string): Promise<void> {
    const activeChildren = this.#runs.filter(
      (r) => r.parentSessionId === parentSessionId && (r.status === 'running' || r.status === 'queued'),
    );
    for (const child of activeChildren) {
      await this.cancel(child.id).catch(() => undefined);
    }
  }
}
