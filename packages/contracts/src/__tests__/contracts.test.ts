import { describe, expect, it } from 'vitest';
import {
  AgentDescriptorSchema,
  CreateProjectInputSchema,
  CreateSessionInputSchema,
  CreateWorktreeInputSchema,
  EventEnvelopeV1Schema,
  GitStatusSchema,
  IsolationTierSchema,
  PermissionProfileSchema,
  RemoveWorktreeInputSchema,
  SendTurnInputSchema,
  SessionStatusSchema,
  ApprovalDecisionInputSchema,
  ContextEntrySchema,
  CreateContextEntryInputSchema,
  CreateCustomAgentInputSchema,
  CreateHandoffInputSchema,
  CreateMcpServerInputSchema,
  CreateMemoryEntryInputSchema,
  CreateOrchestrationRunInputSchema,
  CreatePairingTokenInputSchema,
  CreatePtyInputSchema,
  CreateWorkflowDefinitionInputSchema,
  CustomAgentExportBundleSchema,
  DiagnosticsBundleSchema,
  FileEntrySchema,
  HandoffBundleSchema,
  MemoryExportBundleSchema,
  OsSandboxCapabilitiesSchema,
  PairNodeInputSchema,
  PairedNodeSchema,
  RecoveredSessionSchema,
  SearchMemoryInputSchema,
  TelemetryPreferencesSchema,
  TriggerWorkflowRunInputSchema,
  VaultCredentialRefSchema,
  WorkflowRunSchema,
  WriteFileInputSchema,
} from '../index.js';

