import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { AgentRegistry } from '@sapcode/agent-core';
import type {
  Project,
  TriggerWorkflowRunInput,
  TriggerWorkflowRunResponse,
  WorkflowArtifact,
  WorkflowDefinition,
  WorkflowRun,
  WorkflowStepRun,
  WorkflowStepSpec,
  WorkflowTrigger,
} from '@sapcode/contracts';
import { assertPathWithinRoot, PathSecurityError, redactSecrets } from '@sapcode/security';
import type { StorageClient } from '@sapcode/storage';
import type { SessionRunner } from './session-runner.js';

export type WorkflowErrorCode =
  | 'WORKFLOW_NOT_FOUND'
  | 'WORKFLOW_DISABLED'
  | 'RUN_NOT_FOUND'
  | 'STEP_NOT_FOUND'
  | 'STEP_NOT_AWAITING_APPROVAL'
  | 'INVALID_CRON'
  | 'INVALID_STEP_SPEC'
  | 'DUPLICATE_STEP_KEY'
  | 'UNKNOWN_DEPENDENCY'
  | 'CYCLE_DETECTED'
  | 'UNKNOWN_RUNTIME';

export class WorkflowError extends Error {
  readonly code: WorkflowErrorCode;

  constructor(code: WorkflowErrorCode, message: string) {
    super(message);
    this.name = 'WorkflowError';
    this.code = code;
  }
}

interface CronFieldRange {
  readonly min: number;
  readonly max: number;
  readonly allowSundaySeven?: boolean;
}

const CRON_FIELD_RANGES: readonly CronFieldRange[] = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 7, allowSundaySeven: true },
];

function parseCronFieldValues(field: string, range: CronFieldRange): Set<number> {
  const values = new Set<number>();
  const parts = field.split(',');
  for (const part of parts) {
    if (part.length === 0) {
      throw new WorkflowError('INVALID_CRON', `Empty segment in cron field "${field}"`);
    }
    const [baseRaw, stepRaw, extra] = part.split('/');
    if (extra !== undefined || baseRaw === undefined) {
      throw new WorkflowError('INVALID_CRON', `Invalid cron step syntax "${part}"`);
    }
    let step = 1;
    if (stepRaw !== undefined) {
      if (!/^\d+$/u.test(stepRaw)) {
        throw new WorkflowError('INVALID_CRON', `Invalid cron step value "${stepRaw}"`);
      }
      step = Number(stepRaw);
      if (step < 1) {
        throw new WorkflowError('INVALID_CRON', `Cron step must be >= 1 in "${part}"`);
      }
    }

    let start: number;
    let end: number;
    if (baseRaw === '*') {
      start = range.min;
      end = range.allowSundaySeven ? 6 : range.max;
    } else if (baseRaw.includes('-')) {
      const [sRaw, eRaw, extraDash] = baseRaw.split('-');
      if (extraDash !== undefined || !sRaw || !eRaw || !/^\d+$/u.test(sRaw) || !/^\d+$/u.test(eRaw)) {
        throw new WorkflowError('INVALID_CRON', `Invalid cron range "${part}"`);
      }
      start = Number(sRaw);
      end = Number(eRaw);
      if (start < range.min || end > range.max || start > end) {
        throw new WorkflowError('INVALID_CRON', `Out-of-bounds cron range "${part}"`);
      }
    } else {
      if (!/^\d+$/u.test(baseRaw)) {
        throw new WorkflowError('INVALID_CRON', `Invalid cron number "${part}"`);
      }
      start = Number(baseRaw);
      end = start;
      if (start < range.min || start > range.max) {
        throw new WorkflowError('INVALID_CRON', `Out-of-bounds cron value "${part}"`);
      }
    }

    for (let v = start; v <= end; v += step) {
      values.add(range.allowSundaySeven ? v % 7 : v);
    }
  }
  return values;
}

