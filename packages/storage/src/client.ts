import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type {
  AppendEventInput,
  ContextEntry,
  ContextEntryKind,
  CreateContextEntryInput,
  CreateCustomAgentInput,
  CreateMcpServerInput,
  CreateProjectInput,
  CreateSessionInput,
  CreateWorkflowDefinitionInput,
  CustomAgent,
  DiagnosticsAuditEntry,
  EventEnvelopeV1,
  HandoffBundle,
  McpServer,
  MemoryEntry,
  MemoryScope,
  NodeRole,
  OrchestrationRun,
  OrchestrationStatus,
  OrchestrationTask,
  OrchestrationTaskStatus,
  PairedNode,
  PermissionProfile,
  Project,
  RecoveredSession,
  Session,
  SessionStatus,
  SkillEntry,
  StorageDiagnostics,
  TelemetryPreferences,
  UpdateContextEntryInput,
  UpdateCustomAgentInput,
  UpdateMcpServerInput,
  UpdateMemoryEntryInput,
  UpdateSessionInput,
  UpdateSkillInput,
  UpdateTelemetryPreferencesInput,
  UpdateWorkflowDefinitionInput,
  WorkflowArtifact,
  WorkflowDefinition,
  WorkflowRun,
  WorkflowRunStatus,
  WorkflowStepRun,
  WorkflowStepRunStatus,
  WorkflowStepSpec,
  WorkflowTriggerKind,
} from '@sapcode/contracts';
import type { StorageRpcRequest, StorageRpcResponse } from './worker.js';

function resolveWorkerPath(): string {
  const siblingJs = path.resolve(import.meta.dirname, 'worker.js');
  if (fs.existsSync(siblingJs)) {
    return siblingJs;
  }
  const distJs = path.resolve(import.meta.dirname, '../dist/worker.js');
  if (fs.existsSync(distJs)) {
    return distJs;
  }
  throw new Error('Compiled storage worker.js not found. Run `pnpm build` first.');
}

