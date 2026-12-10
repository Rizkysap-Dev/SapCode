import type {
  AgentDescriptor,
  AgentLoginFlowResponse,
  AgentModelOption,
  AgentReasoningEffort,
  AgentUsageWindow,
  ApplyOrchestrationTaskResponse,
  ApprovalDecisionInput,
  ContextEntry,
  ContextEntryKind,
  CreateCustomAcpProviderInput,
  CreateCustomAgentInput,
  CreateGitPrInput,
  CreateMcpServerInput,
  CreateNativeProviderInput,
  CreateOrchestrationRunInput,
  CreatePtyInput,
  CreateSessionInput,
  CreateSubscriptionAccountInput,
  CreateWorkflowDefinitionInput,
  CustomAcpProviderConfig,
  CustomAgent,
  CustomAgentExportBundle,
  DiagnosticsBundle,
  EventEnvelopeV1,
  ExternalSessionSource,
  ExternalSessionSummary,
  FailoverConfig,
  FailoverStatusResponse,
  FileEntry,
  GenerateCommitMessageResponse,
  GeneratePrDraftResponse,
  GitBranchInfo,
  GitCheckpoint,
  GitCommitInput,
  GitCommitResult,
  GitDiffResult,
  GitHubIssueDetail,
  GitHubIssuesListResponse,
  GitLogEntry,
  GitPrStatusResponse,
  GitPullRequestInfo,
  GitStatus,
  GlobalUsageSummaryResponse,
  HandoffBundle,
  HealthResponse,
  ImageAttachment,
  ImportExternalSessionInput,
  ImportExternalSessionResponse,
  ImportGitHubContextInput,
  McpHealthResult,
  McpServer,
  MemoryEntryView,
  MemoryExportBundle,
  MemoryScope,
  MemorySearchHit,
  NativeProviderConfig,
  OrchestrationRun,
  OrchestrationTaskDiffResponse,
  OsSandboxCapabilities,
  PairedNode,
  PairingTokenResponse,
  PermissionProfile,
  Project,
  ProjectConfigResponse,
  PtyInfo,
  ReadFileResponse,
  SapCodeProjectConfig,
  Session,
  SetVaultSecretInput,
  SkillEntry,
  SpawnSubAgentInput,
  SubAgentPreset,
  SubAgentRun,
  SubscriptionAccountProfile,
  SubscriptionProviderKind,
  TelemetryPreferences,
  TriggerWorkflowRunInput,
  TriggerWorkflowRunResponse,
  UpdateContextEntryInput,
  UpdateCustomAcpProviderInput,
  UpdateCustomAgentInput,
  UpdateMcpServerInput,
  UpdateNativeProviderInput,
  UpdateMemoryEntryInput,
  UpdateSessionInput,
  UpdateSkillInput,
  UpdateTelemetryPreferencesInput,
  VaultStatus,
  WorkflowDefinition,
  WorkflowRun,
  WorktreeInfo,
} from '@sapcode/contracts';

export interface SendTurnRequestInput {
  readonly prompt: string;
  readonly runtimeId?: string;
  readonly model?: string;
  readonly effort?: AgentReasoningEffort;
  readonly includeProjectContext?: boolean;
  readonly maxContextChars?: number;
  readonly skillIds?: readonly string[];
  readonly mentionedFiles?: readonly string[];
  readonly attachments?: readonly ImageAttachment[];
}

export interface FileSearchMatch {
  readonly relativePath: string;
  readonly line: number;
  readonly text: string;
}

export type ExternalIdeKind = 'code' | 'cursor' | 'zed' | 'default';

export interface DesktopCoreConnection {
  readonly baseUrl: string;
  readonly wsBaseUrl: string;
  readonly token: string;
  readonly corePid: number;
  readonly platform?: string;
}

export interface DirectoryPickerResult {
  readonly canceled: boolean;
  readonly path: string | null;
  readonly name: string | null;
}