export function validateCronExpression(expr: string): void {
  const fields = expr.trim().split(/\s+/u);
  if (fields.length !== 5) {
    throw new WorkflowError(
      'INVALID_CRON',
      `Cron expression must have 5 whitespace-separated fields, got ${fields.length}: "${expr}"`,
    );
  }
  for (let i = 0; i < 5; i += 1) {
    parseCronFieldValues(fields[i]!, CRON_FIELD_RANGES[i]!);
  }
}

export function cronMatchesDate(expr: string, date: Date): boolean {
  const fields = expr.trim().split(/\s+/u);
  if (fields.length !== 5) return false;
  const parsed = fields.map((f, idx) => parseCronFieldValues(f, CRON_FIELD_RANGES[idx]!));
  const minute = date.getUTCMinutes();
  const hour = date.getUTCHours();
  const dayOfMonth = date.getUTCDate();
  const month = date.getUTCMonth() + 1;
  const dayOfWeek = date.getUTCDay();
  return (
    parsed[0]!.has(minute) &&
    parsed[1]!.has(hour) &&
    parsed[2]!.has(dayOfMonth) &&
    parsed[3]!.has(month) &&
    parsed[4]!.has(dayOfWeek)
  );
}

export function validateWorkflowGraph(
  steps: readonly WorkflowStepSpec[],
  triggers: readonly WorkflowTrigger[],
  agentRegistry?: AgentRegistry,
): void {
  if (steps.length === 0 || steps.length > 32) {
    throw new WorkflowError('INVALID_STEP_SPEC', 'Workflow must contain between 1 and 32 steps');
  }

  for (const trigger of triggers) {
    if (trigger.kind === 'schedule') {
      if (!trigger.cron) {
        throw new WorkflowError(
          'INVALID_CRON',
          'Schedule trigger must provide a 5-field cron expression',
        );
      }
      validateCronExpression(trigger.cron);
    }
  }

  const keySet = new Set<string>();
  for (const step of steps) {
    if (keySet.has(step.stepKey)) {
      throw new WorkflowError('DUPLICATE_STEP_KEY', `Duplicate stepKey: ${step.stepKey}`);
    }
    keySet.add(step.stepKey);

    if ((step.kind === 'command' || step.kind === 'quality_gate') && !step.command?.trim()) {
      throw new WorkflowError(
        'INVALID_STEP_SPEC',
        `Step "${step.stepKey}" (${step.kind}) requires a non-empty command`,
      );
    }
    if (step.kind === 'agent_turn') {
      if (!step.prompt?.trim()) {
        throw new WorkflowError(
          'INVALID_STEP_SPEC',
          `Step "${step.stepKey}" (agent_turn) requires a non-empty prompt`,
        );
      }
      const rt = step.runtimeId ?? 'replay-fixture';
      if (agentRegistry && !agentRegistry.get(rt)) {
        throw new WorkflowError(
          'UNKNOWN_RUNTIME',
          `Step "${step.stepKey}" references unknown runtime "${rt}"`,
        );
      }
    }
  }

  for (const step of steps) {
    for (const dep of step.dependsOn) {
      if (!keySet.has(dep)) {
        throw new WorkflowError(
          'UNKNOWN_DEPENDENCY',
          `Step "${step.stepKey}" depends on unknown step "${dep}"`,
        );
      }
      if (dep === step.stepKey) {
        throw new WorkflowError('CYCLE_DETECTED', `Step "${step.stepKey}" cannot depend on itself`);
      }
    }
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const step of steps) {
    inDegree.set(step.stepKey, step.dependsOn.length);
    for (const dep of step.dependsOn) {
      const list = dependents.get(dep) ?? [];
      list.push(step.stepKey);
      dependents.set(dep, list);
    }
  }

  const queue: string[] = [];
  for (const [k, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(k);
  }

  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited += 1;
    for (const next of dependents.get(cur) ?? []) {
      const deg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }

  if (visited !== steps.length) {
    throw new WorkflowError('CYCLE_DETECTED', 'Workflow step dependency graph contains a cycle');
  }
}

interface ApprovalResolution {
  readonly decision: 'approve' | 'reject';
  readonly note?: string;
  readonly cancelled?: boolean;
  readonly done: () => void;
}

interface ActiveWorkflowRunState {
  cancelled: boolean;
  readonly children: Set<ChildProcess>;
  readonly approvalWaiters: Map<string, (res: ApprovalResolution) => void>;
  promise: Promise<void>;
}

const MAX_STEP_OUTPUT_BYTES = 65_536;

export class WorkflowEngine {
  readonly #storage: StorageClient;
  readonly #sessionRunner: SessionRunner;
  readonly #agentRegistry: AgentRegistry;
  readonly #activeRuns = new Map<string, ActiveWorkflowRunState>();
  readonly #schedulerTimer: ReturnType<typeof setInterval> | null;

  constructor(options: {
    readonly storage: StorageClient;
    readonly sessionRunner: SessionRunner;
    readonly agentRegistry: AgentRegistry;
    readonly schedulerIntervalMs?: number;
  }) {
    this.#storage = options.storage;
    this.#sessionRunner = options.sessionRunner;
    this.#agentRegistry = options.agentRegistry;
    const intervalMs = options.schedulerIntervalMs ?? 30_000;
    if (intervalMs > 0) {
      this.#schedulerTimer = setInterval(() => {
        void this.tickSchedules().catch(() => undefined);
      }, intervalMs);
      this.#schedulerTimer.unref();
    } else {
      this.#schedulerTimer = null;
    }
  }

  async triggerRun(
    workflowId: string,
    input: TriggerWorkflowRunInput,
  ): Promise<TriggerWorkflowRunResponse> {
    const workflow = await this.#storage.getWorkflowDefinition(workflowId);
    if (!workflow) {
      throw new WorkflowError('WORKFLOW_NOT_FOUND', `Workflow not found: ${workflowId}`);
    }
    if (!workflow.enabled) {
      throw new WorkflowError('WORKFLOW_DISABLED', `Workflow is disabled: ${workflow.name}`);
    }
    const project = await this.#storage.getProject(workflow.projectId);
    if (!project) {
      throw new WorkflowError('WORKFLOW_NOT_FOUND', `Project missing for workflow: ${workflowId}`);
    }

    validateWorkflowGraph(workflow.steps, workflow.triggers, this.#agentRegistry);

    const { run, deduplicated } = await this.#storage.createWorkflowRun({
      workflowId: workflow.id,
      projectId: workflow.projectId,
      workflowVersion: workflow.version,
      triggerKind: input.triggerKind,
      ...(input.triggerKey !== undefined ? { triggerKey: input.triggerKey } : {}),
      ...(input.deduplicationKey !== undefined
        ? { deduplicationKey: input.deduplicationKey }
        : {}),
      steps: workflow.steps,
    });

    if (deduplicated) {
      return { run, deduplicated: true };
    }

    const state: ActiveWorkflowRunState = {
      cancelled: false,
      children: new Set(),
      approvalWaiters: new Map(),
      promise: Promise.resolve(),
    };
    this.#activeRuns.set(run.id, state);
    state.promise = this.#executeRun(workflow, project, run, state).catch(async () => {
      await this.#storage.updateWorkflowRunStatus(run.id, 'failed', new Date().toISOString());
    });

    return { run, deduplicated: false };
  }

  async resolveApproval(
    runId: string,
    stepKey: string,
    decision: 'approve' | 'reject',
    note?: string,
  ): Promise<WorkflowRun> {
    const run = await this.#storage.getWorkflowRun(runId);
    if (!run) {
      throw new WorkflowError('RUN_NOT_FOUND', `Workflow run not found: ${runId}`);
    }
    const step = run.steps.find((s) => s.stepKey === stepKey);
    if (!step) {
      throw new WorkflowError('STEP_NOT_FOUND', `Workflow step "${stepKey}" not found`);
    }
    if (step.status !== 'awaiting_approval') {
      throw new WorkflowError(
        'STEP_NOT_AWAITING_APPROVAL',
        `Step "${stepKey}" is ${step.status}, not awaiting_approval`,
      );
    }

    const state = this.#activeRuns.get(runId);
    const waiter = state?.approvalWaiters.get(stepKey);
    if (!waiter) {
      const nextStatus = decision === 'approve' ? 'completed' : 'failed';
      await this.#storage.updateWorkflowStepRun(step.id, {
        status: nextStatus,
        ...(decision === 'reject'
          ? { error: note ?? 'Rejected via manual approval step' }
          : { error: null }),
        ...(note && decision === 'approve' ? { output: note } : {}),
        finishedAt: new Date().toISOString(),
      });
      if (decision === 'reject') {
        await this.#storage.updateWorkflowRunStatus(runId, 'failed', new Date().toISOString());
      }
      return (await this.#storage.getWorkflowRun(runId))!;
    }

    await new Promise<void>((resolveDone) => {
      waiter({
        decision,
        ...(note !== undefined ? { note } : {}),
        done: resolveDone,
      });
    });

    return (await this.#storage.getWorkflowRun(runId))!;
  }

  async cancelRun(runId: string): Promise<WorkflowRun> {
    const run = await this.#storage.getWorkflowRun(runId);
    if (!run) {
      throw new WorkflowError('RUN_NOT_FOUND', `Workflow run not found: ${runId}`);
    }
    if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
      return run;
    }

    const state = this.#activeRuns.get(runId);
    if (!state) {
      for (const step of run.steps) {
        if (step.status === 'pending' || step.status === 'running' || step.status === 'awaiting_approval') {
          await this.#storage.updateWorkflowStepRun(step.id, {
            status: 'cancelled',
            error: 'Cancelled before completion',
            finishedAt: new Date().toISOString(),
          });
        }
      }
      return (await this.#storage.updateWorkflowRunStatus(
        runId,
        'cancelled',
        new Date().toISOString(),
      ))!;
    }

    state.cancelled = true;
    for (const child of state.children) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore already exited child
      }
    }
    for (const [, waiter] of state.approvalWaiters.entries()) {
      waiter({
        decision: 'reject',
        note: 'Workflow run cancelled',
        cancelled: true,
        done: () => undefined,
      });
    }
    await state.promise;
    return (await this.#storage.getWorkflowRun(runId))!;
  }

  async tickSchedules(now: Date = new Date()): Promise<TriggerWorkflowRunResponse[]> {
    const workflows = await this.#storage.listWorkflowDefinitions();
    const bucket = now.toISOString().slice(0, 16);
    const triggered: TriggerWorkflowRunResponse[] = [];
    for (const wf of workflows) {
      if (!wf.enabled) continue;
      for (const trigger of wf.triggers) {
        if (trigger.kind !== 'schedule' || !trigger.cron) continue;
        if (!cronMatchesDate(trigger.cron, now)) continue;
        try {
          const res = await this.triggerRun(wf.id, {
            triggerKind: 'schedule',
            triggerKey: trigger.cron,
            deduplicationKey: `sched:${wf.id}:${bucket}`,
          });
          triggered.push(res);
          break;
        } catch {
          // Skip invalid or deleted workflows during background schedule scan
        }
      }
    }
    return triggered;
  }

  async close(): Promise<void> {
    if (this.#schedulerTimer) {
      clearInterval(this.#schedulerTimer);
    }
    const ids = [...this.#activeRuns.keys()];
    await Promise.allSettled(ids.map((id) => this.cancelRun(id)));
  }

  async #executeRun(
    workflow: WorkflowDefinition,
    project: Project,
    initialRun: WorkflowRun,
    state: ActiveWorkflowRunState,
  ): Promise<void> {
    try {
      await this.#storage.updateWorkflowRunStatus(initialRun.id, 'running', null);
      const specByKey = new Map(workflow.steps.map((s) => [s.stepKey, s]));
      const stepRuns = initialRun.steps.map((s) => ({ ...s }));
      const isTerminal = (st: WorkflowStepRun['status']) =>
        st === 'completed' || st === 'failed' || st === 'skipped' || st === 'cancelled';

      while (!state.cancelled && stepRuns.some((s) => !isTerminal(s.status))) {
        const readySteps = stepRuns.filter((stepRun) => {
          if (stepRun.status !== 'pending') return false;
          const spec = specByKey.get(stepRun.stepKey)!;
          return spec.dependsOn.every((depKey) => {
            const dep = stepRuns.find((cand) => cand.stepKey === depKey);
            return dep !== undefined && isTerminal(dep.status);
          });
        });

        if (readySteps.length === 0) {
          break;
        }

        const toRun: WorkflowStepRun[] = [];
        for (const stepRun of readySteps) {
          const spec = specByKey.get(stepRun.stepKey)!;
          const deps = spec.dependsOn
            .map((k) => stepRuns.find((cand) => cand.stepKey === k)!)
            .filter(Boolean);
          const allSucceeded = deps.every((d) => d.status === 'completed');
          const anyFailed = deps.some((d) => d.status === 'failed');
          const anyCancelled = deps.some((d) => d.status === 'cancelled');

          const shouldRun =
            spec.condition === 'always'
              ? !anyCancelled
              : spec.condition === 'on_failure'
                ? anyFailed
                : allSucceeded;

          if (!shouldRun) {
            const finishedAt = new Date().toISOString();
            stepRun.status = 'skipped';
            stepRun.finishedAt = finishedAt;
            stepRun.error = `Skipped because condition "${spec.condition}" was not satisfied`;
            await this.#storage.updateWorkflowStepRun(stepRun.id, {
              status: 'skipped',
              error: stepRun.error,
              finishedAt,
            });
          } else {
            toRun.push(stepRun);
          }
        }

        if (toRun.length > 0) {
          await Promise.all(
            toRun.map((stepRun) =>
              this.#executeStep(project, initialRun.id, specByKey.get(stepRun.stepKey)!, stepRun, state),
            ),
          );
        }
      }

      if (state.cancelled) {
        const finishedAt = new Date().toISOString();
        for (const stepRun of stepRuns) {
          if (!isTerminal(stepRun.status)) {
            stepRun.status = 'cancelled';
            stepRun.finishedAt = finishedAt;
            await this.#storage.updateWorkflowStepRun(stepRun.id, {
              status: 'cancelled',
              error: 'Workflow run cancelled',
              finishedAt,
            });
          }
        }
        await this.#storage.updateWorkflowRunStatus(initialRun.id, 'cancelled', finishedAt);
        return;
      }

      const anyStepFailed = stepRuns.some((s) => s.status === 'failed');
      const finalStatus = anyStepFailed ? 'failed' : 'completed';
      await this.#storage.updateWorkflowRunStatus(initialRun.id, finalStatus, new Date().toISOString());
    } finally {
      this.#activeRuns.delete(initialRun.id);
    }
  }

  async #executeStep(
    project: Project,
    runId: string,
    spec: WorkflowStepSpec,
    stepRun: WorkflowStepRun,
    state: ActiveWorkflowRunState,
  ): Promise<void> {
    const startedAt = new Date().toISOString();
    stepRun.status = 'running';
    stepRun.startedAt = startedAt;
    await this.#storage.updateWorkflowStepRun(stepRun.id, {
      status: 'running',
      attempt: 1,
      startedAt,
    });

    if (spec.kind === 'manual_approval') {
      stepRun.status = 'awaiting_approval';
      await this.#storage.updateWorkflowStepRun(stepRun.id, {
        status: 'awaiting_approval',
        attempt: 1,
        output: spec.approvalMessage ?? 'Awaiting manual workflow approval',
      });
      await this.#storage.updateWorkflowRunStatus(runId, 'awaiting_approval', null);

      const resolution = await new Promise<ApprovalResolution>((resolveWaiter) => {
        state.approvalWaiters.set(spec.stepKey, (res) => {
          state.approvalWaiters.delete(spec.stepKey);
          resolveWaiter(res);
        });
        if (state.cancelled) {
          state.approvalWaiters.delete(spec.stepKey);
          resolveWaiter({
            decision: 'reject',
            note: 'Workflow run cancelled',
            cancelled: true,
            done: () => undefined,
          });
        }
      });

      const finishedAt = new Date().toISOString();
      if (resolution.cancelled || state.cancelled) {
        stepRun.status = 'cancelled';
        stepRun.finishedAt = finishedAt;
        stepRun.error = resolution.note ?? 'Workflow run cancelled';
        await this.#storage.updateWorkflowStepRun(stepRun.id, {
          status: 'cancelled',
          error: stepRun.error,
          finishedAt,
        });
        resolution.done();
        return;
      }

      if (resolution.decision === 'approve') {
        stepRun.status = 'completed';
        stepRun.finishedAt = finishedAt;
        await this.#storage.updateWorkflowStepRun(stepRun.id, {
          status: 'completed',
          output: resolution.note ?? 'Approved',
          error: null,
          finishedAt,
        });
      } else {
        stepRun.status = 'failed';
        stepRun.finishedAt = finishedAt;
        stepRun.error = resolution.note ?? 'Rejected at manual approval gate';
        await this.#storage.updateWorkflowStepRun(stepRun.id, {
          status: 'failed',
          error: stepRun.error,
          finishedAt,
        });
      }
      await this.#storage.updateWorkflowRunStatus(runId, 'running', null);
      resolution.done();
      return;
    }

    if (spec.kind === 'agent_turn') {
      const runtimeId = spec.runtimeId ?? 'replay-fixture';
      try {
        const session = await this.#storage.createSession(project.id, {
          title: `[flow:${spec.stepKey}] ${spec.name}`,
          runtimeId,
          policyProfile: 'balanced',
          isolationTier: 'protocol_gated',
        });
        await this.#sessionRunner.startTurn(session.id, {
          prompt: spec.prompt!,
          runtimeId,
          includeProjectContext: true,
          maxContextChars: 4_000,
        });
        const doneSession = await this.#sessionRunner.waitForSessionTurn(session.id);
        const finishedAt = new Date().toISOString();
        if (doneSession?.status === 'succeeded') {
          const artifacts = await this.#collectArtifacts(project.rootPath, spec.artifactPaths);
          stepRun.status = 'completed';
          stepRun.finishedAt = finishedAt;
          stepRun.artifacts = artifacts;
          await this.#storage.updateWorkflowStepRun(stepRun.id, {
            status: 'completed',
            attempt: 1,
            output: `Agent turn completed in session ${session.id}`,
            artifacts,
            finishedAt,
          });
        } else {
          stepRun.status = 'failed';
          stepRun.finishedAt = finishedAt;
          stepRun.error = `Agent session ${session.id} ended with status ${doneSession?.status ?? 'unknown'}`;
          await this.#storage.updateWorkflowStepRun(stepRun.id, {
            status: 'failed',
            attempt: 1,
            error: stepRun.error,
            finishedAt,
          });
        }
      } catch (err) {
        const finishedAt = new Date().toISOString();
        stepRun.status = 'failed';
        stepRun.finishedAt = finishedAt;
        stepRun.error = err instanceof Error ? err.message : String(err);
        await this.#storage.updateWorkflowStepRun(stepRun.id, {
          status: 'failed',
          attempt: 1,
          error: stepRun.error,
          finishedAt,
        });
      }
      return;
    }

    // command or quality_gate
    let stepCwd: string;
    try {
      stepCwd = assertPathWithinRoot(project.rootPath, spec.cwdRelative ?? '.', {
        allowGitMetadata: false,
      });
    } catch (err) {
      const finishedAt = new Date().toISOString();
      stepRun.status = 'failed';
      stepRun.finishedAt = finishedAt;
      stepRun.error = err instanceof PathSecurityError ? err.message : String(err);
      await this.#storage.updateWorkflowStepRun(stepRun.id, {
        status: 'failed',
        attempt: 1,
        error: stepRun.error,
        finishedAt,
      });
      return;
    }

    const maxAttempts = spec.maxRetries + 1;
    let lastExitCode: number | null = null;
    let lastOutput = '';
    let lastError: string | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (state.cancelled) {
        const finishedAt = new Date().toISOString();
        stepRun.status = 'cancelled';
        stepRun.finishedAt = finishedAt;
        await this.#storage.updateWorkflowStepRun(stepRun.id, {
          status: 'cancelled',
          attempt,
          error: 'Workflow run cancelled',
          finishedAt,
        });
        return;
      }

      stepRun.attempt = attempt;
      await this.#storage.updateWorkflowStepRun(stepRun.id, { attempt });

      const execRes = await this.#spawnCommandStep(
        spec.command!,
        spec.args,
        stepCwd,
        spec.timeoutMs,
        state.children,
      );
      lastExitCode = execRes.exitCode;
      lastOutput = execRes.output;
      lastError = execRes.error;

      if (execRes.exitCode === 0 && !execRes.timedOut && !state.cancelled) {
        try {
          const artifacts = await this.#collectArtifacts(project.rootPath, spec.artifactPaths);
          const finishedAt = new Date().toISOString();
          stepRun.status = 'completed';
          stepRun.exitCode = 0;
          stepRun.output = lastOutput;
          stepRun.artifacts = artifacts;
          stepRun.finishedAt = finishedAt;
          await this.#storage.updateWorkflowStepRun(stepRun.id, {
            status: 'completed',
            attempt,
            exitCode: 0,
            output: lastOutput,
            artifacts,
            error: null,
            finishedAt,
          });
          return;
        } catch (err) {
          lastExitCode = 1;
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
    }

    const finishedAt = new Date().toISOString();
    stepRun.status = state.cancelled ? 'cancelled' : 'failed';
    stepRun.exitCode = lastExitCode;
    stepRun.output = lastOutput;
    stepRun.error =
      lastError ?? `Command exited with code ${lastExitCode ?? 'unknown'} after ${maxAttempts} attempt(s)`;
    stepRun.finishedAt = finishedAt;
    await this.#storage.updateWorkflowStepRun(stepRun.id, {
      status: stepRun.status,
      attempt: stepRun.attempt,
      exitCode: lastExitCode,
      output: lastOutput,
      error: stepRun.error,
      finishedAt,
    });
  }

  async #spawnCommandStep(
    command: string,
    args: readonly string[],
    cwd: string,
    timeoutMs: number,
    children: Set<ChildProcess>,
  ): Promise<{
    readonly exitCode: number | null;
    readonly output: string;
    readonly error: string | null;
    readonly timedOut: boolean;
  }> {
    return new Promise((resolve) => {
      const child = spawn(command, args, {
        cwd,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      children.add(child);

      let output = '';
      let timedOut = false;
      let spawnError: string | null = null;
      const append = (chunk: Buffer) => {
        if (output.length < MAX_STEP_OUTPUT_BYTES) {
          output += chunk.toString('utf8').slice(0, MAX_STEP_OUTPUT_BYTES - output.length);
        }
      };

      child.stdout?.on('data', append);
      child.stderr?.on('data', append);

      const timer = setTimeout(() => {
        timedOut = true;
        spawnError = `Step timed out after ${timeoutMs}ms`;
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore exit race
        }
      }, timeoutMs);
      timer.unref();

      const finish = (code: number | null) => {
        clearTimeout(timer);
        children.delete(child);
        resolve({
          exitCode: code,
          output: redactSecrets(output),
          error: spawnError,
          timedOut,
        });
      };

      child.on('error', (err) => {
        spawnError = err.message;
        finish(null);
      });
      child.on('close', (code) => {
        finish(code);
      });
    });
  }

  async #collectArtifacts(
    projectRoot: string,
    artifactPaths: readonly string[],
  ): Promise<WorkflowArtifact[]> {
    const results: WorkflowArtifact[] = [];
    for (const relPath of artifactPaths) {
      const canonical = assertPathWithinRoot(projectRoot, relPath, { allowGitMetadata: false });
      const data = await fs.readFile(canonical);
      const sha256 = crypto.createHash('sha256').update(data).digest('hex');
      results.push({
        path: relPath,
        sha256,
        bytes: data.byteLength,
      });
    }
    return results;
  }
}
