import crypto from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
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
  McpScope,
  McpServer,
  McpTransport,
  MemoryEntry,
  MemoryScope,
  MigrationRecord,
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
  SkillSelectionMode,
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
  WorkflowStepKind,
  WorkflowStepRun,
  WorkflowStepRunStatus,
  WorkflowStepSpec,
  WorkflowTrigger,
  WorkflowTriggerKind,
} from '@sapcode/contracts';
import { SCHEMA_VERSION_V1 } from '@sapcode/contracts';
import { redactSecrets, redactUnknown } from '@sapcode/security';
import { applyMigrations } from './migrations.js';

export type StorageRpcRequest =
  | { readonly id: string; readonly op: 'createProject'; readonly input: CreateProjectInput }
  | { readonly id: string; readonly op: 'listProjects' }
  | { readonly id: string; readonly op: 'getProject'; readonly projectId: string }
  | { readonly id: string; readonly op: 'deleteProject'; readonly projectId: string }
  | {
      readonly id: string;
      readonly op: 'createSession';
      readonly projectId: string;
      readonly input: CreateSessionInput;
    }
  | { readonly id: string; readonly op: 'listSessions'; readonly projectId: string }
  | { readonly id: string; readonly op: 'getSession'; readonly sessionId: string }
  | {
      readonly id: string;
      readonly op: 'updateSession';
      readonly sessionId: string;
      readonly patch: UpdateSessionInput;
    }
  | { readonly id: string; readonly op: 'deleteSession'; readonly sessionId: string }
  | {
      readonly id: string;
      readonly op: 'appendEventWithOutbox';
      readonly sessionId: string;
      readonly input: AppendEventInput;
      readonly nextStatus?: SessionStatus;
      readonly outboxKind?: string;
    }
  | {
      readonly id: string;
      readonly op: 'listEventsAfter';
      readonly sessionId: string;
      readonly afterSeq: number;
      readonly limit?: number;
    }
  | {
      readonly id: string;
      readonly op: 'recordAudit';
      readonly actor: string;
      readonly action: string;
      readonly target: string;
      readonly decision: string;
      readonly correlationId: string;
    }
  | {
      readonly id: string;
      readonly op: 'createContextEntry';
      readonly projectId: string;
      readonly input: CreateContextEntryInput;
    }
  | {
      readonly id: string;
      readonly op: 'listContextEntries';
      readonly projectId: string;
      readonly kind?: ContextEntryKind;
      readonly pinnedOnly?: boolean;
      readonly limit?: number;
    }
  | {
      readonly id: string;
      readonly op: 'updateContextEntry';
      readonly entryId: string;
      readonly patch: UpdateContextEntryInput;
    }
  | { readonly id: string; readonly op: 'deleteContextEntry'; readonly entryId: string }
  | { readonly id: string; readonly op: 'recoverInterruptedSessions' }
  | {
      readonly id: string;
      readonly op: 'createMemoryEntry';
      readonly input: {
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
      };
    }
  | {
      readonly id: string;
      readonly op: 'listMemoryEntries';
      readonly projectId: string;
      readonly scope?: MemoryScope;
      readonly limit?: number;
    }
  | {
      readonly id: string;
      readonly op: 'searchMemoryEntries';
      readonly query: string;
      readonly projectId: string;
      readonly scopes?: readonly MemoryScope[];
      readonly limit?: number;
    }
  | {
      readonly id: string;
      readonly op: 'updateMemoryEntry';
      readonly entryId: string;
      readonly patch: UpdateMemoryEntryInput;
    }
  | { readonly id: string; readonly op: 'deleteMemoryEntry'; readonly entryId: string }
  | { readonly id: string; readonly op: 'recordHandoff'; readonly bundle: HandoffBundle }
  | { readonly id: string; readonly op: 'listHandoffs'; readonly projectId: string }
  | { readonly id: string; readonly op: 'createCustomAgent'; readonly input: CreateCustomAgentInput }
  | { readonly id: string; readonly op: 'listCustomAgents'; readonly includeArchived?: boolean }
  | { readonly id: string; readonly op: 'getCustomAgent'; readonly agentId: string }
  | {
      readonly id: string;
      readonly op: 'updateCustomAgent';
      readonly agentId: string;
      readonly patch: UpdateCustomAgentInput;
    }
  | { readonly id: string; readonly op: 'cloneCustomAgent'; readonly agentId: string; readonly newName?: string }
  | { readonly id: string; readonly op: 'deleteCustomAgent'; readonly agentId: string }
  | {
      readonly id: string;
      readonly op: 'createOrchestrationRun';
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
    }
  | { readonly id: string; readonly op: 'listOrchestrationRuns'; readonly projectId: string }
  | { readonly id: string; readonly op: 'getOrchestrationRun'; readonly runId: string }
  | {
      readonly id: string;
      readonly op: 'updateOrchestrationRunStatus';
      readonly runId: string;
      readonly status: OrchestrationStatus;
    }
  | {
      readonly id: string;
      readonly op: 'updateOrchestrationTask';
      readonly taskId: string;
      readonly patch: {
        readonly status?: OrchestrationTaskStatus;
        readonly sessionId?: string | null;
        readonly worktreePath?: string | null;
        readonly outputSummary?: string | null;
        readonly error?: string | null;
      };
    }
  | { readonly id: string; readonly op: 'createMcpServer'; readonly input: CreateMcpServerInput }
  | { readonly id: string; readonly op: 'listMcpServers'; readonly projectId?: string }
  | { readonly id: string; readonly op: 'getMcpServer'; readonly serverId: string }
  | {
      readonly id: string;
      readonly op: 'updateMcpServer';
      readonly serverId: string;
      readonly patch: UpdateMcpServerInput;
    }
  | { readonly id: string; readonly op: 'deleteMcpServer'; readonly serverId: string }
  | {
      readonly id: string;
      readonly op: 'upsertSkillEntry';
      readonly input: {
        readonly projectId: string | null;
        readonly name: string;
        readonly description: string;
        readonly sourcePath: string;
        readonly contentSha256: string;
        readonly version: string | null;
        readonly compatibleRuntimes: readonly string[];
      };
    }
  | { readonly id: string; readonly op: 'listSkills'; readonly projectId?: string }
  | { readonly id: string; readonly op: 'getSkill'; readonly skillId: string }
  | {
      readonly id: string;
      readonly op: 'updateSkill';
      readonly skillId: string;
      readonly patch: UpdateSkillInput;
    }
  | { readonly id: string; readonly op: 'deleteSkill'; readonly skillId: string }
  | {
      readonly id: string;
      readonly op: 'createPairedNode';
      readonly input: {
        readonly name: string;
        readonly platform: string;
        readonly role: NodeRole;
        readonly capabilities: readonly string[];
        readonly tokenSha256: string;
      };
    }
  | { readonly id: string; readonly op: 'listPairedNodes' }
  | { readonly id: string; readonly op: 'getPairedNode'; readonly nodeId: string }
  | { readonly id: string; readonly op: 'findActiveNodeByTokenHash'; readonly tokenSha256: string }
  | {
      readonly id: string;
      readonly op: 'touchPairedNode';
      readonly nodeId: string;
      readonly capabilities?: readonly string[];
    }
  | { readonly id: string; readonly op: 'revokePairedNode'; readonly nodeId: string }
  | {
      readonly id: string;
      readonly op: 'createWorkflowDefinition';
      readonly projectId: string;
      readonly input: CreateWorkflowDefinitionInput;
    }
  | { readonly id: string; readonly op: 'listWorkflowDefinitions'; readonly projectId?: string }
  | { readonly id: string; readonly op: 'getWorkflowDefinition'; readonly workflowId: string }
  | {
      readonly id: string;
      readonly op: 'updateWorkflowDefinition';
      readonly workflowId: string;
      readonly patch: UpdateWorkflowDefinitionInput;
    }
  | { readonly id: string; readonly op: 'deleteWorkflowDefinition'; readonly workflowId: string }
  | {
      readonly id: string;
      readonly op: 'createWorkflowRun';
      readonly input: {
        readonly workflowId: string;
        readonly projectId: string;
        readonly workflowVersion: number;
        readonly triggerKind: WorkflowTriggerKind;
        readonly triggerKey?: string;
        readonly deduplicationKey?: string;
        readonly steps: readonly WorkflowStepSpec[];
      };
    }
  | { readonly id: string; readonly op: 'getWorkflowRun'; readonly runId: string }
  | {
      readonly id: string;
      readonly op: 'listWorkflowRuns';
      readonly projectId: string;
      readonly workflowId?: string;
    }
  | {
      readonly id: string;
      readonly op: 'updateWorkflowRunStatus';
      readonly runId: string;
      readonly status: WorkflowRunStatus;
      readonly finishedAt?: string | null;
    }
  | {
      readonly id: string;
      readonly op: 'updateWorkflowStepRun';
      readonly stepRunId: string;
      readonly patch: {
        readonly status?: WorkflowStepRunStatus;
        readonly attempt?: number;
        readonly exitCode?: number | null;
        readonly output?: string;
        readonly artifacts?: readonly WorkflowArtifact[];
        readonly error?: string | null;
        readonly startedAt?: string | null;
        readonly finishedAt?: string | null;
      };
    }
  | { readonly id: string; readonly op: 'getTelemetryPreferences' }
  | {
      readonly id: string;
      readonly op: 'updateTelemetryPreferences';
      readonly patch: UpdateTelemetryPreferencesInput;
    }
  | { readonly id: string; readonly op: 'getSystemSetting'; readonly key: string }
  | {
      readonly id: string;
      readonly op: 'setSystemSetting';
      readonly key: string;
      readonly valueJson: string;
    }
  | { readonly id: string; readonly op: 'getStorageDiagnostics' }
  | { readonly id: string; readonly op: 'close' };

