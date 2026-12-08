import os from 'node:os';
import path from 'node:path';
import type { AgentRegistry } from '@sapcode/agent-core';
import type {
  CreateOrchestrationRunInput,
  CustomAgent,
  OrchestrationRun,
  OrchestrationTask,
  PermissionProfile,
  Project,
} from '@sapcode/contracts';
import { createWorktree } from '@sapcode/git';
import { validateDelegationCeiling } from '@sapcode/security';
import type { StorageClient } from '@sapcode/storage';
import type { SessionRunner } from './session-runner.js';

export type OrchestratorErrorCode =
  | 'UNKNOWN_RUNTIME'
  | 'CUSTOM_AGENT_NOT_FOUND'
  | 'DELEGATION_PRIVILEGE_ESCALATION'
  | 'DUPLICATE_TASK_KEY'
  | 'UNKNOWN_DEPENDENCY'
  | 'CYCLE_DETECTED'
  | 'PATH_OWNERSHIP_CONFLICT'
  | 'RUN_NOT_FOUND';

export class OrchestratorError extends Error {
  readonly code: OrchestratorErrorCode;

  constructor(code: OrchestratorErrorCode, message: string) {
    super(message);
    this.name = 'OrchestratorError';
    this.code = code;
  }
}

export interface ValidatableTaskPlan {
  readonly taskKey: string;
  readonly dependsOn: readonly string[];
  readonly ownedPaths: readonly string[];
  readonly useIsolatedWorktree: boolean;
}

function normalizeOwnedPath(p: string): string {
  return p.replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
}