declare global {
  interface Window {
    sapcodeDesktop?: {
      getCoreConnection(): Promise<DesktopCoreConnection>;
      notifyReady(payload: { readonly healthOk: boolean }): void;
      pickDirectory(): Promise<DirectoryPickerResult>;
      openExternalIde(payload: {
        readonly targetPath: string;
        readonly ide: ExternalIdeKind;
      }): Promise<{ readonly ok: boolean; readonly error?: string }>;
    };
  }
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export class CoreApiClient {
  readonly #conn: DesktopCoreConnection;

  constructor(conn: DesktopCoreConnection) {
    this.#conn = conn;
  }

  get wsBaseUrl(): string {
    return this.#conn.wsBaseUrl;
  }

  async getHealth(): Promise<HealthResponse> {
    return this.#request<HealthResponse>('GET', '/v1/health');
  }

  async listAgents(): Promise<AgentDescriptor[]> {
    return this.#request<AgentDescriptor[]>('GET', '/v1/agents');
  }

  async listProjects(): Promise<Project[]> {
    return this.#request<Project[]>('GET', '/v1/projects');
  }

  async createProject(name: string, rootPath: string): Promise<Project> {
    return this.#request<Project>('POST', '/v1/projects', { name, rootPath });
  }

  async deleteProject(projectId: string): Promise<{ readonly ok: true }> {
    return this.#request<{ readonly ok: true }>('DELETE', `/v1/projects/${encodeURIComponent(projectId)}`);
  }

  async listSessions(projectId: string): Promise<Session[]> {
    return this.#request<Session[]>('GET', `/v1/projects/${encodeURIComponent(projectId)}/sessions`);
  }

  async createSession(projectId: string, input: Partial<CreateSessionInput> & { readonly title: string }): Promise<Session> {
    return this.#request<Session>('POST', `/v1/projects/${encodeURIComponent(projectId)}/sessions`, input);
  }

  async updateSession(sessionId: string, patch: UpdateSessionInput): Promise<Session> {
    return this.#request<Session>('PATCH', `/v1/sessions/${encodeURIComponent(sessionId)}`, patch);
  }

  async deleteSession(sessionId: string): Promise<{ readonly ok: true }> {
    return this.#request<{ readonly ok: true }>('DELETE', `/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  async listEvents(sessionId: string, afterSeq = 0): Promise<EventEnvelopeV1[]> {
    return this.#request<EventEnvelopeV1[]>(
      'GET',
      `/v1/sessions/${encodeURIComponent(sessionId)}/events?afterSeq=${afterSeq}`,
    );
  }

  async issueWsTicket(): Promise<{ readonly ticket: string; readonly expiresAt: string }> {
    return this.#request<{ readonly ticket: string; readonly expiresAt: string }>('POST', '/v1/auth/ws-ticket');
  }

  async sendTurn(sessionId: string, input: SendTurnRequestInput): Promise<{ readonly accepted: true; readonly runId: string; readonly runtimeId: string }> {
    return this.#request<{ readonly accepted: true; readonly runId: string; readonly runtimeId: string }>(
      'POST',
      `/v1/sessions/${encodeURIComponent(sessionId)}/turns`,
      input,
    );
  }

  async respondApproval(sessionId: string, input: ApprovalDecisionInput): Promise<{ readonly ok: true }> {
    return this.#request<{ readonly ok: true }>(
      'POST',
      `/v1/sessions/${encodeURIComponent(sessionId)}/approvals`,
      input,
    );
  }

  async cancelSession(sessionId: string): Promise<{ readonly cancelled: boolean }> {
    return this.#request<{ readonly cancelled: boolean }>(
      'POST',
      `/v1/sessions/${encodeURIComponent(sessionId)}/cancel`,
    );
  }

  async recoverSession(sessionId: string): Promise<{ readonly sessionId: string; readonly status: 'paused' }> {
    return this.#request<{ readonly sessionId: string; readonly status: 'paused' }>(
      'POST',
      `/v1/sessions/${encodeURIComponent(sessionId)}/recover`,
    );
  }

  async forkSession(sessionId: string): Promise<Session> {
    return this.#request<Session>(
      'POST',
      `/v1/sessions/${encodeURIComponent(sessionId)}/fork`,
    );
  }

  async listContextEntries(projectId: string): Promise<ContextEntry[]> {
    return this.#request<ContextEntry[]>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/context`,
    );
  }

  async createContextEntry(
    projectId: string,
    input: {
      readonly kind: ContextEntryKind;
      readonly title: string;
      readonly content: string;
      readonly pinned?: boolean;
      readonly sessionId?: string | null;
    },
  ): Promise<ContextEntry> {
    return this.#request<ContextEntry>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/context`,
      input,
    );
  }

  async updateContextEntry(entryId: string, patch: UpdateContextEntryInput): Promise<ContextEntry> {
    return this.#request<ContextEntry>(
      'PATCH',
      `/v1/context/${encodeURIComponent(entryId)}`,
      patch,
    );
  }

  async deleteContextEntry(entryId: string): Promise<{ readonly ok: true }> {
    return this.#request<{ readonly ok: true }>(
      'DELETE',
      `/v1/context/${encodeURIComponent(entryId)}`,
    );
  }

  async listMemory(projectId: string, scope?: MemoryScope): Promise<MemoryEntryView[]> {
    const query = scope ? `?scope=${encodeURIComponent(scope)}` : '';
    return this.#request<MemoryEntryView[]>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/memory${query}`,
    );
  }

  async createMemory(
    projectId: string,
    input: {
      readonly scope?: MemoryScope;
      readonly kind: ContextEntryKind;
      readonly title: string;
      readonly content: string;
      readonly sourcePath?: string | null;
      readonly pinned?: boolean;
      readonly locked?: boolean;
    },
  ): Promise<MemoryEntryView> {
    return this.#request<MemoryEntryView>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/memory`,
      input,
    );
  }

  async searchMemory(
    projectId: string,
    query: string,
    includeStale = true,
  ): Promise<MemorySearchHit[]> {
    return this.#request<MemorySearchHit[]>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/memory/search`,
      { query, includeStale, limit: 20 },
    );
  }

  async updateMemory(entryId: string, patch: UpdateMemoryEntryInput): Promise<MemoryEntryView> {
    return this.#request<MemoryEntryView>(
      'PATCH',
      `/v1/memory/${encodeURIComponent(entryId)}`,
      patch,
    );
  }

  async deleteMemory(entryId: string): Promise<{ readonly ok: true }> {
    return this.#request<{ readonly ok: true }>(
      'DELETE',
      `/v1/memory/${encodeURIComponent(entryId)}`,
    );
  }

  async exportMemory(projectId: string): Promise<MemoryExportBundle> {
    return this.#request<MemoryExportBundle>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/memory/export`,
    );
  }

  async createHandoff(
    sessionId: string,
    input: { readonly targetRuntimeId: string; readonly targetTitle?: string },
  ): Promise<HandoffBundle> {
    return this.#request<HandoffBundle>(
      'POST',
      `/v1/sessions/${encodeURIComponent(sessionId)}/handoff`,
      input,
    );
  }

  async listHandoffs(projectId: string): Promise<HandoffBundle[]> {
    return this.#request<HandoffBundle[]>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/handoffs`,
    );
  }

  async listCustomAgents(includeArchived = false): Promise<CustomAgent[]> {
    return this.#request<CustomAgent[]>(
      'GET',
      `/v1/custom-agents${includeArchived ? '?includeArchived=true' : ''}`,
    );
  }

  async createCustomAgent(
    input: Partial<CreateCustomAgentInput> & {
      readonly name: string;
      readonly role: string;
      readonly instructions: string;
      readonly runtimeId: string;
    },
  ): Promise<CustomAgent> {
    return this.#request<CustomAgent>('POST', '/v1/custom-agents', input);
  }

  async updateCustomAgent(agentId: string, patch: UpdateCustomAgentInput): Promise<CustomAgent> {
    return this.#request<CustomAgent>('PATCH', `/v1/custom-agents/${encodeURIComponent(agentId)}`, patch);
  }

  async cloneCustomAgent(agentId: string, newName?: string): Promise<CustomAgent> {
    return this.#request<CustomAgent>(
      'POST',
      `/v1/custom-agents/${encodeURIComponent(agentId)}/clone`,
      newName !== undefined ? { newName } : {},
    );
  }

  async archiveCustomAgent(agentId: string): Promise<CustomAgent> {
    return this.updateCustomAgent(agentId, { archived: true });
  }

  async exportCustomAgents(): Promise<CustomAgentExportBundle> {
    return this.#request<CustomAgentExportBundle>('GET', '/v1/custom-agents/export');
  }

  async listOrchestrations(projectId: string): Promise<OrchestrationRun[]> {
    return this.#request<OrchestrationRun[]>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/orchestrations`,
    );
  }

  async startOrchestration(
    projectId: string,
    input: {
      readonly title: string;
      readonly parentPolicyProfile?: PermissionProfile;
      readonly maxConcurrency?: number;
      readonly tasks: ReadonlyArray<
        Partial<CreateOrchestrationRunInput['tasks'][number]> & {
          readonly taskKey: string;
          readonly title: string;
          readonly prompt: string;
        }
      >;
    },
  ): Promise<OrchestrationRun> {
    return this.#request<OrchestrationRun>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/orchestrations`,
      input,
    );
  }

  async cancelOrchestration(runId: string): Promise<OrchestrationRun> {
    return this.#request<OrchestrationRun>(
      'POST',
      `/v1/orchestrations/${encodeURIComponent(runId)}/cancel`,
    );
  }

  async getSandboxCapabilities(): Promise<OsSandboxCapabilities> {
    return this.#request<OsSandboxCapabilities>('GET', '/v1/security/sandbox');
  }

  async listMcpServers(projectId: string): Promise<McpServer[]> {
    return this.#request<McpServer[]>('GET', `/v1/projects/${encodeURIComponent(projectId)}/mcp`);
  }

  async createMcpServer(
    projectId: string,
    input: Partial<CreateMcpServerInput> & {
      readonly name: string;
      readonly transport: 'stdio' | 'http';
    },
  ): Promise<McpServer> {
    return this.#request<McpServer>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/mcp`,
      input,
    );
  }

  async updateMcpServer(serverId: string, patch: UpdateMcpServerInput): Promise<McpServer> {
    return this.#request<McpServer>('PATCH', `/v1/mcp/${encodeURIComponent(serverId)}`, patch);
  }

  async deleteMcpServer(serverId: string): Promise<{ readonly ok: true }> {
    return this.#request<{ readonly ok: true }>('DELETE', `/v1/mcp/${encodeURIComponent(serverId)}`);
  }

  async probeMcpServer(serverId: string): Promise<McpHealthResult> {
    return this.#request<McpHealthResult>('POST', `/v1/mcp/${encodeURIComponent(serverId)}/probe`);
  }

  async listSkills(projectId: string): Promise<SkillEntry[]> {
    return this.#request<SkillEntry[]>('GET', `/v1/projects/${encodeURIComponent(projectId)}/skills`);
  }

  async discoverSkills(projectId: string): Promise<SkillEntry[]> {
    return this.#request<SkillEntry[]>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/skills/discover`,
    );
  }

  async updateSkill(skillId: string, patch: UpdateSkillInput): Promise<SkillEntry> {
    return this.#request<SkillEntry>('PATCH', `/v1/skills/${encodeURIComponent(skillId)}`, patch);
  }

  async emergencyStop(): Promise<{ readonly stopped: boolean; readonly cancelledSessions: number }> {
    return this.#request<{ readonly stopped: boolean; readonly cancelledSessions: number }>(
      'POST',
      '/v1/emergency-stop',
    );
  }

  async listFileIndex(projectId: string): Promise<string[]> {
    const res = await this.#request<{ readonly files: string[] }>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/files/index`,
    );
    return res.files;
  }

  async listFiles(projectId: string, dir = '.'): Promise<FileEntry[]> {
    return this.#request<FileEntry[]>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/files?dir=${encodeURIComponent(dir)}`,
    );
  }

  async readFile(projectId: string, filePath: string): Promise<ReadFileResponse> {
    return this.#request<ReadFileResponse>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/file?path=${encodeURIComponent(filePath)}`,
    );
  }

  async writeFile(projectId: string, relativePath: string, content: string): Promise<{ readonly relativePath: string; readonly bytes: number }> {
    return this.#request<{ readonly relativePath: string; readonly bytes: number }>(
      'PUT',
      `/v1/projects/${encodeURIComponent(projectId)}/file`,
      { relativePath, content },
    );
  }

  async deleteFile(projectId: string, relativePath: string): Promise<{ readonly relativePath: string }> {
    return this.#request<{ readonly relativePath: string }>(
      'DELETE',
      `/v1/projects/${encodeURIComponent(projectId)}/files?path=${encodeURIComponent(relativePath)}`,
    );
  }

  async renameFile(
    projectId: string,
    fromPath: string,
    toPath: string,
  ): Promise<{ readonly fromPath: string; readonly toPath: string }> {
    return this.#request<{ readonly fromPath: string; readonly toPath: string }>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/files/rename`,
      { fromPath, toPath },
    );
  }

  async searchFiles(
    projectId: string,
    query: string,
    limit = 80,
  ): Promise<{ readonly query: string; readonly matches: FileSearchMatch[] }> {
    const q = new URLSearchParams({ q: query, limit: String(limit) });
    return this.#request<{ readonly query: string; readonly matches: FileSearchMatch[] }>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/files/search?${q.toString()}`,
    );
  }

  async getGitStatus(projectId: string): Promise<GitStatus> {
    return this.#request<GitStatus>('GET', `/v1/projects/${encodeURIComponent(projectId)}/git/status`);
  }

  async getGitDiff(projectId: string, staged = false, filePath?: string): Promise<GitDiffResult> {
    const q = new URLSearchParams({ staged: staged ? 'true' : 'false' });
    if (filePath) q.set('filePath', filePath);
    return this.#request<GitDiffResult>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/git/diff?${q.toString()}`,
    );
  }

  async stageGitFiles(projectId: string, paths: readonly string[]): Promise<GitStatus> {
    return this.#request<GitStatus>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/git/stage`,
      { paths },
    );
  }

  async unstageGitFiles(projectId: string, paths: readonly string[]): Promise<GitStatus> {
    return this.#request<GitStatus>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/git/unstage`,
      { paths },
    );
  }

  async discardGitFiles(projectId: string, paths: readonly string[]): Promise<GitStatus> {
    return this.#request<GitStatus>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/git/discard`,
      { paths },
    );
  }

  async commitGitChanges(projectId: string, input: GitCommitInput): Promise<GitCommitResult> {
    return this.#request<GitCommitResult>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/git/commit`,
      input,
    );
  }

  async listWorktrees(projectId: string): Promise<WorktreeInfo[]> {
    return this.#request<WorktreeInfo[]>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/git/worktrees`,
    );
  }

  async createWorktree(projectId: string, branchName: string, worktreePath: string): Promise<WorktreeInfo> {
    return this.#request<WorktreeInfo>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/git/worktrees`,
      { branchName, worktreePath },
    );
  }

  async removeWorktree(projectId: string, worktreePath: string, force: boolean): Promise<{ readonly ok: true }> {
    return this.#request<{ readonly ok: true }>(
      'DELETE',
      `/v1/projects/${encodeURIComponent(projectId)}/git/worktrees`,
      { worktreePath, force },
    );
  }

  async listCheckpoints(projectId: string): Promise<GitCheckpoint[]> {
    return this.#request<GitCheckpoint[]>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/git/checkpoints`,
    );
  }

  async createCheckpoint(projectId: string, id: string): Promise<GitCheckpoint> {
    return this.#request<GitCheckpoint>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/git/checkpoints`,
      { id },
    );
  }

  async restoreGitCheckpoint(
    projectId: string,
    checkpointId: string,
  ): Promise<{ readonly checkpointId: string; readonly commitSha: string }> {
    return this.#request<{ readonly checkpointId: string; readonly commitSha: string }>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/git/checkpoints/${encodeURIComponent(checkpointId)}/restore`,
    );
  }

  async listGitBranches(projectId: string): Promise<GitBranchInfo[]> {
    return this.#request<GitBranchInfo[]>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/git/branches`,
    );
  }

  async switchGitBranch(
    projectId: string,
    input: { readonly branch: string; readonly create?: boolean; readonly baseRef?: string },
  ): Promise<{ readonly status: GitStatus; readonly branches: GitBranchInfo[] }> {
    return this.#request<{ readonly status: GitStatus; readonly branches: GitBranchInfo[] }>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/git/branches/switch`,
      input,
    );
  }

  async getGitLog(projectId: string, limit = 25): Promise<GitLogEntry[]> {
    return this.#request<GitLogEntry[]>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/git/log?limit=${limit}`,
    );
  }

  async applyGitHunk(
    projectId: string,
    patch: string,
    action: 'stage' | 'unstage' | 'discard',
  ): Promise<GitStatus> {
    return this.#request<GitStatus>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/git/hunk`,
      { patch, action },
    );
  }

  async listPtys(): Promise<PtyInfo[]> {
    return this.#request<PtyInfo[]>('GET', '/v1/pty');
  }

  async spawnPty(input: Partial<CreatePtyInput>): Promise<PtyInfo> {
    return this.#request<PtyInfo>('POST', '/v1/pty', input);
  }

  async writePty(ptyId: string, data: string): Promise<{ readonly ok: true }> {
    return this.#request<{ readonly ok: true }>(
      'POST',
      `/v1/pty/${encodeURIComponent(ptyId)}/write`,
      { data },
    );
  }

  async getPtySnapshot(ptyId: string): Promise<{ readonly ptyId: string; readonly data: string }> {
    return this.#request<{ readonly ptyId: string; readonly data: string }>(
      'GET',
      `/v1/pty/${encodeURIComponent(ptyId)}/snapshot`,
    );
  }

  async killPty(ptyId: string): Promise<{ readonly ok: true }> {
    return this.#request<{ readonly ok: true }>('DELETE', `/v1/pty/${encodeURIComponent(ptyId)}`);
  }

  async listPairedNodes(): Promise<PairedNode[]> {
    return this.#request<PairedNode[]>('GET', '/v1/nodes');
  }

  async createPairingToken(ttlSeconds = 300, label?: string): Promise<PairingTokenResponse> {
    return this.#request<PairingTokenResponse>('POST', '/v1/nodes/pairing-token', {
      ttlSeconds,
      ...(label !== undefined ? { label } : {}),
    });
  }

  async revokePairedNode(nodeId: string): Promise<PairedNode> {
    return this.#request<PairedNode>(
      'POST',
      `/v1/nodes/${encodeURIComponent(nodeId)}/revoke`,
    );
  }

  async listWorkflows(projectId: string): Promise<WorkflowDefinition[]> {
    return this.#request<WorkflowDefinition[]>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/workflows`,
    );
  }

  async createWorkflow(
    projectId: string,
    input: CreateWorkflowDefinitionInput,
  ): Promise<WorkflowDefinition> {
    return this.#request<WorkflowDefinition>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/workflows`,
      input,
    );
  }

  async deleteWorkflow(workflowId: string): Promise<{ readonly ok: true }> {
    return this.#request<{ readonly ok: true }>(
      'DELETE',
      `/v1/workflows/${encodeURIComponent(workflowId)}`,
    );
  }

  async listWorkflowRuns(projectId: string, workflowId?: string): Promise<WorkflowRun[]> {
    const query = workflowId ? `?workflowId=${encodeURIComponent(workflowId)}` : '';
    return this.#request<WorkflowRun[]>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/workflow-runs${query}`,
    );
  }

  async triggerWorkflowRun(
    workflowId: string,
    input: Partial<TriggerWorkflowRunInput> = {},
  ): Promise<TriggerWorkflowRunResponse> {
    return this.#request<TriggerWorkflowRunResponse>(
      'POST',
      `/v1/workflows/${encodeURIComponent(workflowId)}/runs`,
      input,
    );
  }

  async cancelWorkflowRun(runId: string): Promise<WorkflowRun> {
    return this.#request<WorkflowRun>(
      'POST',
      `/v1/workflow-runs/${encodeURIComponent(runId)}/cancel`,
    );
  }

  async resolveWorkflowApproval(
    runId: string,
    stepKey: string,
    decision: 'approve' | 'reject',
    note?: string,
  ): Promise<WorkflowRun> {
    return this.#request<WorkflowRun>(
      'POST',
      `/v1/workflow-runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepKey)}/approve`,
      {
        decision,
        ...(note !== undefined ? { note } : {}),
      },
    );
  }

  async getTelemetryPreferences(): Promise<TelemetryPreferences> {
    return this.#request<TelemetryPreferences>('GET', '/v1/system/telemetry');
  }

  async updateTelemetryPreferences(
    patch: UpdateTelemetryPreferencesInput,
  ): Promise<TelemetryPreferences> {
    return this.#request<TelemetryPreferences>('PATCH', '/v1/system/telemetry', patch);
  }

  async getDiagnosticsBundle(): Promise<DiagnosticsBundle> {
    return this.#request<DiagnosticsBundle>('GET', '/v1/system/diagnostics');
  }

  async listNativeProviders(): Promise<NativeProviderConfig[]> {
    return this.#request<NativeProviderConfig[]>('GET', '/v1/providers/native');
  }

  async createNativeProvider(input: CreateNativeProviderInput): Promise<NativeProviderConfig> {
    return this.#request<NativeProviderConfig>('POST', '/v1/providers/native', input);
  }

  async updateNativeProvider(
    providerId: string,
    patch: UpdateNativeProviderInput,
  ): Promise<NativeProviderConfig> {
    return this.#request<NativeProviderConfig>(
      'PATCH',
      `/v1/providers/native/${encodeURIComponent(providerId)}`,
      patch,
    );
  }

  async deleteNativeProvider(providerId: string): Promise<{ readonly ok: true }> {
    return this.#request<{ readonly ok: true }>(
      'DELETE',
      `/v1/providers/native/${encodeURIComponent(providerId)}`,
    );
  }

  async listNativeProviderModels(
    providerId: string,
  ): Promise<{ readonly providerId: string; readonly models: string[] }> {
    return this.#request<{ readonly providerId: string; readonly models: string[] }>(
      'GET',
      `/v1/providers/native/${encodeURIComponent(providerId)}/models`,
    );
  }

  async listAgentModels(
    runtimeId: string,
  ): Promise<{ readonly runtimeId: string; readonly models: AgentModelOption[] }> {
    return this.#request<{ readonly runtimeId: string; readonly models: AgentModelOption[] }>(
      'GET',
      `/v1/agents/${encodeURIComponent(runtimeId)}/models`,
    );
  }

  async getAgentUsage(
    runtimeId: string,
  ): Promise<{ readonly runtimeId: string; readonly windows: AgentUsageWindow[] }> {
    return this.#request<{ readonly runtimeId: string; readonly windows: AgentUsageWindow[] }>(
      'GET',
      `/v1/agents/${encodeURIComponent(runtimeId)}/usage`,
    );
  }

  async startAgentLogin(runtimeId: string): Promise<AgentLoginFlowResponse> {
    return this.#request<AgentLoginFlowResponse>(
      'POST',
      `/v1/agents/${encodeURIComponent(runtimeId)}/login`,
    );
  }

  async steerSession(sessionId: string, prompt: string): Promise<{ readonly steered: true }> {
    return this.#request<{ readonly steered: true }>(
      'POST',
      `/v1/sessions/${encodeURIComponent(sessionId)}/steer`,
      { prompt },
    );
  }

  async listExternalSessions(source?: ExternalSessionSource): Promise<ExternalSessionSummary[]> {
    const query = source ? `?source=${encodeURIComponent(source)}` : '';
    return this.#request<ExternalSessionSummary[]>('GET', `/v1/external-sessions${query}`);
  }

  async importExternalSession(
    projectId: string,
    input: ImportExternalSessionInput,
  ): Promise<ImportExternalSessionResponse> {
    return this.#request<ImportExternalSessionResponse>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/sessions/import-external`,
      input,
    );
  }

  async generateCommitMessage(
    projectId: string,
    staged?: boolean,
  ): Promise<GenerateCommitMessageResponse> {
    return this.#request<GenerateCommitMessageResponse>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/git/commit-message`,
      staged !== undefined ? { staged } : {},
    );
  }

  async getGitPrStatus(projectId: string): Promise<GitPrStatusResponse> {
    return this.#request<GitPrStatusResponse>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/git/pr`,
    );
  }

  async createGitPr(projectId: string, input: CreateGitPrInput): Promise<GitPullRequestInfo> {
    return this.#request<GitPullRequestInfo>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/git/pr`,
      input,
    );
  }

  async generatePrDraft(projectId: string): Promise<GeneratePrDraftResponse> {
    return this.#request<GeneratePrDraftResponse>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/git/pr-draft`,
      {},
    );
  }

  async getProjectConfig(projectId: string): Promise<ProjectConfigResponse> {
    return this.#request<ProjectConfigResponse>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/config`,
    );
  }

  async saveProjectConfig(
    projectId: string,
    config: SapCodeProjectConfig,
  ): Promise<ProjectConfigResponse> {
    return this.#request<ProjectConfigResponse>(
      'PUT',
      `/v1/projects/${encodeURIComponent(projectId)}/config`,
      config,
    );
  }

  async listSubscriptionAccounts(): Promise<SubscriptionAccountProfile[]> {
    return this.#request<SubscriptionAccountProfile[]>('GET', '/v1/accounts');
  }

  async createSubscriptionAccount(
    input: CreateSubscriptionAccountInput,
  ): Promise<SubscriptionAccountProfile> {
    return this.#request<SubscriptionAccountProfile>('POST', '/v1/accounts', input);
  }

  async activateSubscriptionAccount(accountId: string): Promise<SubscriptionAccountProfile> {
    return this.#request<SubscriptionAccountProfile>(
      'POST',
      `/v1/accounts/${encodeURIComponent(accountId)}/activate`,
      {},
    );
  }

  async resetSubscriptionAccountDefault(
    provider: SubscriptionProviderKind,
  ): Promise<{ readonly ok: boolean; readonly provider: SubscriptionProviderKind }> {
    return this.#request<{ readonly ok: boolean; readonly provider: SubscriptionProviderKind }>(
      'POST',
      `/v1/accounts/default/${encodeURIComponent(provider)}/activate`,
      {},
    );
  }

  async deleteSubscriptionAccount(accountId: string): Promise<{ readonly ok: boolean }> {
    return this.#request<{ readonly ok: boolean }>(
      'DELETE',
      `/v1/accounts/${encodeURIComponent(accountId)}`,
    );
  }

  async listCustomAcpProviders(): Promise<CustomAcpProviderConfig[]> {
    return this.#request<CustomAcpProviderConfig[]>('GET', '/v1/providers/acp');
  }

  async createCustomAcpProvider(
    input: CreateCustomAcpProviderInput,
  ): Promise<CustomAcpProviderConfig> {
    return this.#request<CustomAcpProviderConfig>('POST', '/v1/providers/acp', input);
  }

  async updateCustomAcpProvider(
    providerId: string,
    patch: UpdateCustomAcpProviderInput,
  ): Promise<CustomAcpProviderConfig> {
    return this.#request<CustomAcpProviderConfig>(
      'PATCH',
      `/v1/providers/acp/${encodeURIComponent(providerId)}`,
      patch,
    );
  }

  async deleteCustomAcpProvider(providerId: string): Promise<{ readonly ok: true }> {
    return this.#request<{ readonly ok: true }>(
      'DELETE',
      `/v1/providers/acp/${encodeURIComponent(providerId)}`,
    );
  }

  async getVaultStatus(): Promise<VaultStatus> {
    return this.#request<VaultStatus>('GET', '/v1/vault/secrets');
  }

  async setVaultSecret(
    input: SetVaultSecretInput,
  ): Promise<{ readonly ok: true; readonly ref: string; readonly backendName: string }> {
    return this.#request<{ readonly ok: true; readonly ref: string; readonly backendName: string }>(
      'PUT',
      '/v1/vault/secrets',
      input,
    );
  }

  async deleteVaultSecret(
    key: string,
  ): Promise<{ readonly ok: true; readonly deleted: boolean }> {
    return this.#request<{ readonly ok: true; readonly deleted: boolean }>(
      'DELETE',
      `/v1/vault/secrets/${encodeURIComponent(key)}`,
    );
  }

  async getOrchestrationTaskDiff(
    runId: string,
    taskId: string,
  ): Promise<OrchestrationTaskDiffResponse> {
    return this.#request<OrchestrationTaskDiffResponse>(
      'GET',
      `/v1/orchestrations/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskId)}/diff`,
    );
  }

  async applyOrchestrationTask(
    runId: string,
    taskId: string,
  ): Promise<ApplyOrchestrationTaskResponse> {
    return this.#request<ApplyOrchestrationTaskResponse>(
      'POST',
      `/v1/orchestrations/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskId)}/apply`,
      {},
    );
  }

  async listGitHubItems(projectId: string, limit = 15): Promise<GitHubIssuesListResponse> {
    return this.#request<GitHubIssuesListResponse>(
      'GET',
      `/v1/projects/${encodeURIComponent(projectId)}/github/items?limit=${limit}`,
    );
  }

  async importGitHubContext(
    projectId: string,
    input: ImportGitHubContextInput,
  ): Promise<{ readonly entry: ContextEntry; readonly detail: GitHubIssueDetail }> {
    return this.#request<{ readonly entry: ContextEntry; readonly detail: GitHubIssueDetail }>(
      'POST',
      `/v1/projects/${encodeURIComponent(projectId)}/github/import-context`,
      input,
    );
  }

  async getGlobalUsageSummary(): Promise<GlobalUsageSummaryResponse> {
    return this.#request<GlobalUsageSummaryResponse>('GET', '/v1/usage/summary');
  }

  async getFailoverStatus(): Promise<FailoverStatusResponse> {
    return this.#request<FailoverStatusResponse>('GET', '/v1/failover/status');
  }

  async saveFailoverConfig(config: FailoverConfig): Promise<FailoverStatusResponse> {
    return this.#request<FailoverStatusResponse>('PUT', '/v1/failover/config', config);
  }

  async resetFailoverCooldowns(key?: string): Promise<FailoverStatusResponse> {
    return this.#request<FailoverStatusResponse>(
      'POST',
      '/v1/failover/cooldowns/reset',
      key ? { key } : {},
    );
  }

  async listSubAgentPresets(): Promise<SubAgentPreset[]> {
    return this.#request<SubAgentPreset[]>('GET', '/v1/subagents/presets');
  }

  async listSessionSubAgents(sessionId: string): Promise<SubAgentRun[]> {
    return this.#request<SubAgentRun[]>(
      'GET',
      `/v1/sessions/${encodeURIComponent(sessionId)}/subagents`,
    );
  }

  async spawnSubAgent(sessionId: string, input: SpawnSubAgentInput): Promise<SubAgentRun> {
    return this.#request<SubAgentRun>(
      'POST',
      `/v1/sessions/${encodeURIComponent(sessionId)}/subagents`,
      input,
    );
  }

  async cancelSubAgent(subAgentId: string): Promise<SubAgentRun> {
    return this.#request<SubAgentRun>(
      'POST',
      `/v1/subagents/${encodeURIComponent(subAgentId)}/cancel`,
      {},
    );
  }

  async #request<T>(method: string, reqPath: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.#conn.token}`,
    };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }

    const res = await fetch(`${this.#conn.baseUrl}${reqPath}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    if (!res.ok) {
      let errCode = `HTTP_${res.status}`;
      let errMsg = res.statusText;
      try {
        const errBody = (await res.json()) as { error?: unknown; message?: unknown };
        if (typeof errBody.error === 'string') errCode = errBody.error;
        if (typeof errBody.message === 'string') errMsg = errBody.message;
      } catch {
        // Non-JSON error body
      }
      throw new ApiError(res.status, errCode, errMsg);
    }

    return (await res.json()) as T;
  }
}