export type StorageRpcResponse =
  | { readonly id: string; readonly ok: true; readonly result: unknown }
  | { readonly id: string; readonly ok: false; readonly error: string };

const config = workerData as { readonly dbPath: string };
const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
applyMigrations(db, config.dbPath);

function mapProject(row: Record<string, unknown>): Project {
  return {
    id: String(row.id),
    name: String(row.name),
    rootPath: String(row.root_path),
    createdAt: String(row.created_at),
  };
}

function mapSession(row: Record<string, unknown>): Session {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    title: String(row.title),
    runtimeId: String(row.runtime_id),
    policyProfile: row.policy_profile as Session['policyProfile'],
    isolationTier: row.isolation_tier as Session['isolationTier'],
    status: row.status as Session['status'],
    lastSeq: Number(row.last_seq),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapEvent(row: Record<string, unknown>): EventEnvelopeV1 {
  return {
    schemaVersion: SCHEMA_VERSION_V1,
    eventId: String(row.event_id),
    seq: Number(row.seq),
    correlationId: String(row.correlation_id),
    sessionId: String(row.session_id),
    runId: String(row.run_id),
    timestamp: String(row.timestamp),
    type: row.type as EventEnvelopeV1['type'],
    payload: JSON.parse(String(row.payload_json)) as Record<string, unknown>,
  };
}

function mapContextEntry(row: Record<string, unknown>): ContextEntry {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    sessionId: row.session_id === null || row.session_id === undefined ? null : String(row.session_id),
    kind: row.kind as ContextEntryKind,
    title: String(row.title),
    content: String(row.content),
    pinned: Number(row.pinned) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapMemoryEntry(row: Record<string, unknown>): MemoryEntry {
  return {
    id: String(row.id),
    scope: row.scope as MemoryScope,
    scopeId: String(row.scope_id),
    projectId: row.project_id === null || row.project_id === undefined ? null : String(row.project_id),
    kind: row.kind as ContextEntryKind,
    title: String(row.title),
    content: String(row.content),
    sourcePath: row.source_path === null || row.source_path === undefined ? null : String(row.source_path),
    sourceSha256: row.source_sha256 === null || row.source_sha256 === undefined ? null : String(row.source_sha256),
    pinned: Number(row.pinned) === 1,
    locked: Number(row.locked) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapCustomAgent(row: Record<string, unknown>): CustomAgent {
  return {
    id: String(row.id),
    version: Number(row.version),
    name: String(row.name),
    role: String(row.role),
    instructions: String(row.instructions),
    runtimeId: String(row.runtime_id),
    model: row.model === null || row.model === undefined ? null : String(row.model),
    policyProfile: row.policy_profile as PermissionProfile,
    isolationTier: row.isolation_tier as CustomAgent['isolationTier'],
    toolAllowlist: JSON.parse(String(row.tool_allowlist_json)) as string[],
    maxTurns: Number(row.max_turns),
    maxBudgetUsd: row.max_budget_usd === null || row.max_budget_usd === undefined ? null : Number(row.max_budget_usd),
    archived: Number(row.archived) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapMcpServer(row: Record<string, unknown>): McpServer {
  return {
    id: String(row.id),
    name: String(row.name),
    scope: row.scope as McpScope,
    projectId: row.project_id === null || row.project_id === undefined ? null : String(row.project_id),
    transport: row.transport as McpTransport,
    command: row.command === null || row.command === undefined ? null : String(row.command),
    args: JSON.parse(String(row.args_json)) as string[],
    url: row.url === null || row.url === undefined ? null : String(row.url),
    envRefs: JSON.parse(String(row.env_refs_json)) as Record<string, string>,
    allowedTools: JSON.parse(String(row.allowed_tools_json)) as string[],
    enabled: Number(row.enabled) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapPairedNode(row: Record<string, unknown>): PairedNode {
  const revokedAt =
    row.revoked_at === null || row.revoked_at === undefined ? null : String(row.revoked_at);
  return {
    id: String(row.id),
    name: String(row.name),
    platform: String(row.platform),
    role: row.role as NodeRole,
    capabilities: JSON.parse(String(row.capabilities_json)) as string[],
    status: revokedAt === null ? 'active' : 'revoked',
    pairedAt: String(row.paired_at),
    lastSeenAt: String(row.last_seen_at),
    revokedAt,
  };
}

function mapSkillEntry(row: Record<string, unknown>): SkillEntry {
  return {
    id: String(row.id),
    projectId: row.project_id === null || row.project_id === undefined ? null : String(row.project_id),
    name: String(row.name),
    description: String(row.description),
    sourcePath: String(row.source_path),
    contentSha256: String(row.content_sha256),
    version: row.version === null || row.version === undefined ? null : String(row.version),
    compatibleRuntimes: JSON.parse(String(row.compatible_runtimes_json)) as string[],
    selectionMode: row.selection_mode as SkillSelectionMode,
    enabled: Number(row.enabled) === 1,
    updatedAt: String(row.updated_at),
  };
}

function mapOrchestrationTask(row: Record<string, unknown>): OrchestrationTask {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    taskKey: String(row.task_key),
    title: String(row.title),
    prompt: String(row.prompt),
    runtimeId: String(row.runtime_id),
    customAgentId:
      row.custom_agent_id === null || row.custom_agent_id === undefined ? null : String(row.custom_agent_id),
    policyProfile: row.policy_profile as PermissionProfile,
    dependsOn: JSON.parse(String(row.depends_on_json)) as string[],
    ownedPaths: JSON.parse(String(row.owned_paths_json)) as string[],
    useIsolatedWorktree: Number(row.use_isolated_worktree) === 1,
    worktreePath:
      row.worktree_path === null || row.worktree_path === undefined ? null : String(row.worktree_path),
    sessionId: row.session_id === null || row.session_id === undefined ? null : String(row.session_id),
    status: row.status as OrchestrationTaskStatus,
    outputSummary:
      row.output_summary === null || row.output_summary === undefined ? null : String(row.output_summary),
    error: row.error === null || row.error === undefined ? null : String(row.error),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function loadOrchestrationRun(runId: string): OrchestrationRun | null {
  const runRow = db
    .prepare('SELECT * FROM orchestration_runs WHERE id = ?')
    .get(runId) as Record<string, unknown> | undefined;
  if (!runRow) return null;

  const taskRows = db
    .prepare('SELECT * FROM orchestration_tasks WHERE run_id = ? ORDER BY rowid ASC')
    .all(runId) as Record<string, unknown>[];

  return {
    id: String(runRow.id),
    projectId: String(runRow.project_id),
    title: String(runRow.title),
    parentPolicyProfile: runRow.parent_policy_profile as PermissionProfile,
    maxConcurrency: Number(runRow.max_concurrency),
    status: runRow.status as OrchestrationStatus,
    tasks: taskRows.map(mapOrchestrationTask),
    createdAt: String(runRow.created_at),
    updatedAt: String(runRow.updated_at),
  };
}

function mapWorkflowDefinition(row: Record<string, unknown>): WorkflowDefinition {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    description: String(row.description ?? ''),
    schemaVersion: '1.0',
    version: Number(row.version),
    enabled: Number(row.enabled) === 1,
    triggers: JSON.parse(String(row.triggers_json)) as WorkflowTrigger[],
    steps: JSON.parse(String(row.steps_json)) as WorkflowStepSpec[],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapWorkflowStepRun(row: Record<string, unknown>): WorkflowStepRun {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    stepKey: String(row.step_key),
    name: String(row.name),
    kind: row.kind as WorkflowStepKind,
    status: row.status as WorkflowStepRunStatus,
    attempt: Number(row.attempt),
    maxRetries: Number(row.max_retries),
    exitCode: row.exit_code === null || row.exit_code === undefined ? null : Number(row.exit_code),
    output: String(row.output ?? ''),
    artifacts: JSON.parse(String(row.artifacts_json ?? '[]')) as WorkflowArtifact[],
    error: row.error === null || row.error === undefined ? null : String(row.error),
    startedAt: row.started_at === null || row.started_at === undefined ? null : String(row.started_at),
    finishedAt:
      row.finished_at === null || row.finished_at === undefined ? null : String(row.finished_at),
  };
}

function loadWorkflowRun(runId: string): WorkflowRun | null {
  const runRow = db
    .prepare('SELECT * FROM workflow_runs WHERE id = ?')
    .get(runId) as Record<string, unknown> | undefined;
  if (!runRow) return null;

  const stepRows = db
    .prepare('SELECT * FROM workflow_step_runs WHERE run_id = ? ORDER BY rowid ASC')
    .all(runId) as Record<string, unknown>[];

  return {
    id: String(runRow.id),
    workflowId: String(runRow.workflow_id),
    projectId: String(runRow.project_id),
    triggerKind: runRow.trigger_kind as WorkflowTriggerKind,
    triggerKey:
      runRow.trigger_key === null || runRow.trigger_key === undefined ? null : String(runRow.trigger_key),
    deduplicationKey:
      runRow.deduplication_key === null || runRow.deduplication_key === undefined
        ? null
        : String(runRow.deduplication_key),
    status: runRow.status as WorkflowRunStatus,
    workflowVersion: Number(runRow.workflow_version),
    steps: stepRows.map(mapWorkflowStepRun),
    createdAt: String(runRow.created_at),
    updatedAt: String(runRow.updated_at),
    finishedAt:
      runRow.finished_at === null || runRow.finished_at === undefined ? null : String(runRow.finished_at),
  };
}

function sanitizeFtsQuery(raw: string): string {
  const matches = raw.match(/[A-Za-z0-9_]+/gu) ?? [];
  const seen = new Set<string>();
  const quoted: string[] = [];
  for (const tok of matches) {
    const lower = tok.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      quoted.push(`"${tok}"`);
    }
  }
  return quoted.join(' OR ');
}

function handleRequest(req: StorageRpcRequest): unknown {
  switch (req.op) {
    case 'createProject': {
      const now = new Date().toISOString();
      const id = `prj_${crypto.randomUUID()}`;
      db.prepare('INSERT INTO projects (id, name, root_path, created_at) VALUES (?, ?, ?, ?)').run(
        id,
        req.input.name,
        req.input.rootPath,
        now,
      );
      return { id, name: req.input.name, rootPath: req.input.rootPath, createdAt: now } satisfies Project;
    }
    case 'listProjects': {
      const rows = db.prepare('SELECT id, name, root_path, created_at FROM projects ORDER BY created_at DESC').all() as Record<string, unknown>[];
      return rows.map(mapProject);
    }
    case 'getProject': {
      const row = db.prepare('SELECT id, name, root_path, created_at FROM projects WHERE id = ?').get(req.projectId) as
        | Record<string, unknown>
        | undefined;
      return row ? mapProject(row) : null;
    }
    case 'deleteProject': {
      const info = db.prepare('DELETE FROM projects WHERE id = ?').run(req.projectId);
      return Number(info.changes) > 0;
    }
    case 'createSession': {
      const now = new Date().toISOString();
      const id = `ses_${crypto.randomUUID()}`;
      db.prepare(
        `INSERT INTO sessions (id, project_id, title, runtime_id, policy_profile, isolation_tier, status, last_seq, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      ).run(
        id,
        req.projectId,
        req.input.title,
        req.input.runtimeId,
        req.input.policyProfile,
        req.input.isolationTier,
        'queued',
        now,
        now,
      );
      return {
        id,
        projectId: req.projectId,
        title: req.input.title,
        runtimeId: req.input.runtimeId,
        policyProfile: req.input.policyProfile,
        isolationTier: req.input.isolationTier,
        status: 'queued',
        lastSeq: 0,
        createdAt: now,
        updatedAt: now,
      } satisfies Session;
    }
    case 'listSessions': {
      const rows = db
        .prepare('SELECT * FROM sessions WHERE project_id = ? ORDER BY updated_at DESC')
        .all(req.projectId) as Record<string, unknown>[];
      return rows.map(mapSession);
    }
    case 'getSession': {
      const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(req.sessionId) as
        | Record<string, unknown>
        | undefined;
      return row ? mapSession(row) : null;
    }
    case 'updateSession': {
      const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(req.sessionId) as
        | Record<string, unknown>
        | undefined;
      if (!row) return null;
      const cur = mapSession(row);
      const nextTitle = req.patch.title !== undefined ? redactSecrets(req.patch.title) : cur.title;
      const nextPolicy = req.patch.policyProfile ?? cur.policyProfile;
      const nextRuntimeId = req.patch.runtimeId ?? cur.runtimeId;
      const now = new Date().toISOString();
      db.prepare(
        'UPDATE sessions SET title = ?, policy_profile = ?, runtime_id = ?, updated_at = ? WHERE id = ?',
      ).run(nextTitle, nextPolicy, nextRuntimeId, now, cur.id);
      return {
        ...cur,
        title: nextTitle,
        policyProfile: nextPolicy,
        runtimeId: nextRuntimeId,
        updatedAt: now,
      } satisfies Session;
    }
    case 'deleteSession': {
      const info = db.prepare('DELETE FROM sessions WHERE id = ?').run(req.sessionId);
      return Number(info.changes) > 0;
    }
    case 'appendEventWithOutbox': {
      db.exec('BEGIN IMMEDIATE');
      try {
        const sessRow = db.prepare('SELECT last_seq, status FROM sessions WHERE id = ?').get(req.sessionId) as
          | { last_seq: number; status: SessionStatus }
          | undefined;
        if (!sessRow) {
          throw new Error(`Session not found: ${req.sessionId}`);
        }
        const nextSeq = Number(sessRow.last_seq) + 1;
        const now = new Date().toISOString();
        const eventId = `evt_${crypto.randomUUID()}`;
        const sanitizedPayload = redactUnknown(req.input.payload) as Record<string, unknown>;
        const payloadJson = JSON.stringify(sanitizedPayload);

        db.prepare(
          `INSERT INTO events (event_id, session_id, seq, schema_version, correlation_id, run_id, timestamp, type, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          eventId,
          req.sessionId,
          nextSeq,
          SCHEMA_VERSION_V1,
          req.input.correlationId,
          req.input.runId,
          now,
          req.input.type,
          payloadJson,
        );

        const nextStatus = req.nextStatus ?? sessRow.status;
        db.prepare('UPDATE sessions SET last_seq = ?, status = ?, updated_at = ? WHERE id = ?').run(
          nextSeq,
          nextStatus,
          now,
          req.sessionId,
        );

        if (req.outboxKind) {
          const jobId = `job_${crypto.randomUUID()}`;
          db.prepare(
            `INSERT INTO outbox_jobs (job_id, session_id, event_id, kind, status, payload_json, created_at)
             VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
          ).run(jobId, req.sessionId, eventId, req.outboxKind, payloadJson, now);
        }

        db.exec('COMMIT');
        return {
          schemaVersion: SCHEMA_VERSION_V1,
          eventId,
          seq: nextSeq,
          correlationId: req.input.correlationId,
          sessionId: req.sessionId,
          runId: req.input.runId,
          timestamp: now,
          type: req.input.type,
          payload: sanitizedPayload,
        } satisfies EventEnvelopeV1;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    case 'listEventsAfter': {
      const limit = req.limit ?? 200;
      const rows = db
        .prepare('SELECT * FROM events WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
        .all(req.sessionId, req.afterSeq, limit) as Record<string, unknown>[];
      return rows.map(mapEvent);
    }
    case 'recordAudit': {
      const auditId = `aud_${crypto.randomUUID()}`;
      const ts = new Date().toISOString();
      db.prepare(
        `INSERT INTO audit_events (audit_id, actor, action, target, decision, correlation_id, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(auditId, req.actor, req.action, req.target, req.decision, req.correlationId, ts);
      return { auditId, timestamp: ts };
    }
    case 'createContextEntry': {
      const now = new Date().toISOString();
      const id = `ctx_${crypto.randomUUID()}`;
      const sessionId = req.input.sessionId ?? null;
      const safeTitle = redactSecrets(req.input.title);
      const safeContent = redactSecrets(req.input.content);
      const pinnedInt = req.input.pinned ? 1 : 0;

      db.prepare(
        `INSERT INTO project_context_entries (id, project_id, session_id, kind, title, content, pinned, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        req.projectId,
        sessionId,
        req.input.kind,
        safeTitle,
        safeContent,
        pinnedInt,
        now,
        now,
      );

      return {
        id,
        projectId: req.projectId,
        sessionId,
        kind: req.input.kind,
        title: safeTitle,
        content: safeContent,
        pinned: req.input.pinned,
        createdAt: now,
        updatedAt: now,
      } satisfies ContextEntry;
    }
    case 'listContextEntries': {
      const clauses = ['project_id = ?'];
      const params: (string | number)[] = [req.projectId];
      if (req.kind !== undefined) {
        clauses.push('kind = ?');
        params.push(req.kind);
      }
      if (req.pinnedOnly) {
        clauses.push('pinned = 1');
      }
      const limit = req.limit ?? 100;
      params.push(limit);

      const sql = `SELECT * FROM project_context_entries WHERE ${clauses.join(' AND ')} ORDER BY pinned DESC, updated_at DESC LIMIT ?`;
      const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
      return rows.map(mapContextEntry);
    }
    case 'updateContextEntry': {
      const existingRow = db
        .prepare('SELECT * FROM project_context_entries WHERE id = ?')
        .get(req.entryId) as Record<string, unknown> | undefined;
      if (!existingRow) {
        return null;
      }
      const existing = mapContextEntry(existingRow);
      const nextKind = req.patch.kind ?? existing.kind;
      const nextTitle = req.patch.title !== undefined ? redactSecrets(req.patch.title) : existing.title;
      const nextContent =
        req.patch.content !== undefined ? redactSecrets(req.patch.content) : existing.content;
      const nextPinned = req.patch.pinned ?? existing.pinned;
      const now = new Date().toISOString();

      db.prepare(
        `UPDATE project_context_entries
         SET kind = ?, title = ?, content = ?, pinned = ?, updated_at = ?
         WHERE id = ?`,
      ).run(nextKind, nextTitle, nextContent, nextPinned ? 1 : 0, now, req.entryId);

      return {
        ...existing,
        kind: nextKind,
        title: nextTitle,
        content: nextContent,
        pinned: nextPinned,
        updatedAt: now,
      } satisfies ContextEntry;
    }
    case 'deleteContextEntry': {
      const info = db.prepare('DELETE FROM project_context_entries WHERE id = ?').run(req.entryId);
      return Number(info.changes) > 0;
    }
    case 'recoverInterruptedSessions': {
      db.exec('BEGIN IMMEDIATE');
      try {
        const rows = db
          .prepare(
            `SELECT id, status, last_seq FROM sessions WHERE status IN ('running', 'awaiting_approval')`,
          )
          .all() as Array<{ id: string; status: SessionStatus; last_seq: number }>;

        const recovered: RecoveredSession[] = [];
        const now = new Date().toISOString();

        for (const row of rows) {
          const nextSeq = Number(row.last_seq) + 1;
          const eventId = `evt_${crypto.randomUUID()}`;
          const correlationId = `cor_recovery_${crypto.randomUUID()}`;
          const runId = `run_recovery_${crypto.randomUUID()}`;
          const payloadJson = JSON.stringify({
            status: 'interrupted_unknown',
            previousStatus: row.status,
            reason: 'daemon_restarted',
          });

          db.prepare(
            `INSERT INTO events (event_id, session_id, seq, schema_version, correlation_id, run_id, timestamp, type, payload_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'session.status', ?)`,
          ).run(eventId, row.id, nextSeq, SCHEMA_VERSION_V1, correlationId, runId, now, payloadJson);

          db.prepare('UPDATE sessions SET last_seq = ?, status = ?, updated_at = ? WHERE id = ?').run(
            nextSeq,
            'interrupted_unknown',
            now,
            row.id,
          );

          db.prepare(
            `INSERT INTO audit_events (audit_id, actor, action, target, decision, correlation_id, timestamp)
             VALUES (?, 'system', 'session.recover_interrupted', ?, 'allow', ?, ?)`,
          ).run(`aud_${crypto.randomUUID()}`, row.id, correlationId, now);

          recovered.push({
            sessionId: row.id,
            previousStatus: row.status,
            newStatus: 'interrupted_unknown',
            seq: nextSeq,
          });
        }

        db.exec('COMMIT');
        return recovered;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    case 'createMemoryEntry': {
      const now = new Date().toISOString();
      const id = `mem_${crypto.randomUUID()}`;
      const safeTitle = redactSecrets(req.input.title);
      const safeContent = redactSecrets(req.input.content);

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          `INSERT INTO memory_entries (
             id, scope, scope_id, project_id, kind, title, content, source_path, source_sha256, pinned, locked, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          req.input.scope,
          req.input.scopeId,
          req.input.projectId,
          req.input.kind,
          safeTitle,
          safeContent,
          req.input.sourcePath,
          req.input.sourceSha256,
          req.input.pinned ? 1 : 0,
          req.input.locked ? 1 : 0,
          now,
          now,
        );

        db.prepare('INSERT INTO memory_entries_fts (entry_id, title, content) VALUES (?, ?, ?)').run(
          id,
          safeTitle,
          safeContent,
        );

        db.exec('COMMIT');
        return {
          id,
          scope: req.input.scope,
          scopeId: req.input.scopeId,
          projectId: req.input.projectId,
          kind: req.input.kind,
          title: safeTitle,
          content: safeContent,
          sourcePath: req.input.sourcePath,
          sourceSha256: req.input.sourceSha256,
          pinned: req.input.pinned,
          locked: req.input.locked,
          createdAt: now,
          updatedAt: now,
        } satisfies MemoryEntry;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    case 'listMemoryEntries': {
      const clauses = ['(project_id = ? OR (project_id IS NULL AND scope = \'user\'))'];
      const params: (string | number)[] = [req.projectId];
      if (req.scope !== undefined) {
        clauses.push('scope = ?');
        params.push(req.scope);
      }
      params.push(req.limit ?? 100);
      const sql = `SELECT * FROM memory_entries WHERE ${clauses.join(' AND ')} ORDER BY pinned DESC, updated_at DESC LIMIT ?`;
      const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
      return rows.map(mapMemoryEntry);
    }
    case 'searchMemoryEntries': {
      const ftsQuery = sanitizeFtsQuery(req.query);
      if (!ftsQuery) {
        return [];
      }
      const clauses = [
        'memory_entries_fts MATCH ?',
        '(m.project_id = ? OR (m.project_id IS NULL AND m.scope = \'user\'))',
      ];
      const params: (string | number)[] = [ftsQuery, req.projectId];
      if (req.scopes && req.scopes.length > 0) {
        const placeholders = req.scopes.map(() => '?').join(', ');
        clauses.push(`m.scope IN (${placeholders})`);
        for (const s of req.scopes) {
          params.push(s);
        }
      }
      params.push(req.limit ?? 10);

      const sql = `
        SELECT m.*, bm25(memory_entries_fts) AS rank_score, snippet(memory_entries_fts, 2, '[', ']', '...', 14) AS match_snippet
        FROM memory_entries_fts
        JOIN memory_entries m ON m.id = memory_entries_fts.entry_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY m.pinned DESC, rank_score ASC
        LIMIT ?
      `;
      const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
      return rows.map((row) => ({
        entry: mapMemoryEntry(row),
        score: Number(row.rank_score),
        snippet: String(row.match_snippet ?? ''),
      }));
    }
    case 'updateMemoryEntry': {
      db.exec('BEGIN IMMEDIATE');
      try {
        const existingRow = db
          .prepare('SELECT * FROM memory_entries WHERE id = ?')
          .get(req.entryId) as Record<string, unknown> | undefined;
        if (!existingRow) {
          db.exec('COMMIT');
          return null;
        }
        const existing = mapMemoryEntry(existingRow);
        if (existing.locked && req.patch.locked !== false) {
          throw new Error('MEMORY_LOCKED: Unlock memory entry before editing');
        }

        const nextKind = req.patch.kind ?? existing.kind;
        const nextTitle = req.patch.title !== undefined ? redactSecrets(req.patch.title) : existing.title;
        const nextContent =
          req.patch.content !== undefined ? redactSecrets(req.patch.content) : existing.content;
        const nextPinned = req.patch.pinned ?? existing.pinned;
        const nextLocked = req.patch.locked ?? existing.locked;
        const now = new Date().toISOString();

        db.prepare(
          `UPDATE memory_entries
           SET kind = ?, title = ?, content = ?, pinned = ?, locked = ?, updated_at = ?
           WHERE id = ?`,
        ).run(nextKind, nextTitle, nextContent, nextPinned ? 1 : 0, nextLocked ? 1 : 0, now, req.entryId);

        db.prepare('DELETE FROM memory_entries_fts WHERE entry_id = ?').run(req.entryId);
        db.prepare('INSERT INTO memory_entries_fts (entry_id, title, content) VALUES (?, ?, ?)').run(
          req.entryId,
          nextTitle,
          nextContent,
        );

        db.exec('COMMIT');
        return {
          ...existing,
          kind: nextKind,
          title: nextTitle,
          content: nextContent,
          pinned: nextPinned,
          locked: nextLocked,
          updatedAt: now,
        } satisfies MemoryEntry;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    case 'deleteMemoryEntry': {
      db.exec('BEGIN IMMEDIATE');
      try {
        const existingRow = db
          .prepare('SELECT locked FROM memory_entries WHERE id = ?')
          .get(req.entryId) as { locked: number } | undefined;
        if (!existingRow) {
          db.exec('COMMIT');
          return false;
        }
        if (Number(existingRow.locked) === 1) {
          throw new Error('MEMORY_LOCKED: Unlock memory entry before deleting');
        }
        db.prepare('DELETE FROM memory_entries_fts WHERE entry_id = ?').run(req.entryId);
        const info = db.prepare('DELETE FROM memory_entries WHERE id = ?').run(req.entryId);
        db.exec('COMMIT');
        return Number(info.changes) > 0;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    case 'recordHandoff': {
      db.prepare(
        `INSERT INTO session_handoffs (handoff_id, project_id, from_session_id, from_runtime_id, to_session_id, to_runtime_id, bundle_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        req.bundle.handoffId,
        req.bundle.projectId,
        req.bundle.fromSessionId,
        req.bundle.fromRuntimeId,
        req.bundle.toSessionId,
        req.bundle.toRuntimeId,
        JSON.stringify(req.bundle),
        req.bundle.createdAt,
      );
      return req.bundle;
    }
    case 'listHandoffs': {
      const rows = db
        .prepare('SELECT bundle_json FROM session_handoffs WHERE project_id = ? ORDER BY created_at DESC LIMIT 50')
        .all(req.projectId) as Array<{ bundle_json: string }>;
      return rows.map((r) => JSON.parse(r.bundle_json) as HandoffBundle);
    }
    case 'createCustomAgent': {
      const id = `agt_${crypto.randomUUID()}`;
      const now = new Date().toISOString();
      const safeName = redactSecrets(req.input.name);
      const safeRole = redactSecrets(req.input.role);
      const safeInstructions = redactSecrets(req.input.instructions);
      const model = req.input.model ?? null;
      const maxBudgetUsd = req.input.maxBudgetUsd ?? null;

      db.prepare(
        `INSERT INTO custom_agents (
           id, version, name, role, instructions, runtime_id, model, policy_profile, isolation_tier,
           tool_allowlist_json, max_turns, max_budget_usd, archived, created_at, updated_at
         ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      ).run(
        id,
        safeName,
        safeRole,
        safeInstructions,
        req.input.runtimeId,
        model,
        req.input.policyProfile,
        req.input.isolationTier,
        JSON.stringify(req.input.toolAllowlist),
        req.input.maxTurns,
        maxBudgetUsd,
        now,
        now,
      );

      return {
        id,
        version: 1,
        name: safeName,
        role: safeRole,
        instructions: safeInstructions,
        runtimeId: req.input.runtimeId,
        model,
        policyProfile: req.input.policyProfile,
        isolationTier: req.input.isolationTier,
        toolAllowlist: [...req.input.toolAllowlist],
        maxTurns: req.input.maxTurns,
        maxBudgetUsd,
        archived: false,
        createdAt: now,
        updatedAt: now,
      } satisfies CustomAgent;
    }
    case 'listCustomAgents': {
      const sql = req.includeArchived
        ? 'SELECT * FROM custom_agents ORDER BY updated_at DESC'
        : 'SELECT * FROM custom_agents WHERE archived = 0 ORDER BY updated_at DESC';
      const rows = db.prepare(sql).all() as Record<string, unknown>[];
      return rows.map(mapCustomAgent);
    }
    case 'getCustomAgent': {
      const row = db
        .prepare('SELECT * FROM custom_agents WHERE id = ?')
        .get(req.agentId) as Record<string, unknown> | undefined;
      return row ? mapCustomAgent(row) : null;
    }
    case 'updateCustomAgent': {
      const row = db
        .prepare('SELECT * FROM custom_agents WHERE id = ?')
        .get(req.agentId) as Record<string, unknown> | undefined;
      if (!row) return null;
      const cur = mapCustomAgent(row);
      const shouldBump =
        req.patch.instructions !== undefined ||
        req.patch.policyProfile !== undefined ||
        req.patch.isolationTier !== undefined ||
        req.patch.toolAllowlist !== undefined ||
        req.patch.maxTurns !== undefined ||
        req.patch.runtimeId !== undefined;

      const next: CustomAgent = {
        id: cur.id,
        version: shouldBump ? cur.version + 1 : cur.version,
        name: req.patch.name !== undefined ? redactSecrets(req.patch.name) : cur.name,
        role: req.patch.role !== undefined ? redactSecrets(req.patch.role) : cur.role,
        instructions:
          req.patch.instructions !== undefined ? redactSecrets(req.patch.instructions) : cur.instructions,
        runtimeId: req.patch.runtimeId ?? cur.runtimeId,
        model: req.patch.model !== undefined ? req.patch.model : cur.model,
        policyProfile: req.patch.policyProfile ?? cur.policyProfile,
        isolationTier: req.patch.isolationTier ?? cur.isolationTier,
        toolAllowlist: req.patch.toolAllowlist ?? cur.toolAllowlist,
        maxTurns: req.patch.maxTurns ?? cur.maxTurns,
        maxBudgetUsd: req.patch.maxBudgetUsd !== undefined ? req.patch.maxBudgetUsd : cur.maxBudgetUsd,
        archived: req.patch.archived ?? cur.archived,
        createdAt: cur.createdAt,
        updatedAt: new Date().toISOString(),
      };

      db.prepare(
        `UPDATE custom_agents
         SET version = ?, name = ?, role = ?, instructions = ?, runtime_id = ?, model = ?,
             policy_profile = ?, isolation_tier = ?, tool_allowlist_json = ?, max_turns = ?,
             max_budget_usd = ?, archived = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        next.version,
        next.name,
        next.role,
        next.instructions,
        next.runtimeId,
        next.model,
        next.policyProfile,
        next.isolationTier,
        JSON.stringify(next.toolAllowlist),
        next.maxTurns,
        next.maxBudgetUsd,
        next.archived ? 1 : 0,
        next.updatedAt,
        next.id,
      );
      return next;
    }
    case 'cloneCustomAgent': {
      const row = db
        .prepare('SELECT * FROM custom_agents WHERE id = ?')
        .get(req.agentId) as Record<string, unknown> | undefined;
      if (!row) return null;
      const cur = mapCustomAgent(row);
      const id = `agt_${crypto.randomUUID()}`;
      const now = new Date().toISOString();
      const cloneName = redactSecrets(req.newName ?? `${cur.name} (Copy)`);

      db.prepare(
        `INSERT INTO custom_agents (
           id, version, name, role, instructions, runtime_id, model, policy_profile, isolation_tier,
           tool_allowlist_json, max_turns, max_budget_usd, archived, created_at, updated_at
         ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      ).run(
        id,
        cloneName,
        cur.role,
        cur.instructions,
        cur.runtimeId,
        cur.model,
        cur.policyProfile,
        cur.isolationTier,
        JSON.stringify(cur.toolAllowlist),
        cur.maxTurns,
        cur.maxBudgetUsd,
        now,
        now,
      );
      return {
        ...cur,
        id,
        version: 1,
        name: cloneName,
        archived: false,
        createdAt: now,
        updatedAt: now,
      } satisfies CustomAgent;
    }
    case 'deleteCustomAgent': {
      const info = db.prepare('DELETE FROM custom_agents WHERE id = ?').run(req.agentId);
      return Number(info.changes) > 0;
    }
    case 'createOrchestrationRun': {
      const runId = `orc_${crypto.randomUUID()}`;
      const now = new Date().toISOString();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          `INSERT INTO orchestration_runs (id, project_id, title, parent_policy_profile, max_concurrency, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'running', ?, ?)`,
        ).run(runId, req.projectId, req.title, req.parentPolicyProfile, req.maxConcurrency, now, now);

        const insertTask = db.prepare(
          `INSERT INTO orchestration_tasks (
             id, run_id, task_key, title, prompt, runtime_id, custom_agent_id, policy_profile,
             depends_on_json, owned_paths_json, use_isolated_worktree, worktree_path, session_id,
             status, output_summary, error, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'pending', NULL, NULL, ?, ?)`,
        );

        for (const t of req.resolvedTasks) {
          insertTask.run(
            `tsk_${crypto.randomUUID()}`,
            runId,
            t.taskKey,
            t.title,
            t.prompt,
            t.runtimeId,
            t.customAgentId,
            t.policyProfile,
            JSON.stringify(t.dependsOn),
            JSON.stringify(t.ownedPaths),
            t.useIsolatedWorktree ? 1 : 0,
            now,
            now,
          );
        }
        db.exec('COMMIT');
        return loadOrchestrationRun(runId);
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    case 'listOrchestrationRuns': {
      const runRows = db
        .prepare('SELECT id FROM orchestration_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 50')
        .all(req.projectId) as Array<{ id: string }>;
      const runs: OrchestrationRun[] = [];
      for (const r of runRows) {
        const loaded = loadOrchestrationRun(r.id);
        if (loaded) runs.push(loaded);
      }
      return runs;
    }
    case 'getOrchestrationRun': {
      return loadOrchestrationRun(req.runId);
    }
    case 'updateOrchestrationRunStatus': {
      const now = new Date().toISOString();
      db.prepare('UPDATE orchestration_runs SET status = ?, updated_at = ? WHERE id = ?').run(
        req.status,
        now,
        req.runId,
      );
      return loadOrchestrationRun(req.runId);
    }
    case 'updateOrchestrationTask': {
      const row = db
        .prepare('SELECT * FROM orchestration_tasks WHERE id = ?')
        .get(req.taskId) as Record<string, unknown> | undefined;
      if (!row) return null;
      const cur = mapOrchestrationTask(row);
      const nextStatus = req.patch.status ?? cur.status;
      const nextSessionId = req.patch.sessionId !== undefined ? req.patch.sessionId : cur.sessionId;
      const nextWorktreePath =
        req.patch.worktreePath !== undefined ? req.patch.worktreePath : cur.worktreePath;
      const nextSummary =
        req.patch.outputSummary !== undefined
          ? req.patch.outputSummary !== null
            ? redactSecrets(req.patch.outputSummary)
            : null
          : cur.outputSummary;
      const nextError = req.patch.error !== undefined ? req.patch.error : cur.error;
      const now = new Date().toISOString();

      db.prepare(
        `UPDATE orchestration_tasks
         SET status = ?, session_id = ?, worktree_path = ?, output_summary = ?, error = ?, updated_at = ?
         WHERE id = ?`,
      ).run(nextStatus, nextSessionId, nextWorktreePath, nextSummary, nextError, now, req.taskId);

      return {
        ...cur,
        status: nextStatus,
        sessionId: nextSessionId,
        worktreePath: nextWorktreePath,
        outputSummary: nextSummary,
        error: nextError,
        updatedAt: now,
      } satisfies OrchestrationTask;
    }
    case 'createMcpServer': {
      const id = `mcp_${crypto.randomUUID()}`;
      const now = new Date().toISOString();
      const scope = req.input.scope;
      const projectId = scope === 'global' ? null : (req.input.projectId ?? null);
      const command = req.input.command ?? null;
      const url = req.input.url ?? null;

      db.prepare(
        `INSERT INTO mcp_servers (
           id, name, scope, project_id, transport, command, args_json, url, env_refs_json, allowed_tools_json, enabled, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        redactSecrets(req.input.name),
        scope,
        projectId,
        req.input.transport,
        command,
        JSON.stringify(req.input.args),
        url,
        JSON.stringify(req.input.envRefs),
        JSON.stringify(req.input.allowedTools),
        req.input.enabled ? 1 : 0,
        now,
        now,
      );

      return {
        id,
        name: redactSecrets(req.input.name),
        scope,
        projectId,
        transport: req.input.transport,
        command,
        args: [...req.input.args],
        url,
        envRefs: { ...req.input.envRefs },
        allowedTools: [...req.input.allowedTools],
        enabled: req.input.enabled,
        createdAt: now,
        updatedAt: now,
      } satisfies McpServer;
    }
    case 'listMcpServers': {
      if (req.projectId) {
        const rows = db
          .prepare(
            `SELECT * FROM mcp_servers
             WHERE scope = 'global' OR project_id = ?
             ORDER BY updated_at DESC`,
          )
          .all(req.projectId) as Record<string, unknown>[];
        return rows.map(mapMcpServer);
      }
      const rows = db
        .prepare(`SELECT * FROM mcp_servers WHERE scope = 'global' ORDER BY updated_at DESC`)
        .all() as Record<string, unknown>[];
      return rows.map(mapMcpServer);
    }
    case 'getMcpServer': {
      const row = db
        .prepare('SELECT * FROM mcp_servers WHERE id = ?')
        .get(req.serverId) as Record<string, unknown> | undefined;
      return row ? mapMcpServer(row) : null;
    }
    case 'updateMcpServer': {
      const row = db
        .prepare('SELECT * FROM mcp_servers WHERE id = ?')
        .get(req.serverId) as Record<string, unknown> | undefined;
      if (!row) return null;
      const cur = mapMcpServer(row);
      const next: McpServer = {
        ...cur,
        name: req.patch.name !== undefined ? redactSecrets(req.patch.name) : cur.name,
        command: req.patch.command !== undefined ? req.patch.command : cur.command,
        args: req.patch.args ?? cur.args,
        url: req.patch.url !== undefined ? req.patch.url : cur.url,
        envRefs: req.patch.envRefs ?? cur.envRefs,
        allowedTools: req.patch.allowedTools ?? cur.allowedTools,
        enabled: req.patch.enabled ?? cur.enabled,
        updatedAt: new Date().toISOString(),
      };

      db.prepare(
        `UPDATE mcp_servers
         SET name = ?, command = ?, args_json = ?, url = ?, env_refs_json = ?, allowed_tools_json = ?, enabled = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        next.name,
        next.command,
        JSON.stringify(next.args),
        next.url,
        JSON.stringify(next.envRefs),
        JSON.stringify(next.allowedTools),
        next.enabled ? 1 : 0,
        next.updatedAt,
        next.id,
      );
      return next;
    }
    case 'deleteMcpServer': {
      const info = db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(req.serverId);
      return Number(info.changes) > 0;
    }
    case 'upsertSkillEntry': {
      const now = new Date().toISOString();
      const safeName = redactSecrets(req.input.name);
      const safeDesc = redactSecrets(req.input.description);
      db.exec('BEGIN IMMEDIATE');
      try {
        const existing = db
          .prepare('SELECT * FROM skills_registry WHERE project_id IS ? AND source_path = ?')
          .get(req.input.projectId, req.input.sourcePath) as Record<string, unknown> | undefined;

        if (existing) {
          const cur = mapSkillEntry(existing);
          db.prepare(
            `UPDATE skills_registry
             SET name = ?, description = ?, content_sha256 = ?, version = ?, compatible_runtimes_json = ?, updated_at = ?
             WHERE id = ?`,
          ).run(
            safeName,
            safeDesc,
            req.input.contentSha256,
            req.input.version,
            JSON.stringify(req.input.compatibleRuntimes),
            now,
            cur.id,
          );
          db.exec('COMMIT');
          return {
            ...cur,
            name: safeName,
            description: safeDesc,
            contentSha256: req.input.contentSha256,
            version: req.input.version,
            compatibleRuntimes: [...req.input.compatibleRuntimes],
            updatedAt: now,
          } satisfies SkillEntry;
        }

        const id = `skl_${crypto.randomUUID()}`;
        db.prepare(
          `INSERT INTO skills_registry (
             id, project_id, name, description, source_path, content_sha256, version, compatible_runtimes_json, selection_mode, enabled, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', 1, ?)`,
        ).run(
          id,
          req.input.projectId,
          safeName,
          safeDesc,
          req.input.sourcePath,
          req.input.contentSha256,
          req.input.version,
          JSON.stringify(req.input.compatibleRuntimes),
          now,
        );
        db.exec('COMMIT');
        return {
          id,
          projectId: req.input.projectId,
          name: safeName,
          description: safeDesc,
          sourcePath: req.input.sourcePath,
          contentSha256: req.input.contentSha256,
          version: req.input.version,
          compatibleRuntimes: [...req.input.compatibleRuntimes],
          selectionMode: 'manual',
          enabled: true,
          updatedAt: now,
        } satisfies SkillEntry;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    case 'listSkills': {
      if (req.projectId) {
        const rows = db
          .prepare('SELECT * FROM skills_registry WHERE project_id = ? OR project_id IS NULL ORDER BY name ASC')
          .all(req.projectId) as Record<string, unknown>[];
        return rows.map(mapSkillEntry);
      }
      const rows = db
        .prepare('SELECT * FROM skills_registry ORDER BY name ASC')
        .all() as Record<string, unknown>[];
      return rows.map(mapSkillEntry);
    }
    case 'getSkill': {
      const row = db
        .prepare('SELECT * FROM skills_registry WHERE id = ?')
        .get(req.skillId) as Record<string, unknown> | undefined;
      return row ? mapSkillEntry(row) : null;
    }
    case 'updateSkill': {
      const row = db
        .prepare('SELECT * FROM skills_registry WHERE id = ?')
        .get(req.skillId) as Record<string, unknown> | undefined;
      if (!row) return null;
      const cur = mapSkillEntry(row);
      const nextEnabled = req.patch.enabled ?? cur.enabled;
      const nextMode = req.patch.selectionMode ?? cur.selectionMode;
      const now = new Date().toISOString();

      db.prepare(
        'UPDATE skills_registry SET enabled = ?, selection_mode = ?, updated_at = ? WHERE id = ?',
      ).run(nextEnabled ? 1 : 0, nextMode, now, cur.id);

      return {
        ...cur,
        enabled: nextEnabled,
        selectionMode: nextMode,
        updatedAt: now,
      } satisfies SkillEntry;
    }
    case 'deleteSkill': {
      const info = db.prepare('DELETE FROM skills_registry WHERE id = ?').run(req.skillId);
      return Number(info.changes) > 0;
    }
    case 'createPairedNode': {
      const id = `nod_${crypto.randomUUID()}`;
      const now = new Date().toISOString();
      const safeName = redactSecrets(req.input.name);
      db.prepare(
        `INSERT INTO paired_nodes (
           id, name, platform, role, capabilities_json, token_sha256, paired_at, last_seen_at, revoked_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      ).run(
        id,
        safeName,
        req.input.platform,
        req.input.role,
        JSON.stringify(req.input.capabilities),
        req.input.tokenSha256,
        now,
        now,
      );
      return {
        id,
        name: safeName,
        platform: req.input.platform,
        role: req.input.role,
        capabilities: [...req.input.capabilities],
        status: 'active',
        pairedAt: now,
        lastSeenAt: now,
        revokedAt: null,
      } satisfies PairedNode;
    }
    case 'listPairedNodes': {
      const rows = db
        .prepare('SELECT * FROM paired_nodes ORDER BY paired_at DESC')
        .all() as Record<string, unknown>[];
      return rows.map(mapPairedNode);
    }
    case 'getPairedNode': {
      const row = db
        .prepare('SELECT * FROM paired_nodes WHERE id = ?')
        .get(req.nodeId) as Record<string, unknown> | undefined;
      return row ? mapPairedNode(row) : null;
    }
    case 'findActiveNodeByTokenHash': {
      const row = db
        .prepare('SELECT * FROM paired_nodes WHERE token_sha256 = ? AND revoked_at IS NULL')
        .get(req.tokenSha256) as Record<string, unknown> | undefined;
      return row ? mapPairedNode(row) : null;
    }
    case 'touchPairedNode': {
      const now = new Date().toISOString();
      if (req.capabilities !== undefined) {
        db.prepare(
          'UPDATE paired_nodes SET last_seen_at = ?, capabilities_json = ? WHERE id = ? AND revoked_at IS NULL',
        ).run(now, JSON.stringify(req.capabilities), req.nodeId);
      } else {
        db.prepare(
          'UPDATE paired_nodes SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL',
        ).run(now, req.nodeId);
      }
      const row = db
        .prepare('SELECT * FROM paired_nodes WHERE id = ?')
        .get(req.nodeId) as Record<string, unknown> | undefined;
      return row ? mapPairedNode(row) : null;
    }
    case 'revokePairedNode': {
      const now = new Date().toISOString();
      db.prepare(
        'UPDATE paired_nodes SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
      ).run(now, req.nodeId);
      const row = db
        .prepare('SELECT * FROM paired_nodes WHERE id = ?')
        .get(req.nodeId) as Record<string, unknown> | undefined;
      return row ? mapPairedNode(row) : null;
    }
    case 'createWorkflowDefinition': {
      const id = `wfl_${crypto.randomUUID()}`;
      const now = new Date().toISOString();
      const safeName = redactSecrets(req.input.name);
      const safeDesc = redactSecrets(req.input.description);
      db.prepare(
        `INSERT INTO workflow_definitions (
           id, project_id, name, description, schema_version, version, enabled, triggers_json, steps_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, '1.0', 1, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        req.projectId,
        safeName,
        safeDesc,
        req.input.enabled ? 1 : 0,
        JSON.stringify(req.input.triggers),
        JSON.stringify(req.input.steps),
        now,
        now,
      );
      return {
        id,
        projectId: req.projectId,
        name: safeName,
        description: safeDesc,
        schemaVersion: '1.0',
        version: 1,
        enabled: req.input.enabled,
        triggers: [...req.input.triggers],
        steps: [...req.input.steps],
        createdAt: now,
        updatedAt: now,
      } satisfies WorkflowDefinition;
    }
    case 'listWorkflowDefinitions': {
      const rows = (
        req.projectId !== undefined
          ? db
              .prepare(
                'SELECT * FROM workflow_definitions WHERE project_id = ? ORDER BY updated_at DESC',
              )
              .all(req.projectId)
          : db
              .prepare('SELECT * FROM workflow_definitions ORDER BY updated_at DESC')
              .all()
      ) as Record<string, unknown>[];
      return rows.map(mapWorkflowDefinition);
    }
    case 'getWorkflowDefinition': {
      const row = db
        .prepare('SELECT * FROM workflow_definitions WHERE id = ?')
        .get(req.workflowId) as Record<string, unknown> | undefined;
      return row ? mapWorkflowDefinition(row) : null;
    }
    case 'updateWorkflowDefinition': {
      const row = db
        .prepare('SELECT * FROM workflow_definitions WHERE id = ?')
        .get(req.workflowId) as Record<string, unknown> | undefined;
      if (!row) return null;
      const cur = mapWorkflowDefinition(row);
      const nextName =
        req.patch.name !== undefined ? redactSecrets(req.patch.name) : cur.name;
      const nextDesc =
        req.patch.description !== undefined
          ? redactSecrets(req.patch.description)
          : cur.description;
      const nextEnabled = req.patch.enabled ?? cur.enabled;
      const nextTriggers = req.patch.triggers ?? cur.triggers;
      const nextSteps = req.patch.steps ?? cur.steps;
      const nextVersion = cur.version + 1;
      const now = new Date().toISOString();

      db.prepare(
        `UPDATE workflow_definitions
         SET name = ?, description = ?, enabled = ?, triggers_json = ?, steps_json = ?, version = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        nextName,
        nextDesc,
        nextEnabled ? 1 : 0,
        JSON.stringify(nextTriggers),
        JSON.stringify(nextSteps),
        nextVersion,
        now,
        cur.id,
      );

      return {
        ...cur,
        name: nextName,
        description: nextDesc,
        enabled: nextEnabled,
        triggers: [...nextTriggers],
        steps: [...nextSteps],
        version: nextVersion,
        updatedAt: now,
      } satisfies WorkflowDefinition;
    }
    case 'deleteWorkflowDefinition': {
      const info = db
        .prepare('DELETE FROM workflow_definitions WHERE id = ?')
        .run(req.workflowId);
      return Number(info.changes) > 0;
    }
    case 'createWorkflowRun': {
      db.exec('BEGIN IMMEDIATE');
      try {
        if (req.input.deduplicationKey !== undefined) {
          const existing = db
            .prepare(
              'SELECT id FROM workflow_runs WHERE workflow_id = ? AND deduplication_key = ?',
            )
            .get(req.input.workflowId, req.input.deduplicationKey) as
            | { id: string }
            | undefined;
          if (existing) {
            const run = loadWorkflowRun(existing.id);
            db.exec('COMMIT');
            if (run) {
              return { run, deduplicated: true };
            }
          }
        }

        const runId = `wfr_${crypto.randomUUID()}`;
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO workflow_runs (
             id, workflow_id, project_id, trigger_kind, trigger_key, deduplication_key, status, workflow_version, created_at, updated_at, finished_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, NULL)`,
        ).run(
          runId,
          req.input.workflowId,
          req.input.projectId,
          req.input.triggerKind,
          req.input.triggerKey ?? null,
          req.input.deduplicationKey ?? null,
          req.input.workflowVersion,
          now,
          now,
        );

        const insertStep = db.prepare(
          `INSERT INTO workflow_step_runs (
             id, run_id, step_key, name, kind, status, attempt, max_retries, exit_code, output, artifacts_json, error, started_at, finished_at
           ) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, NULL, '', '[]', NULL, NULL, NULL)`,
        );
        for (const step of req.input.steps) {
          insertStep.run(
            `wfs_${crypto.randomUUID()}`,
            runId,
            step.stepKey,
            redactSecrets(step.name),
            step.kind,
            step.maxRetries,
          );
        }

        db.exec('COMMIT');
        const created = loadWorkflowRun(runId);
        if (!created) {
          throw new Error(`Failed to reload created workflow run ${runId}`);
        }
        return { run: created, deduplicated: false };
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    case 'getWorkflowRun': {
      return loadWorkflowRun(req.runId);
    }
    case 'listWorkflowRuns': {
      const rows = (
        req.workflowId !== undefined
          ? db
              .prepare(
                'SELECT id FROM workflow_runs WHERE project_id = ? AND workflow_id = ? ORDER BY created_at DESC LIMIT 100',
              )
              .all(req.projectId, req.workflowId)
          : db
              .prepare(
                'SELECT id FROM workflow_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 100',
              )
              .all(req.projectId)
      ) as Array<{ id: string }>;
      return rows
        .map((r) => loadWorkflowRun(String(r.id)))
        .filter((r): r is WorkflowRun => r !== null);
    }
    case 'updateWorkflowRunStatus': {
      const row = db
        .prepare('SELECT finished_at FROM workflow_runs WHERE id = ?')
        .get(req.runId) as { finished_at: string | null } | undefined;
      if (!row) return null;
      const now = new Date().toISOString();
      const nextFinished =
        req.finishedAt !== undefined ? req.finishedAt : row.finished_at;
      db.prepare(
        'UPDATE workflow_runs SET status = ?, updated_at = ?, finished_at = ? WHERE id = ?',
      ).run(req.status, now, nextFinished, req.runId);
      return loadWorkflowRun(req.runId);
    }
    case 'updateWorkflowStepRun': {
      const row = db
        .prepare('SELECT * FROM workflow_step_runs WHERE id = ?')
        .get(req.stepRunId) as Record<string, unknown> | undefined;
      if (!row) return null;
      const cur = mapWorkflowStepRun(row);
      const nextStatus = req.patch.status ?? cur.status;
      const nextAttempt = req.patch.attempt ?? cur.attempt;
      const nextExitCode =
        req.patch.exitCode !== undefined ? req.patch.exitCode : cur.exitCode;
      const nextOutput =
        req.patch.output !== undefined ? redactSecrets(req.patch.output) : cur.output;
      const nextArtifacts = req.patch.artifacts ?? cur.artifacts;
      const nextError =
        req.patch.error !== undefined
          ? req.patch.error === null
            ? null
            : redactSecrets(req.patch.error)
          : cur.error;
      const nextStarted =
        req.patch.startedAt !== undefined ? req.patch.startedAt : cur.startedAt;
      const nextFinished =
        req.patch.finishedAt !== undefined ? req.patch.finishedAt : cur.finishedAt;

      db.prepare(
        `UPDATE workflow_step_runs
         SET status = ?, attempt = ?, exit_code = ?, output = ?, artifacts_json = ?, error = ?, started_at = ?, finished_at = ?
         WHERE id = ?`,
      ).run(
        nextStatus,
        nextAttempt,
        nextExitCode,
        nextOutput,
        JSON.stringify(nextArtifacts),
        nextError,
        nextStarted,
        nextFinished,
        cur.id,
      );
      db.prepare('UPDATE workflow_runs SET updated_at = ? WHERE id = ?').run(
        new Date().toISOString(),
        cur.runId,
      );
      const updated = db
        .prepare('SELECT * FROM workflow_step_runs WHERE id = ?')
        .get(cur.id) as Record<string, unknown>;
      return mapWorkflowStepRun(updated);
    }
    case 'getTelemetryPreferences': {
      const row = db
        .prepare("SELECT value_json, updated_at FROM system_settings WHERE key = 'telemetry'")
        .get() as { value_json: string; updated_at: string } | undefined;
      if (!row) {
        return {
          enabled: false,
          crashReports: false,
          updatedAt: null,
        } satisfies TelemetryPreferences;
      }
      const parsed = JSON.parse(String(row.value_json)) as {
        enabled?: unknown;
        crashReports?: unknown;
      };
      const enabled = parsed.enabled === true;
      return {
        enabled,
        crashReports: enabled && parsed.crashReports === true,
        updatedAt: String(row.updated_at),
      } satisfies TelemetryPreferences;
    }
    case 'updateTelemetryPreferences': {
      const row = db
        .prepare("SELECT value_json FROM system_settings WHERE key = 'telemetry'")
        .get() as { value_json: string } | undefined;
      const curParsed = row
        ? (JSON.parse(String(row.value_json)) as { enabled?: unknown; crashReports?: unknown })
        : {};
      const curEnabled = curParsed.enabled === true;
      const curCrash = curEnabled && curParsed.crashReports === true;
      const nextEnabled = req.patch.enabled ?? curEnabled;
      const nextCrash = nextEnabled ? (req.patch.crashReports ?? curCrash) : false;
      const now = new Date().toISOString();
      const valueJson = JSON.stringify({ enabled: nextEnabled, crashReports: nextCrash });
      db.prepare(
        `INSERT INTO system_settings (key, value_json, updated_at)
         VALUES ('telemetry', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      ).run(valueJson, now);
      return {
        enabled: nextEnabled,
        crashReports: nextCrash,
        updatedAt: now,
      } satisfies TelemetryPreferences;
    }
    case 'getSystemSetting': {
      const row = db
        .prepare('SELECT value_json, updated_at FROM system_settings WHERE key = ?')
        .get(req.key) as { value_json: string; updated_at: string } | undefined;
      if (!row) {
        return null;
      }
      return {
        valueJson: String(row.value_json),
        updatedAt: String(row.updated_at),
      };
    }
    case 'setSystemSetting': {
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO system_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      ).run(req.key, req.valueJson, now);
      return {
        valueJson: req.valueJson,
        updatedAt: now,
      };
    }
    case 'getStorageDiagnostics': {
      const migrationRows = db
        .prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC')
        .all() as Array<{ version: number; name: string; applied_at: string }>;
      const migrations: MigrationRecord[] = migrationRows.map((m) => ({
        version: Number(m.version),
        name: String(m.name),
        appliedAt: String(m.applied_at),
      }));
      const schemaVersion = migrations[migrations.length - 1]?.version ?? 0;

      const countTable = (table: string): number => {
        const res = db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt: number };
        return Number(res.cnt ?? 0);
      };

      const storage: StorageDiagnostics = {
        schemaVersion,
        migrations,
        counts: {
          projects: countTable('projects'),
          sessions: countTable('sessions'),
          workflows: countTable('workflow_definitions'),
          workflowRuns: countTable('workflow_runs'),
          pairedNodes: countTable('paired_nodes'),
          mcpServers: countTable('mcp_servers'),
          skills: countTable('skills_registry'),
        },
      };

      const auditRows = db
        .prepare(
          'SELECT audit_id, actor, action, target, decision, timestamp FROM audit_events ORDER BY rowid DESC LIMIT 25',
        )
        .all() as Record<string, unknown>[];
      const recentAuditEntries: DiagnosticsAuditEntry[] = auditRows.map((a) => ({
        id: String(a.audit_id),
        actor: redactSecrets(String(a.actor)),
        action: redactSecrets(String(a.action)),
        target: redactSecrets(String(a.target)),
        decision: redactSecrets(String(a.decision)),
        createdAt: String(a.timestamp),
      }));

      return { storage, recentAuditEntries };
    }
    case 'close': {
      db.close();
      return { closed: true };
    }
  }
}

parentPort?.on('message', (req: StorageRpcRequest) => {
  try {
    const result = handleRequest(req);
    const res: StorageRpcResponse = { id: req.id, ok: true, result };
    parentPort?.postMessage(res);
    if (req.op === 'close') {
      process.exit(0);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    parentPort?.postMessage({ id: req.id, ok: false, error: message } satisfies StorageRpcResponse);
  }
});

parentPort?.postMessage({ id: '__ready__', ok: true, result: { ready: true } } satisfies StorageRpcResponse);