export class StorageClient {
  readonly #worker: Worker;
  readonly #pending = new Map<
    string,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  readonly #readyPromise: Promise<void>;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.#worker = new Worker(resolveWorkerPath(), {
      workerData: { dbPath },
    });

    this.#readyPromise = new Promise<void>((resolve, reject) => {
      const onMessage = (msg: StorageRpcResponse): void => {
        if (msg.id === '__ready__') {
          resolve();
          return;
        }
        const entry = this.#pending.get(msg.id);
        if (!entry) return;
        this.#pending.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(msg.error));
        }
      };

      this.#worker.on('message', onMessage);
      this.#worker.on('error', (err) => {
        reject(err);
        for (const pending of this.#pending.values()) {
          pending.reject(err);
        }
        this.#pending.clear();
      });
    });
  }

  async #call<T>(reqBuilder: (id: string) => StorageRpcRequest): Promise<T> {
    await this.#readyPromise;
    const id = crypto.randomUUID();
    const req = reqBuilder(id);
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
      });
      this.#worker.postMessage(req);
    });
  }

  createProject(input: CreateProjectInput): Promise<Project> {
    return this.#call((id) => ({ id, op: 'createProject', input }));
  }

  listProjects(): Promise<Project[]> {
    return this.#call((id) => ({ id, op: 'listProjects' }));
  }

  getProject(projectId: string): Promise<Project | null> {
    return this.#call((id) => ({ id, op: 'getProject', projectId }));
  }

  deleteProject(projectId: string): Promise<boolean> {
    return this.#call((id) => ({ id, op: 'deleteProject', projectId }));
  }

  createSession(projectId: string, input: CreateSessionInput): Promise<Session> {
    return this.#call((id) => ({ id, op: 'createSession', projectId, input }));
  }

  listSessions(projectId: string): Promise<Session[]> {
    return this.#call((id) => ({ id, op: 'listSessions', projectId }));
  }

  getSession(sessionId: string): Promise<Session | null> {
    return this.#call((id) => ({ id, op: 'getSession', sessionId }));
  }

  updateSession(sessionId: string, patch: UpdateSessionInput): Promise<Session | null> {
    return this.#call((id) => ({ id, op: 'updateSession', sessionId, patch }));
  }

  deleteSession(sessionId: string): Promise<boolean> {
    return this.#call((id) => ({ id, op: 'deleteSession', sessionId }));
  }

  appendEventWithOutbox(
    sessionId: string,
    input: AppendEventInput,
    options: { readonly nextStatus?: SessionStatus; readonly outboxKind?: string } = {},
  ): Promise<EventEnvelopeV1> {
    return this.#call((id) => ({
      id,
      op: 'appendEventWithOutbox',
      sessionId,
      input,
      ...(options.nextStatus !== undefined ? { nextStatus: options.nextStatus } : {}),
      ...(options.outboxKind !== undefined ? { outboxKind: options.outboxKind } : {}),
    }));
  }

  listEventsAfter(sessionId: string, afterSeq: number, limit?: number): Promise<EventEnvelopeV1[]> {
    return this.#call((id) => ({
      id,
      op: 'listEventsAfter',
      sessionId,
      afterSeq,
      ...(limit !== undefined ? { limit } : {}),
    }));
  }

  recordAudit(entry: {
    readonly actor: string;
    readonly action: string;
    readonly target: string;
    readonly decision: string;
    readonly correlationId: string;
  }): Promise<{ readonly auditId: string; readonly timestamp: string }> {
    return this.#call((id) => ({ id, op: 'recordAudit', ...entry }));
  }

  createContextEntry(projectId: string, input: CreateContextEntryInput): Promise<ContextEntry> {
    return this.#call((id) => ({ id, op: 'createContextEntry', projectId, input }));
  }

  listContextEntries(
    projectId: string,
    options: { readonly kind?: ContextEntryKind; readonly pinnedOnly?: boolean; readonly limit?: number } = {},
  ): Promise<ContextEntry[]> {
    return this.#call((id) => ({
      id,
      op: 'listContextEntries',
      projectId,
      ...(options.kind !== undefined ? { kind: options.kind } : {}),
      ...(options.pinnedOnly !== undefined ? { pinnedOnly: options.pinnedOnly } : {}),
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
    }));
  }

  updateContextEntry(entryId: string, patch: UpdateContextEntryInput): Promise<ContextEntry | null> {
    return this.#call((id) => ({ id, op: 'updateContextEntry', entryId, patch }));
  }

  deleteContextEntry(entryId: string): Promise<boolean> {
    return this.#call((id) => ({ id, op: 'deleteContextEntry', entryId }));
  }

  recoverInterruptedSessions(): Promise<RecoveredSession[]> {
    return this.#call((id) => ({ id, op: 'recoverInterruptedSessions' }));
  }

  createMemoryEntry(input: {
    readonly scope: MemoryScope;
    readonly scopeId: string;
    readonly projectId: string | null;
    readonly kind: ContextEntryKind;
    readonly title: string;
    readonly content: string;
    readonly sourcePath: string | null;
    readonly sourceSha256: string | null;
    readonly pinned: boolean;
    readonly locked: boolean;
  }): Promise<MemoryEntry> {
    return this.#call((id) => ({ id, op: 'createMemoryEntry', input }));
  }

  listMemoryEntries(filter: {
    readonly projectId: string;
    readonly scope?: MemoryScope;
    readonly limit?: number;
  }): Promise<MemoryEntry[]> {
    return this.#call((id) => ({
      id,
      op: 'listMemoryEntries',
      projectId: filter.projectId,
      ...(filter.scope !== undefined ? { scope: filter.scope } : {}),
      ...(filter.limit !== undefined ? { limit: filter.limit } : {}),
    }));
  }

  searchMemoryEntries(input: {
    readonly query: string;
    readonly projectId: string;
    readonly scopes?: readonly MemoryScope[];
    readonly limit?: number;
  }): Promise<Array<{ readonly entry: MemoryEntry; readonly score: number; readonly snippet: string }>> {
    return this.#call((id) => ({
      id,
      op: 'searchMemoryEntries',
      query: input.query,
      projectId: input.projectId,
      ...(input.scopes !== undefined ? { scopes: input.scopes } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
    }));
  }

  updateMemoryEntry(entryId: string, patch: UpdateMemoryEntryInput): Promise<MemoryEntry | null> {
    return this.#call((id) => ({ id, op: 'updateMemoryEntry', entryId, patch }));
  }

  deleteMemoryEntry(entryId: string): Promise<boolean> {
    return this.#call((id) => ({ id, op: 'deleteMemoryEntry', entryId }));
  }

  recordHandoff(bundle: HandoffBundle): Promise<HandoffBundle> {
    return this.#call((id) => ({ id, op: 'recordHandoff', bundle }));
  }

  listHandoffs(projectId: string): Promise<HandoffBundle[]> {
    return this.#call((id) => ({ id, op: 'listHandoffs', projectId }));
  }

  createCustomAgent(input: CreateCustomAgentInput): Promise<CustomAgent> {
    return this.#call((id) => ({ id, op: 'createCustomAgent', input }));
  }

  listCustomAgents(includeArchived = false): Promise<CustomAgent[]> {
    return this.#call((id) => ({ id, op: 'listCustomAgents', includeArchived }));
  }

  getCustomAgent(agentId: string): Promise<CustomAgent | null> {
    return this.#call((id) => ({ id, op: 'getCustomAgent', agentId }));
  }

  updateCustomAgent(agentId: string, patch: UpdateCustomAgentInput): Promise<CustomAgent | null> {
    return this.#call((id) => ({ id, op: 'updateCustomAgent', agentId, patch }));
  }

  cloneCustomAgent(agentId: string, newName?: string): Promise<CustomAgent | null> {
    return this.#call((id) => ({
      id,
      op: 'cloneCustomAgent',
      agentId,
      ...(newName !== undefined ? { newName } : {}),
    }));
  }

  deleteCustomAgent(agentId: string): Promise<boolean> {
    return this.#call((id) => ({ id, op: 'deleteCustomAgent', agentId }));
  }

  createOrchestrationRun(input: {
    readonly projectId: string;
    readonly title: string;
    readonly parentPolicyProfile: PermissionProfile;
    readonly maxConcurrency: number;
    readonly resolvedTasks: ReadonlyArray<{
      readonly taskKey: string;
      readonly title: string;
      readonly prompt: string;
      readonly runtimeId: string;
      readonly customAgentId: string | null;
      readonly policyProfile: PermissionProfile;
      readonly dependsOn: readonly string[];
      readonly ownedPaths: readonly string[];
      readonly useIsolatedWorktree: boolean;
    }>;
  }): Promise<OrchestrationRun> {
    return this.#call((id) => ({ id, op: 'createOrchestrationRun', ...input }));
  }

  listOrchestrationRuns(projectId: string): Promise<OrchestrationRun[]> {
    return this.#call((id) => ({ id, op: 'listOrchestrationRuns', projectId }));
  }

  getOrchestrationRun(runId: string): Promise<OrchestrationRun | null> {
    return this.#call((id) => ({ id, op: 'getOrchestrationRun', runId }));
  }

  updateOrchestrationRunStatus(runId: string, status: OrchestrationStatus): Promise<OrchestrationRun | null> {
    return this.#call((id) => ({ id, op: 'updateOrchestrationRunStatus', runId, status }));
  }

  updateOrchestrationTask(
    taskId: string,
    patch: {
      readonly status?: OrchestrationTaskStatus;
      readonly sessionId?: string | null;
      readonly worktreePath?: string | null;
      readonly outputSummary?: string | null;
      readonly error?: string | null;
    },
  ): Promise<OrchestrationTask | null> {
    return this.#call((id) => ({ id, op: 'updateOrchestrationTask', taskId, patch }));
  }

  createMcpServer(input: CreateMcpServerInput): Promise<McpServer> {
    return this.#call((id) => ({ id, op: 'createMcpServer', input }));
  }

  listMcpServers(projectId?: string): Promise<McpServer[]> {
    return this.#call((id) => ({
      id,
      op: 'listMcpServers',
      ...(projectId !== undefined ? { projectId } : {}),
    }));
  }

  getMcpServer(serverId: string): Promise<McpServer | null> {
    return this.#call((id) => ({ id, op: 'getMcpServer', serverId }));
  }

  updateMcpServer(serverId: string, patch: UpdateMcpServerInput): Promise<McpServer | null> {
    return this.#call((id) => ({ id, op: 'updateMcpServer', serverId, patch }));
  }

  deleteMcpServer(serverId: string): Promise<boolean> {
    return this.#call((id) => ({ id, op: 'deleteMcpServer', serverId }));
  }

  upsertSkillEntry(input: {
    readonly projectId: string | null;
    readonly name: string;
    readonly description: string;
    readonly sourcePath: string;
    readonly contentSha256: string;
    readonly version: string | null;
    readonly compatibleRuntimes: readonly string[];
  }): Promise<SkillEntry> {
    return this.#call((id) => ({ id, op: 'upsertSkillEntry', input }));
  }

  listSkills(projectId?: string): Promise<SkillEntry[]> {
    return this.#call((id) => ({
      id,
      op: 'listSkills',
      ...(projectId !== undefined ? { projectId } : {}),
    }));
  }

  getSkill(skillId: string): Promise<SkillEntry | null> {
    return this.#call((id) => ({ id, op: 'getSkill', skillId }));
  }

  updateSkill(skillId: string, patch: UpdateSkillInput): Promise<SkillEntry | null> {
    return this.#call((id) => ({ id, op: 'updateSkill', skillId, patch }));
  }

  deleteSkill(skillId: string): Promise<boolean> {
    return this.#call((id) => ({ id, op: 'deleteSkill', skillId }));
  }

  createPairedNode(input: {
    readonly name: string;
    readonly platform: string;
    readonly role: NodeRole;
    readonly capabilities: readonly string[];
    readonly tokenSha256: string;
  }): Promise<PairedNode> {
    return this.#call((id) => ({ id, op: 'createPairedNode', input }));
  }

  listPairedNodes(): Promise<PairedNode[]> {
    return this.#call((id) => ({ id, op: 'listPairedNodes' }));
  }

  getPairedNode(nodeId: string): Promise<PairedNode | null> {
    return this.#call((id) => ({ id, op: 'getPairedNode', nodeId }));
  }

  findActiveNodeByTokenHash(tokenSha256: string): Promise<PairedNode | null> {
    return this.#call((id) => ({ id, op: 'findActiveNodeByTokenHash', tokenSha256 }));
  }

  touchPairedNode(nodeId: string, capabilities?: readonly string[]): Promise<PairedNode | null> {
    return this.#call((id) => ({
      id,
      op: 'touchPairedNode',
      nodeId,
      ...(capabilities !== undefined ? { capabilities } : {}),
    }));
  }

  revokePairedNode(nodeId: string): Promise<PairedNode | null> {
    return this.#call((id) => ({ id, op: 'revokePairedNode', nodeId }));
  }

  createWorkflowDefinition(
    projectId: string,
    input: CreateWorkflowDefinitionInput,
  ): Promise<WorkflowDefinition> {
    return this.#call((id) => ({ id, op: 'createWorkflowDefinition', projectId, input }));
  }

  listWorkflowDefinitions(projectId?: string): Promise<WorkflowDefinition[]> {
    return this.#call((id) => ({
      id,
      op: 'listWorkflowDefinitions',
      ...(projectId !== undefined ? { projectId } : {}),
    }));
  }

  getWorkflowDefinition(workflowId: string): Promise<WorkflowDefinition | null> {
    return this.#call((id) => ({ id, op: 'getWorkflowDefinition', workflowId }));
  }

  updateWorkflowDefinition(
    workflowId: string,
    patch: UpdateWorkflowDefinitionInput,
  ): Promise<WorkflowDefinition | null> {
    return this.#call((id) => ({ id, op: 'updateWorkflowDefinition', workflowId, patch }));
  }

  deleteWorkflowDefinition(workflowId: string): Promise<boolean> {
    return this.#call((id) => ({ id, op: 'deleteWorkflowDefinition', workflowId }));
  }

  createWorkflowRun(input: {
    readonly workflowId: string;
    readonly projectId: string;
    readonly workflowVersion: number;
    readonly triggerKind: WorkflowTriggerKind;
    readonly triggerKey?: string;
    readonly deduplicationKey?: string;
    readonly steps: readonly WorkflowStepSpec[];
  }): Promise<{ readonly run: WorkflowRun; readonly deduplicated: boolean }> {
    return this.#call((id) => ({ id, op: 'createWorkflowRun', input }));
  }

  getWorkflowRun(runId: string): Promise<WorkflowRun | null> {
    return this.#call((id) => ({ id, op: 'getWorkflowRun', runId }));
  }

  listWorkflowRuns(projectId: string, workflowId?: string): Promise<WorkflowRun[]> {
    return this.#call((id) => ({
      id,
      op: 'listWorkflowRuns',
      projectId,
      ...(workflowId !== undefined ? { workflowId } : {}),
    }));
  }

  updateWorkflowRunStatus(
    runId: string,
    status: WorkflowRunStatus,
    finishedAt?: string | null,
  ): Promise<WorkflowRun | null> {
    return this.#call((id) => ({
      id,
      op: 'updateWorkflowRunStatus',
      runId,
      status,
      ...(finishedAt !== undefined ? { finishedAt } : {}),
    }));
  }

  updateWorkflowStepRun(
    stepRunId: string,
    patch: {
      readonly status?: WorkflowStepRunStatus;
      readonly attempt?: number;
      readonly exitCode?: number | null;
      readonly output?: string;
      readonly artifacts?: readonly WorkflowArtifact[];
      readonly error?: string | null;
      readonly startedAt?: string | null;
      readonly finishedAt?: string | null;
    },
  ): Promise<WorkflowStepRun | null> {
    return this.#call((id) => ({ id, op: 'updateWorkflowStepRun', stepRunId, patch }));
  }

  getTelemetryPreferences(): Promise<TelemetryPreferences> {
    return this.#call((id) => ({ id, op: 'getTelemetryPreferences' }));
  }

  updateTelemetryPreferences(patch: UpdateTelemetryPreferencesInput): Promise<TelemetryPreferences> {
    return this.#call((id) => ({ id, op: 'updateTelemetryPreferences', patch }));
  }

  getSystemSetting(key: string): Promise<{ readonly valueJson: string; readonly updatedAt: string } | null> {
    return this.#call((id) => ({ id, op: 'getSystemSetting', key }));
  }

  setSystemSetting(
    key: string,
    valueJson: string,
  ): Promise<{ readonly valueJson: string; readonly updatedAt: string }> {
    return this.#call((id) => ({ id, op: 'setSystemSetting', key, valueJson }));
  }

  getStorageDiagnostics(): Promise<{
    readonly storage: StorageDiagnostics;
    readonly recentAuditEntries: DiagnosticsAuditEntry[];
  }> {
    return this.#call((id) => ({ id, op: 'getStorageDiagnostics' }));
  }

  async close(): Promise<void> {
    await this.#call((id) => ({ id, op: 'close' }));
    await this.#worker.terminate();
  }
}