describe('@sapcode/contracts', () => {
  it('validates normalized EventEnvelopeV1', () => {
    const parsed = EventEnvelopeV1Schema.parse({
      schemaVersion: '1.0',
      eventId: 'evt_1',
      seq: 1,
      correlationId: 'cor_1',
      sessionId: 'ses_1',
      runId: 'run_1',
      timestamp: new Date().toISOString(),
      type: 'tool.started',
      payload: { tool: 'git.status' },
    });
    expect(parsed.seq).toBe(1);
    expect(parsed.type).toBe('tool.started');
  });

  it('supports all 9 required session states and 3 isolation tiers', () => {
    const states = [
      'queued',
      'running',
      'awaiting_approval',
      'paused',
      'succeeded',
      'failed',
      'cancelled',
      'disconnected',
      'interrupted_unknown',
    ];
    for (const s of states) {
      expect(SessionStatusSchema.parse(s)).toBe(s);
    }
    expect(IsolationTierSchema.parse('os_sandboxed')).toBe('os_sandboxed');
    expect(IsolationTierSchema.parse('protocol_gated')).toBe('protocol_gated');
    expect(IsolationTierSchema.parse('unconfined')).toBe('unconfined');
    expect(PermissionProfileSchema.parse('balanced')).toBe('balanced');
  });

  it('defaults session creation to balanced + protocol_gated and rejects empty project path', () => {
    const sessionInput = CreateSessionInputSchema.parse({ title: 'Test Session' });
    expect(sessionInput.policyProfile).toBe('balanced');
    expect(sessionInput.isolationTier).toBe('protocol_gated');

    const badProject = CreateProjectInputSchema.safeParse({ name: 'Repo', rootPath: '' });
    expect(badProject.success).toBe(false);
  });

  it('validates GitStatus, Worktree inputs, and AgentDescriptor schemas', () => {
    const status = GitStatusSchema.parse({
      branch: 'main',
      headSha: 'abc1234',
      ahead: 0,
      behind: 0,
      clean: true,
      files: [],
      conflicts: [],
    });
    expect(status.clean).toBe(true);

    const wtIn = CreateWorktreeInputSchema.parse({ branchName: 'feat/x', worktreePath: '/tmp/wt-x' });
    expect(wtIn.branchName).toBe('feat/x');
    expect(RemoveWorktreeInputSchema.parse({ worktreePath: '/tmp/wt-x' }).force).toBe(false);

    const agent = AgentDescriptorSchema.parse({
      runtimeId: 'codex',
      displayName: 'OpenAI Codex',
      protocol: 'codex-app-server',
      capabilities: {
        runtimeId: 'codex',
        streaming: true,
        structuredApprovals: true,
        cancellation: true,
        sessionResume: true,
        mcpSupport: true,
        isolationTier: 'protocol_gated',
      },
      health: {
        runtimeId: 'codex',
        status: 'ready',
        version: '0.166.0',
      },
    });
    expect(agent.health.status).toBe('ready');
  });

  it('validates workspace file, turn, approval, and PTY schemas', () => {
    const entry = FileEntrySchema.parse({
      name: 'index.ts',
      relativePath: 'src/index.ts',
      kind: 'file',
      size: 128,
    });
    expect(entry.kind).toBe('file');

    const write = WriteFileInputSchema.parse({
      relativePath: 'src/index.ts',
      content: 'export const x = 1;\n',
    });
    expect(write.relativePath).toBe('src/index.ts');

    const turn = SendTurnInputSchema.parse({ prompt: 'Hello agent' });
    expect(turn.prompt).toBe('Hello agent');
    expect(turn.includeProjectContext).toBe(true);
    expect(turn.maxContextChars).toBe(8_000);

    const ctxIn = CreateContextEntryInputSchema.parse({
      kind: 'decision',
      title: 'Use Electron + Detached Core',
      content: 'Keep core decoupled over HTTP/WS.',
    });
    expect(ctxIn.pinned).toBe(false);

    const ctxEntry = ContextEntrySchema.parse({
      id: 'ctx_1',
      projectId: 'prj_1',
      sessionId: null,
      kind: 'fact',
      title: 'Node version',
      content: '22.23.4',
      pinned: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    expect(ctxEntry.pinned).toBe(true);

    const recovered = RecoveredSessionSchema.parse({
      sessionId: 'ses_1',
      previousStatus: 'running',
      newStatus: 'interrupted_unknown',
      seq: 3,
    });
    expect(recovered.newStatus).toBe('interrupted_unknown');

    const approval = ApprovalDecisionInputSchema.parse({
      approvalId: 'apr_1',
      actionDigest: 'sha256:abc',
      decision: 'allow',
    });
    expect(approval.decidedBy).toBe('user');

    const pty = CreatePtyInputSchema.parse({});
    expect(pty.cols).toBe(100);
    expect(pty.rows).toBe(28);

    const memIn = CreateMemoryEntryInputSchema.parse({
      kind: 'convention',
      title: 'Use FTS5',
      content: 'Index durable facts cleanly.',
    });
    expect(memIn.scope).toBe('project');
    expect(memIn.locked).toBe(false);

    const searchIn = SearchMemoryInputSchema.parse({ query: 'fts5' });
    expect(searchIn.includeStale).toBe(false);
    expect(searchIn.limit).toBe(10);

    const handoffIn = CreateHandoffInputSchema.parse({ targetRuntimeId: 'claude' });
    expect(handoffIn.maxEvents).toBe(25);

    const exportBundle = MemoryExportBundleSchema.parse({
      schemaVersion: '1.0',
      exportedAt: new Date().toISOString(),
      entries: [memIn],
    });
    expect(exportBundle.entries).toHaveLength(1);

    const handoffBundle = HandoffBundleSchema.parse({
      handoffId: 'hnd_1',
      projectId: 'prj_1',
      fromSessionId: 'ses_1',
      fromRuntimeId: 'codex',
      toSessionId: 'ses_2',
      toRuntimeId: 'claude',
      summary: 'Implemented migration v3.',
      pinnedDecisions: ['Use FTS5'],
      referencedFiles: ['packages/storage/src/migrations.ts'],
      provenanceNote: 'Explicit summary generated by SapCode Core.',
      createdAt: new Date().toISOString(),
    });
    expect(handoffBundle.toRuntimeId).toBe('claude');

    const customAgent = CreateCustomAgentInputSchema.parse({
      name: 'Security Reviewer',
      role: 'reviewer',
      instructions: 'Audit diffs strictly.',
      runtimeId: 'codex',
    });
    expect(customAgent.policyProfile).toBe('balanced');
    expect(customAgent.maxTurns).toBe(10);

    const agentExport = CustomAgentExportBundleSchema.parse({
      schemaVersion: '1.0',
      exportedAt: new Date().toISOString(),
      agents: [customAgent],
    });
    expect(agentExport.agents).toHaveLength(1);

    const orchRun = CreateOrchestrationRunInputSchema.parse({
      title: 'Parallel Review',
      tasks: [
        { taskKey: 'lint', title: 'Lint code', prompt: 'Check style' },
        { taskKey: 'summary', title: 'Summarize', prompt: 'Combine results', dependsOn: ['lint'] },
      ],
    });
    expect(orchRun.maxConcurrency).toBe(2);
    expect(orchRun.parentPolicyProfile).toBe('balanced');

    expect(VaultCredentialRefSchema.safeParse('vault:github_token').success).toBe(true);
    expect(VaultCredentialRefSchema.safeParse('sk-1234567890abcdef123456').success).toBe(false);

    const mcp = CreateMcpServerInputSchema.parse({
      name: 'GitHub MCP',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      envRefs: { GITHUB_TOKEN: 'vault:github_token' },
      allowedTools: ['search_repositories'],
    });
    expect(mcp.enabled).toBe(true);
    expect(mcp.envRefs.GITHUB_TOKEN).toBe('vault:github_token');

    const sb = OsSandboxCapabilitiesSchema.parse({
      platform: 'darwin',
      supported: true,
      engine: 'macos-seatbelt',
      diagnostic: 'Available',
    });
    expect(sb.supported).toBe(true);

    const pt = CreatePairingTokenInputSchema.parse({});
    expect(pt.ttlSeconds).toBe(300);

    const pairIn = PairNodeInputSchema.parse({
      pairingToken: 'pair_abc',
      name: 'MacBook Pro Remote',
      platform: 'darwin',
    });
    expect(pairIn.role).toBe('client');

    const node = PairedNodeSchema.parse({
      id: 'nod_1',
      name: 'MacBook Pro Remote',
      platform: 'darwin',
      role: 'client',
      capabilities: ['streaming'],
      status: 'active',
      pairedAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      revokedAt: null,
    });
    expect(node.status).toBe('active');

    const wfIn = CreateWorkflowDefinitionInputSchema.parse({
      name: 'CI Gate Flow',
      steps: [
        {
          stepKey: 'test',
          name: 'Run Unit Tests',
          kind: 'quality_gate',
          command: 'node',
          args: ['-e', 'process.exit(0)'],
        },
        {
          stepKey: 'release',
          name: 'Release Package',
          kind: 'manual_approval',
          dependsOn: ['test'],
        },
      ],
    });
    expect(wfIn.triggers[0]?.kind).toBe('manual');
    expect(wfIn.steps[0]?.condition).toBe('on_success');
    expect(wfIn.steps[0]?.maxRetries).toBe(0);

    const trigIn = TriggerWorkflowRunInputSchema.parse({});
    expect(trigIn.triggerKind).toBe('manual');

    const wfRun = WorkflowRunSchema.parse({
      id: 'wfr_1',
      workflowId: 'wfl_1',
      projectId: 'prj_1',
      triggerKind: 'schedule',
      triggerKey: '15 10 * * *',
      deduplicationKey: 'sched:wfl_1:2026-12-09T10:15',
      status: 'running',
      workflowVersion: 1,
      steps: [
        {
          id: 'wfs_1',
          runId: 'wfr_1',
          stepKey: 'test',
          name: 'Run Unit Tests',
          kind: 'quality_gate',
          status: 'completed',
          attempt: 1,
          maxRetries: 0,
          exitCode: 0,
          output: 'ok',
          artifacts: [],
          error: null,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
        },
      ],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      finishedAt: null,
    });
    expect(wfRun.steps[0]?.status).toBe('completed');

    const telDefaults = TelemetryPreferencesSchema.parse({});
    expect(telDefaults.enabled).toBe(false);
    expect(telDefaults.crashReports).toBe(false);
    expect(telDefaults.updatedAt).toBeNull();

    const diag = DiagnosticsBundleSchema.parse({
      schemaVersion: '1.0',
      generatedAt: new Date().toISOString(),
      redacted: true,
      appVersion: '0.1.0',
      runtime: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        uptimeMs: 1200,
        pid: process.pid,
      },
      storage: {
        schemaVersion: 8,
        migrations: [
          { version: 1, name: '001_foundation', appliedAt: new Date().toISOString() },
        ],
        counts: {
          projects: 1,
          sessions: 2,
          workflows: 1,
          workflowRuns: 1,
          pairedNodes: 0,
          mcpServers: 0,
          skills: 0,
        },
      },
      sandbox: sb,
      agents: [{ runtimeId: 'codex', displayName: 'OpenAI Codex', status: 'ready' }],
      telemetry: telDefaults,
      recentAuditEntries: [],
    });
    expect(diag.redacted).toBe(true);
    expect(diag.telemetry.enabled).toBe(false);
  });
});