function pathsOverlap(aRaw: string, bRaw: string): boolean {
  const a = normalizeOwnedPath(aRaw);
  const b = normalizeOwnedPath(bRaw);
  if (!a || !b) return true;
  if (a === '.' || b === '.') return true;
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function validateOrchestrationPlan(tasks: readonly ValidatableTaskPlan[]): void {
  const keySet = new Set<string>();
  const taskMap = new Map<string, ValidatableTaskPlan>();

  for (const t of tasks) {
    if (keySet.has(t.taskKey)) {
      throw new OrchestratorError('DUPLICATE_TASK_KEY', `Duplicate taskKey: ${t.taskKey}`);
    }
    keySet.add(t.taskKey);
    taskMap.set(t.taskKey, t);
  }

  for (const t of tasks) {
    for (const dep of t.dependsOn) {
      if (!keySet.has(dep)) {
        throw new OrchestratorError(
          'UNKNOWN_DEPENDENCY',
          `Task "${t.taskKey}" depends on unknown task "${dep}"`,
        );
      }
      if (dep === t.taskKey) {
        throw new OrchestratorError('CYCLE_DETECTED', `Task "${t.taskKey}" cannot depend on itself`);
      }
    }
  }

  // Kahn's topological cycle detection
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const t of tasks) {
    inDegree.set(t.taskKey, t.dependsOn.length);
    for (const dep of t.dependsOn) {
      const arr = dependents.get(dep) ?? [];
      arr.push(t.taskKey);
      dependents.set(dep, arr);
    }
  }

  const queue: string[] = [];
  for (const [k, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(k);
  }

  let visited = 0;
  while (queue.length > 0) {
    const current = queue.shift()!;
    visited += 1;
    for (const next of dependents.get(current) ?? []) {
      const deg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }

  if (visited !== tasks.length) {
    throw new OrchestratorError('CYCLE_DETECTED', 'Task dependency graph contains a cycle');
  }

  // Compute transitive ancestors to detect concurrent pairs without ordering
  const ancestors = new Map<string, Set<string>>();
  const computeAncestors = (key: string): Set<string> => {
    const cached = ancestors.get(key);
    if (cached) return cached;
    const result = new Set<string>();
    const node = taskMap.get(key);
    if (node) {
      for (const dep of node.dependsOn) {
        result.add(dep);
        for (const grand of computeAncestors(dep)) {
          result.add(grand);
        }
      }
    }
    ancestors.set(key, result);
    return result;
  };
  for (const t of tasks) {
    computeAncestors(t.taskKey);
  }

  for (let i = 0; i < tasks.length; i += 1) {
    for (let j = i + 1; j < tasks.length; j += 1) {
      const a = tasks[i]!;
      const b = tasks[j]!;
      const ordered =
        ancestors.get(a.taskKey)?.has(b.taskKey) || ancestors.get(b.taskKey)?.has(a.taskKey);
      if (ordered) continue;
      if (a.useIsolatedWorktree && b.useIsolatedWorktree) continue;

      for (const pathA of a.ownedPaths) {
        for (const pathB of b.ownedPaths) {
          if (pathsOverlap(pathA, pathB)) {
            throw new OrchestratorError(
              'PATH_OWNERSHIP_CONFLICT',
              `Concurrent tasks "${a.taskKey}" and "${b.taskKey}" overlap on path "${pathA}" without isolated worktrees`,
            );
          }
        }
      }
    }
  }
}

export class Orchestrator {
  readonly #storage: StorageClient;
  readonly #agentRegistry: AgentRegistry;
  readonly #sessionRunner: SessionRunner;
  readonly #activeRuns = new Map<
    string,
    { cancelled: boolean; readonly activeSessionIds: Set<string>; promise: Promise<void> }
  >();

  constructor(options: {
    readonly storage: StorageClient;
    readonly agentRegistry: AgentRegistry;
    readonly sessionRunner: SessionRunner;
  }) {
    this.#storage = options.storage;
    this.#agentRegistry = options.agentRegistry;
    this.#sessionRunner = options.sessionRunner;
  }

  async startRun(project: Project, input: CreateOrchestrationRunInput): Promise<OrchestrationRun> {
    const resolvedTasks: Array<{
      readonly taskKey: string;
      readonly title: string;
      readonly prompt: string;
      readonly runtimeId: string;
      readonly customAgentId: string | null;
      readonly policyProfile: PermissionProfile;
      readonly dependsOn: readonly string[];
      readonly ownedPaths: readonly string[];
      readonly useIsolatedWorktree: boolean;
      readonly customAgent: CustomAgent | null;
    }> = [];

    const customAgentByTaskKey = new Map<string, CustomAgent>();

    for (const taskInput of input.tasks) {
      let customAgent: CustomAgent | null = null;
      if (taskInput.customAgentId !== undefined) {
        customAgent = await this.#storage.getCustomAgent(taskInput.customAgentId);
        if (!customAgent) {
          throw new OrchestratorError(
            'CUSTOM_AGENT_NOT_FOUND',
            `Custom agent not found: ${taskInput.customAgentId}`,
          );
        }
        customAgentByTaskKey.set(taskInput.taskKey, customAgent);
      }

      const runtimeId =
        taskInput.runtimeId ??
        customAgent?.runtimeId ??
        this.#agentRegistry.list()[0]?.runtimeId;
      if (!runtimeId || !this.#agentRegistry.get(runtimeId)) {
        throw new OrchestratorError(
          'UNKNOWN_RUNTIME',
          `Unknown agent runtime: ${runtimeId ?? 'none'}`,
        );
      }

      const effectivePolicy =
        taskInput.policyProfile ?? customAgent?.policyProfile ?? input.parentPolicyProfile;
      const ceiling = validateDelegationCeiling(input.parentPolicyProfile, effectivePolicy);
      if (!ceiling.ok) {
        throw new OrchestratorError(
          'DELEGATION_PRIVILEGE_ESCALATION',
          `Task "${taskInput.taskKey}" (${effectivePolicy}) exceeds parent policy (${input.parentPolicyProfile}) on: ${ceiling.escalatedCategories.join(', ')}`,
        );
      }

      resolvedTasks.push({
        taskKey: taskInput.taskKey,
        title: taskInput.title,
        prompt: taskInput.prompt,
        runtimeId,
        customAgentId: customAgent ? customAgent.id : null,
        policyProfile: effectivePolicy,
        dependsOn: taskInput.dependsOn,
        ownedPaths: taskInput.ownedPaths,
        useIsolatedWorktree: taskInput.useIsolatedWorktree,
        customAgent,
      });
    }

    validateOrchestrationPlan(resolvedTasks);

    const run = await this.#storage.createOrchestrationRun({
      projectId: project.id,
      title: input.title,
      parentPolicyProfile: input.parentPolicyProfile,
      maxConcurrency: input.maxConcurrency,
      resolvedTasks: resolvedTasks.map(({ customAgent: _unused, ...rest }) => rest),
    });

    await this.#storage.recordAudit({
      actor: 'local-owner',
      action: 'orchestration.start',
      target: run.id,
      decision: 'allow',
      correlationId: `cor_orc_${run.id}`,
    });

    const runState = {
      cancelled: false,
      activeSessionIds: new Set<string>(),
      promise: Promise.resolve(),
    };
    this.#activeRuns.set(run.id, runState);
    runState.promise = this.#executeRun(project, run, customAgentByTaskKey, runState);

    return run;
  }

  async waitForRun(runId: string): Promise<OrchestrationRun | null> {
    const state = this.#activeRuns.get(runId);
    if (state) {
      await state.promise.catch(() => undefined);
    }
    return this.#storage.getOrchestrationRun(runId);
  }

  async cancelRun(runId: string): Promise<OrchestrationRun> {
    const existing = await this.#storage.getOrchestrationRun(runId);
    if (!existing) {
      throw new OrchestratorError('RUN_NOT_FOUND', `Orchestration run not found: ${runId}`);
    }

    const state = this.#activeRuns.get(runId);
    if (state) {
      state.cancelled = true;
      await Promise.allSettled(
        Array.from(state.activeSessionIds, (sid) => this.#sessionRunner.cancelSession(sid)),
      );
      await state.promise.catch(() => undefined);
    } else if (existing.status === 'running' || existing.status === 'queued') {
      await this.#storage.updateOrchestrationRunStatus(runId, 'cancelled');
    }

    return (await this.#storage.getOrchestrationRun(runId)) ?? existing;
  }

  async cancelAll(): Promise<void> {
    const ids = Array.from(this.#activeRuns.keys());
    await Promise.allSettled(ids.map((id) => this.cancelRun(id)));
  }

  async #executeRun(
    project: Project,
    initialRun: OrchestrationRun,
    customAgents: ReadonlyMap<string, CustomAgent>,
    runState: { cancelled: boolean; readonly activeSessionIds: Set<string> },
  ): Promise<void> {
    const tasks = initialRun.tasks.map((t) => ({ ...t }));
    const inFlight = new Set<Promise<void>>();

    const allTerminal = () =>
      tasks.every(
        (t) =>
          t.status === 'succeeded' ||
          t.status === 'failed' ||
          t.status === 'cancelled' ||
          t.status === 'skipped',
      );

    try {
      while (!allTerminal()) {
        if (runState.cancelled) {
          for (const t of tasks) {
            if (t.status === 'pending') {
              t.status = 'cancelled';
              await this.#storage.updateOrchestrationTask(t.id, { status: 'cancelled' });
            }
          }
          break;
        }

        // Skip any pending task whose dependency failed, cancelled, or was skipped
        for (const t of tasks) {
          if (t.status !== 'pending') continue;
          const badDep = t.dependsOn.some((depKey) => {
            const dep = tasks.find((cand) => cand.taskKey === depKey);
            return (
              dep !== undefined &&
              (dep.status === 'failed' || dep.status === 'cancelled' || dep.status === 'skipped')
            );
          });
          if (badDep) {
            t.status = 'skipped';
            t.error = 'Skipped due to upstream dependency failure or cancellation';
            await this.#storage.updateOrchestrationTask(t.id, {
              status: 'skipped',
              error: t.error,
            });
          }
        }

        // Schedule ready tasks up to maxConcurrency
        const ready = tasks.filter(
          (t) =>
            t.status === 'pending' &&
            t.dependsOn.every(
              (depKey) => tasks.find((cand) => cand.taskKey === depKey)?.status === 'succeeded',
            ),
        );

        while (ready.length > 0 && inFlight.size < initialRun.maxConcurrency && !runState.cancelled) {
          const nextTask = ready.shift()!;
          nextTask.status = 'running';
          const execPromise = this.#runSingleTask(
            project,
            initialRun.id,
            nextTask,
            tasks,
            customAgents.get(nextTask.taskKey),
            runState,
          ).finally(() => {
            inFlight.delete(execPromise);
          });
          inFlight.add(execPromise);
        }

        if (inFlight.size === 0) {
          if (!allTerminal()) {
            break;
          }
        } else {
          await Promise.race(inFlight);
        }
      }

      if (inFlight.size > 0) {
        await Promise.allSettled(inFlight);
      }

      const finalStatus = runState.cancelled
        ? 'cancelled'
        : tasks.some((t) => t.status === 'failed' || t.status === 'cancelled')
          ? 'failed'
          : 'succeeded';
      await this.#storage.updateOrchestrationRunStatus(initialRun.id, finalStatus);
    } finally {
      this.#activeRuns.delete(initialRun.id);
    }
  }

  async #runSingleTask(
    project: Project,
    runId: string,
    task: OrchestrationTask,
    allTasks: readonly OrchestrationTask[],
    customAgent: CustomAgent | undefined,
    runState: { cancelled: boolean; readonly activeSessionIds: Set<string> },
  ): Promise<void> {
    await this.#storage.updateOrchestrationTask(task.id, { status: 'running' });

    let sessionId: string | null = null;
    try {
      let cwdOverride: string | undefined;
      if (task.useIsolatedWorktree) {
        const safeKey = task.taskKey.replace(/[^a-zA-Z0-9_-]/gu, '-');
        const branchName = `orc/${runId.slice(4, 12)}/${safeKey}`;
        const wtPath = path.join(os.tmpdir(), 'sapcode-orch-wt', runId, safeKey);
        const wt = await createWorktree(project.rootPath, { branchName, worktreePath: wtPath });
        cwdOverride = wt.path;
        task.worktreePath = wt.path;
        await this.#storage.updateOrchestrationTask(task.id, { worktreePath: wt.path });
      }

      const session = await this.#storage.createSession(project.id, {
        title: `[${task.taskKey}] ${task.title}`,
        runtimeId: task.runtimeId,
        policyProfile: task.policyProfile,
        isolationTier: customAgent?.isolationTier ?? 'protocol_gated',
      });
      sessionId = session.id;
      task.sessionId = session.id;
      runState.activeSessionIds.add(session.id);
      await this.#storage.updateOrchestrationTask(task.id, { sessionId: session.id });

      const upstreamContext = task.dependsOn
        .map((depKey) => {
          const dep = allTasks.find((t) => t.taskKey === depKey);
          return dep?.outputSummary ? `- [${depKey}] ${dep.outputSummary}` : '';
        })
        .filter((s) => s.length > 0)
        .join('\n');

      const composedPrompt = upstreamContext
        ? `Upstream completed tasks:\n${upstreamContext}\n\nTask (${task.taskKey}): ${task.prompt}`
        : task.prompt;

      await this.#sessionRunner.startTurn(
        session.id,
        {
          prompt: composedPrompt,
          runtimeId: task.runtimeId,
          includeProjectContext: true,
          maxContextChars: 8_000,
          ...(customAgent?.model ? { model: customAgent.model } : {}),
        },
        {
          ...(customAgent ? { systemInstructions: customAgent.instructions } : {}),
          ...(cwdOverride ? { cwdOverride } : {}),
        },
      );

      const finishedSession = await this.#sessionRunner.waitForSessionTurn(session.id);
      const events = await this.#storage.listEventsAfter(session.id, 0, 100);
      const assistantTexts: string[] = [];
      for (const ev of events) {
        if (ev.type === 'message.completed' && ev.payload.role !== 'user') {
          if (typeof ev.payload.text === 'string' && ev.payload.text.length > 0) {
            assistantTexts.push(ev.payload.text);
          }
        }
      }
      const summary =
        assistantTexts.length > 0
          ? assistantTexts.join('\n').slice(0, 2_000)
          : `Completed task ${task.taskKey}`;

      if (runState.cancelled || finishedSession?.status === 'cancelled') {
        task.status = 'cancelled';
        await this.#storage.updateOrchestrationTask(task.id, {
          status: 'cancelled',
          outputSummary: summary,
        });
      } else if (finishedSession?.status === 'failed') {
        task.status = 'failed';
        task.error = 'Agent turn failed';
        await this.#storage.updateOrchestrationTask(task.id, {
          status: 'failed',
          outputSummary: summary,
          error: task.error,
        });
      } else {
        task.status = 'succeeded';
        task.outputSummary = summary;
        await this.#storage.updateOrchestrationTask(task.id, {
          status: 'succeeded',
          outputSummary: summary,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      task.status = runState.cancelled ? 'cancelled' : 'failed';
      task.error = msg;
      await this.#storage.updateOrchestrationTask(task.id, {
        status: task.status,
        error: msg,
      });
    } finally {
      if (sessionId) {
        runState.activeSessionIds.delete(sessionId);
      }
    }
  }
}
