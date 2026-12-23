import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import {
  AppendEventInputSchema,
  type ApplyOrchestrationTaskResponse,
  ApprovalDecisionInputSchema,
  ContextEntryKindSchema,
  CreateContextEntryInputSchema,
  CreateCustomAcpProviderInputSchema,
  CreateCustomAgentInputSchema,
  CreateGitPrInputSchema,
  CreateHandoffInputSchema,
  CreateMcpServerInputSchema,
  CreateMemoryEntryInputSchema,
  CreateNativeProviderInputSchema,
  CreateOrchestrationRunInputSchema,
  CreatePairingTokenInputSchema,
  CreateProjectInputSchema,
  CreatePtyInputSchema,
  CreateSessionInputSchema,
  CreateSubscriptionAccountInputSchema,
  CreateWorkflowDefinitionInputSchema,
  CreateWorktreeInputSchema,
  type CustomAcpProviderConfig,
  CustomAgentExportBundleSchema,
  DiagnosticsBundleSchema,
  type EventEnvelopeV1,
  ExternalSessionSourceSchema,
  FailoverConfigSchema,
  GenerateCommitMessageInputSchema,
  type GlobalUsageSummaryResponse,
  GitApplyHunkInputSchema,
  GitCommitInputSchema,
  GitPathsInputSchema,
  GitSwitchBranchInputSchema,
  HealthResponseSchema,
  ImportExternalSessionInputSchema,
  ImportGitHubContextInputSchema,
  McpToolCallInputSchema,
  MemoryExportBundleSchema,
  MemoryScopeSchema,
  NativeProviderIdSchema,
  type NativeProviderConfig,
  NodeHeartbeatInputSchema,
  type OrchestrationTaskDiffResponse,
  type PairedNode,
  PairNodeInputSchema,
  PtyResizeInputSchema,
  PtyWriteInputSchema,
  type RecoveredSession,
  RemoveWorktreeInputSchema,
  ResolveWorkflowApprovalInputSchema,
  SCHEMA_VERSION_V1,
  SapCodeProjectConfigSchema,
  SearchMemoryInputSchema,
  SendTurnInputSchema,
  SessionStatusSchema,
  SetVaultSecretInputSchema,
  SpawnSubAgentInputSchema,
  type SubscriptionAccountProfile,
  SubscriptionProviderKindSchema,
  TriggerWorkflowRunInputSchema,
  UpdateContextEntryInputSchema,
  UpdateCustomAcpProviderInputSchema,
  UpdateCustomAgentInputSchema,
  UpdateMcpServerInputSchema,
  UpdateMemoryEntryInputSchema,
  UpdateNativeProviderInputSchema,
  UpdateSessionInputSchema,
  UpdateSkillInputSchema,
  UpdateTelemetryPreferencesInputSchema,
  UpdateWorkflowDefinitionInputSchema,
  VaultKeySchema,
  type VaultStatus,
  WriteFileInputSchema,
} from '@sapcode/contracts';
import { AgentRegistry } from '@sapcode/agent-core';
import {
  AntigravityAcpAdapter,
  ClaudeCodeCliAdapter,
  CodexAppServerAdapter,
  NativeHttpModelAdapter,
  StrictAcpAdapter,
} from '@sapcode/agent-adapters';
import {
  applyHunkPatch,
  commitChanges,
  createHiddenCheckpoint,
  createPullRequest,
  createWorktree,
  discardFiles,
  formatGitHubDetailAsContext,
  getCommitLog,
  getGitDiff,
  getGitHubIssueOrPrDetail,
  getGitStatus,
  getPullRequestStatus,
  GitOperationError,
  listBranches,
  listGitHubIssuesAndPrs,
  listHiddenCheckpoints,
  listWorktrees,
  removeWorktree,
  restoreHiddenCheckpoint,
  stageFiles,
  switchBranch,
  synthesizeCommitMessage,
  synthesizePrDraft,
  unstageFiles,
} from '@sapcode/git';
import {
  assertPathWithinRoot,
  createDefaultVault,
  detectOsSandboxCapabilities,
  PathSecurityError,
  redactUnknown,
  VaultUnavailableError,
  type CredentialVault,
} from '@sapcode/security';
import { StorageClient } from '@sapcode/storage';
import {
  extractBearerToken,
  hashTokenSha256,
  isAllowedOrigin,
  PairingTokenManager,
  verifyBearerToken,
  WsTicketManager,
} from './auth.js';
import { CommandOutputHub } from './command-output-hub.js';
import {
  callMcpServerTool,
  McpManagerError,
  probeMcpServer,
  validateMcpServerConfig,
} from './mcp-manager.js';
import {
  createCrossAgentHandoff,
  createScopedMemoryEntry,
  exportProjectMemoryBundle,
  importProjectMemoryBundle,
  listScopedMemory,
  searchScopedMemory,
} from './memory-service.js';
import { Orchestrator, OrchestratorError } from './orchestrator.js';
import {
  createNativeProviderSyncOptions,
  loadNativeProviders,
  loadVaultKeyIndex,
  type NativeProviderSyncOptions,
  saveNativeProviders,
  saveVaultKeyIndex,
  syncNativeProvidersToRegistry,
} from './native-providers.js';
import {
  listExternalSessions,
  readExternalSessionTranscript,
  type ExternalSessionsScanOptions,
} from './external-sessions.js';
import {
  loadCustomAcpProviders,
  saveCustomAcpProviders,
  syncCustomAcpProvidersToRegistry,
} from './custom-acp-providers.js';
import {
  applyWorktreeSetup,
  loadProjectConfig,
  saveProjectConfig,
} from './project-config.js';
import {
  applyActiveAccountsToRegistry,
  loadSubscriptionAccounts,
  resolveAccountProfileHomeDir,
  saveSubscriptionAccounts,
} from './subscription-accounts.js';
import {
  FailoverManager,
  loadFailoverConfig,
  saveFailoverConfig,
} from './failover-manager.js';
import { PtyManager, PtyManagerError } from './pty-manager.js';
import { SessionRunner, SessionRunnerError } from './session-runner.js';
import { discoverProjectSkills } from './skills-manager.js';
import {
  loadSubAgentRuns,
  SubAgentError,
  SubAgentManager,
} from './subagent-manager.js';
import {
  validateWorkflowGraph,
  WorkflowEngine,
  WorkflowError,
} from './workflow-engine.js';
import {
  deleteWorkspaceEntry,
  listWorkspaceEntries,
  listWorkspaceFileIndex,
  readWorkspaceFile,
  renameWorkspaceEntry,
  searchWorkspaceText,
  WorkspaceFileError,
  writeWorkspaceFile,
} from './workspace-files.js';

export interface CoreServerOptions {
  readonly dbPath: string;
  readonly token?: string;
  readonly host?: string;
  readonly port?: number;
  readonly socketPath?: string;
  readonly allowedOrigins?: readonly string[];
  readonly version?: string;
  readonly agentRegistry?: AgentRegistry;
  readonly vault?: CredentialVault;
  readonly ptyHostBinaryPath?: string;
  readonly externalSessionsOptions?: ExternalSessionsScanOptions;
}

export interface CoreServerHandle {
  readonly app: FastifyInstance;
  readonly storage: StorageClient;
  readonly outputHub: CommandOutputHub;
  readonly agentRegistry: AgentRegistry;
  readonly ptyManager: PtyManager;
  readonly sessionRunner: SessionRunner;
  readonly orchestrator: Orchestrator;
  readonly workflowEngine: WorkflowEngine;
  readonly recoveredSessions: readonly RecoveredSession[];
  readonly token: string;
  readonly baseUrl: string;
  readonly wsBaseUrl: string;
  readonly socketPath?: string;
  readonly port?: number;
  close(): Promise<void>;
}

function createDefaultAgentRegistry(): AgentRegistry {
  const registry = new AgentRegistry();
  registry.register(new AntigravityAcpAdapter());
  registry.register(new CodexAppServerAdapter());
  registry.register(new ClaudeCodeCliAdapter());
  registry.register(
    new StrictAcpAdapter({
      runtimeId: 'cursor',
      displayName: 'Cursor Agent (ACP)',
      command: 'cursor-agent',
      args: ['--disable-auto-update', 'acp'],
      loginCommand: ['cursor-agent', 'login'],
      subscriptionSupported: true,
      source: 'builtin',
    }),
  );
  registry.register(
    new StrictAcpAdapter({
      runtimeId: 'gemini',
      displayName: 'Google Gemini CLI (ACP)',
      command: 'gemini',
      args: ['--acp'],
      loginCommand: ['gemini'],
      subscriptionSupported: true,
      source: 'builtin',
    }),
  );
  registry.register(
    new StrictAcpAdapter({
      runtimeId: 'opencode',
      displayName: 'OpenCode (ACP)',
      command: 'opencode',
      args: ['acp'],
      loginCommand: ['opencode', 'auth', 'login'],
      subscriptionSupported: true,
      source: 'builtin',
    }),
  );
  registry.register(
    new StrictAcpAdapter({
      runtimeId: 'kiro',
      displayName: 'Kiro CLI (ACP)',
      command: 'kiro-cli',
      args: ['acp'],
      loginCommand: ['kiro-cli', 'login'],
      subscriptionSupported: true,
      source: 'builtin',
    }),
  );
  registry.register(
    new StrictAcpAdapter({
      runtimeId: 'copilot',
      displayName: 'GitHub Copilot CLI (ACP)',
      command: 'copilot',
      args: ['--acp'],
      loginCommand: ['copilot', 'login'],
      subscriptionSupported: true,
      source: 'builtin',
    }),
  );
  return registry;
}

export async function startCoreServer(options: CoreServerOptions): Promise<CoreServerHandle> {
  const token = options.token ?? crypto.randomBytes(32).toString('hex');
  const version = options.version ?? '0.2.1';
  const startedAt = Date.now();
  const allowedOrigins = new Set(
    options.allowedOrigins ?? ['file://', 'app://sapcode', 'http://127.0.0.1:5173', 'http://localhost:5173'],
  );

  const storage = new StorageClient(options.dbPath);
  const recoveredSessions = await storage.recoverInterruptedSessions();
  const outputHub = new CommandOutputHub();
  const vault = options.vault ?? createDefaultVault();
  const agentRegistry = options.agentRegistry ?? createDefaultAgentRegistry();
  let subAgentManagerRef: SubAgentManager | undefined;
  const baseNativeSyncOptions = createNativeProviderSyncOptions(storage, vault);
  const nativeSyncOptions: NativeProviderSyncOptions = {
    ...baseNativeSyncOptions,
    subAgentBridge: {
      spawnSubAgent: async (input) => {
        if (!subAgentManagerRef) {
          throw new Error('SubAgentManager is not initialized');
        }
        const run = await subAgentManagerRef.spawn(
          input.parentSessionId,
          {
            prompt: input.prompt,
            ...(input.presetId === 'researcher' ||
            input.presetId === 'reviewer' ||
            input.presetId === 'security' ||
            input.presetId === 'tester'
              ? { presetId: input.presetId }
              : {}),
            ...(input.role !== undefined ? { role: input.role } : {}),
            ...(input.runtimeId !== undefined ? { runtimeId: input.runtimeId } : {}),
            ...(input.useIsolatedWorktree !== undefined
              ? { useIsolatedWorktree: input.useIsolatedWorktree }
              : {}),
          },
          { wait: true },
        );
        return {
          subAgentId: run.id,
          childSessionId: run.childSessionId,
          runtimeId: run.runtimeId,
          status: run.status,
          summary: run.summary ?? run.error ?? `Sub-agent ${run.status}`,
          ...(run.error !== undefined ? { error: run.error } : {}),
        };
      },
    },
  };
  const initialNativeProviders = await loadNativeProviders(storage);
  syncNativeProvidersToRegistry(initialNativeProviders, agentRegistry, vault, nativeSyncOptions);
  const initialCustomAcpProviders = await loadCustomAcpProviders(storage);
  syncCustomAcpProvidersToRegistry(initialCustomAcpProviders, agentRegistry);
  const initialSubscriptionAccounts = await loadSubscriptionAccounts(storage);
  applyActiveAccountsToRegistry(initialSubscriptionAccounts, agentRegistry);
  const initialFailoverConfig = await loadFailoverConfig(storage);
  const failoverManager = new FailoverManager(initialFailoverConfig);
  const ticketManager = new WsTicketManager();
  const pairingTokens = new PairingTokenManager();
  const requestPrincipals = new WeakMap<
    FastifyRequest,
    { readonly kind: 'owner' } | { readonly kind: 'node'; readonly node: PairedNode }
  >();
  const sessionSubscribers = new Map<string, Set<WebSocket>>();
  const ptyManager = new PtyManager({
    outputHub,
    ...(options.ptyHostBinaryPath !== undefined ? { binaryPath: options.ptyHostBinaryPath } : {}),
  });
  const sessionRunner = new SessionRunner({
    storage,
    agentRegistry,
    failoverManager,
    resolveActiveAccountId: async (runtimeId) => {
      const accounts = await loadSubscriptionAccounts(storage);
      return accounts.find((a) => a.provider === runtimeId && a.active)?.id;
    },
    onActivateAccount: async (accountId) => {
      const existing = await loadSubscriptionAccounts(storage);
      const target = existing.find((a) => a.id === accountId);
      if (!target) return;
      const now = new Date().toISOString();
      const next = existing.map((a) =>
        a.provider === target.provider
          ? { ...a, active: a.id === target.id, ...(a.id === target.id ? { updatedAt: now } : {}) }
          : a,
      );
      await saveSubscriptionAccounts(storage, next);
      applyActiveAccountsToRegistry(next, agentRegistry);
    },
    onEvent: (sessionId, event) => {
      broadcastSessionEvent(sessionSubscribers, sessionId, event);
    },
  });
  const orchestrator = new Orchestrator({
    storage,
    agentRegistry,
    sessionRunner,
  });
  const initialSubAgentRuns = await loadSubAgentRuns(storage);
  const subAgentManager = new SubAgentManager({
    storage,
    agentRegistry,
    sessionRunner,
    onParentEvent: (sessionId, event) => {
      broadcastSessionEvent(sessionSubscribers, sessionId, event);
    },
    initialRuns: initialSubAgentRuns,
  });
  subAgentManagerRef = subAgentManager;
  const workflowEngine = new WorkflowEngine({
    storage,
    sessionRunner,
    agentRegistry,
  });

  const app = Fastify({ logger: false });
  await app.register(websocket);

  function isOwnerOnlyPath(method: string, urlPath: string): boolean {
    if (urlPath === '/v1/nodes/pairing-token') return true;
    if (urlPath === '/v1/nodes' && method === 'GET') return true;
    if (/^\/v1\/nodes\/[^/]+\/revoke$/u.test(urlPath)) return true;
    if (urlPath === '/v1/emergency-stop') return true;
    if (urlPath === '/v1/pty' || urlPath.startsWith('/v1/pty/')) return true;
    if (urlPath === '/v1/system/diagnostics') return true;
    if (urlPath === '/v1/system/telemetry' && method !== 'GET') return true;
    if (urlPath === '/v1/vault/secrets' || urlPath.startsWith('/v1/vault/secrets/')) return true;
    if (urlPath === '/v1/providers/native' || urlPath.startsWith('/v1/providers/native/')) return true;
    if (urlPath === '/v1/providers/acp' || urlPath.startsWith('/v1/providers/acp/')) return true;
    if (/^\/v1\/agents\/[^/]+\/login$/u.test(urlPath)) return true;
    if (urlPath === '/v1/external-sessions' || urlPath.startsWith('/v1/external-sessions/')) return true;
    if (/^\/v1\/projects\/[^/]+\/sessions\/import-external$/u.test(urlPath)) return true;
    if (/^\/v1\/projects\/[^/]+\/git\/pr$/u.test(urlPath) && method === 'POST') return true;
    if (/^\/v1\/projects\/[^/]+\/config$/u.test(urlPath) && method === 'PUT') return true;
    if (urlPath === '/v1/accounts' || urlPath.startsWith('/v1/accounts/')) return true;
    if (urlPath === '/v1/failover' || urlPath.startsWith('/v1/failover/')) return true;
    if (/^\/v1\/orchestrations\/[^/]+\/tasks\/[^/]+\/apply$/u.test(urlPath) && method === 'POST') {
      return true;
    }
    return false;
  }

  app.addHook('onRequest', async (request, reply) => {
    if (!isAllowedOrigin(request.headers.origin, allowedOrigins)) {
      return reply.code(403).send({ error: 'ORIGIN_FORBIDDEN' });
    }
    const urlPath = request.url.split('?')[0] ?? '';
    if (urlPath === '/v1/events/ws' || /^\/v1\/pty\/[^/]+\/ws$/u.test(urlPath)) {
      // WebSocket routes authenticate via single-use ticket during handler check
      return;
    }
    if (urlPath === '/v1/nodes/pair' && request.method === 'POST') {
      // Pairing consumes a single-use cryptographic pairingToken inside the handler
      return;
    }

    if (verifyBearerToken(request.headers.authorization, token)) {
      requestPrincipals.set(request, { kind: 'owner' });
      return;
    }

    const rawBearer = extractBearerToken(request.headers.authorization);
    if (rawBearer) {
      const node = await storage.findActiveNodeByTokenHash(hashTokenSha256(rawBearer));
      if (node) {
        if (isOwnerOnlyPath(request.method, urlPath)) {
          return reply.code(403).send({ error: 'OWNER_ONLY' });
        }
        requestPrincipals.set(request, { kind: 'node', node });
        void storage.touchPairedNode(node.id).catch(() => undefined);
        return;
      }
    }

    return reply.code(401).send({ error: 'UNAUTHORIZED' });
  });

  app.get('/v1/health', async () => {
    return HealthResponseSchema.parse({
      ok: true,
      service: 'sapcode-core',
      version,
      pid: process.pid,
      uptimeMs: Date.now() - startedAt,
    });
  });

  app.get('/v1/system/telemetry', async () => {
    return storage.getTelemetryPreferences();
  });

  app.patch('/v1/system/telemetry', async (request, reply) => {
    const parsed = UpdateTelemetryPreferencesInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    const updated = await storage.updateTelemetryPreferences(parsed.data);
    await storage.recordAudit({
      actor: 'local-owner',
      action: 'telemetry.updated',
      target: 'system_settings:telemetry',
      decision: updated.enabled ? 'enabled' : 'disabled',
      correlationId: crypto.randomUUID(),
    });
    return updated;
  });

  app.get('/v1/system/diagnostics', async () => {
    const [storageDiag, telemetry, descriptors] = await Promise.all([
      storage.getStorageDiagnostics(),
      storage.getTelemetryPreferences(),
      agentRegistry.listDescriptors(),
    ]);
    const rawBundle = {
      schemaVersion: '1.0' as const,
      generatedAt: new Date().toISOString(),
      redacted: true as const,
      appVersion: version,
      runtime: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        uptimeMs: Math.max(0, Date.now() - startedAt),
        pid: process.pid,
      },
      storage: storageDiag.storage,
      sandbox: detectOsSandboxCapabilities(),
      agents: descriptors.map((d) => ({
        runtimeId: d.runtimeId,
        displayName: d.displayName,
        status: d.health.status,
        ...(d.health.version !== undefined ? { version: d.health.version } : {}),
      })),
      telemetry,
      recentAuditEntries: storageDiag.recentAuditEntries,
    };
    return DiagnosticsBundleSchema.parse(redactUnknown(rawBundle));
  });

  app.post('/v1/auth/ws-ticket', async (request) => {
    const principal = requestPrincipals.get(request);
    const principalId = principal?.kind === 'node' ? principal.node.id : 'local-owner';
    return ticketManager.issue(Date.now(), principalId);
  });

  app.post('/v1/nodes/pairing-token', async (request, reply) => {
    const parsed = CreatePairingTokenInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    const issued = pairingTokens.issue(parsed.data.ttlSeconds, parsed.data.label);
    await storage.recordAudit({
      actor: 'local-owner',
      action: 'node.pairing_token.issue',
      target: parsed.data.label ?? 'default',
      decision: 'allow',
      correlationId: request.id,
    });
    return reply.code(201).send(issued);
  });

  app.post('/v1/nodes/pair', async (request, reply) => {
    const parsed = PairNodeInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    const consumed = pairingTokens.consume(parsed.data.pairingToken);
    if (!consumed.ok) {
      return reply.code(401).send({
        error: 'INVALID_PAIRING_TOKEN',
        message: 'Pairing token is invalid, expired, or already used',
      });
    }
    const nodeToken = `sapnode_${crypto.randomBytes(32).toString('hex')}`;
    const node = await storage.createPairedNode({
      name: parsed.data.name,
      platform: parsed.data.platform,
      role: parsed.data.role,
      capabilities: parsed.data.capabilities,
      tokenSha256: hashTokenSha256(nodeToken),
    });
    await storage.recordAudit({
      actor: node.id,
      action: 'node.pair',
      target: node.name,
      decision: 'allow',
      correlationId: request.id,
    });
    return reply.code(201).send({ node, nodeToken });
  });

  app.get('/v1/nodes', async () => {
    return storage.listPairedNodes();
  });

  app.post('/v1/nodes/heartbeat', async (request, reply) => {
    const principal = requestPrincipals.get(request);
    if (!principal || principal.kind !== 'node') {
      return reply.code(400).send({ error: 'NODE_AUTH_REQUIRED' });
    }
    const parsed = NodeHeartbeatInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    const updated = await storage.touchPairedNode(principal.node.id, parsed.data.capabilities);
    if (!updated) {
      return reply.code(401).send({ error: 'UNAUTHORIZED' });
    }
    return updated;
  });

  app.post<{ Params: { nodeId: string } }>(
    '/v1/nodes/:nodeId/revoke',
    async (request, reply) => {
      const revoked = await storage.revokePairedNode(request.params.nodeId);
      if (!revoked) {
        return reply.code(404).send({ error: 'NODE_NOT_FOUND' });
      }
      ticketManager.revokePrincipal(revoked.id);
      for (const subs of sessionSubscribers.values()) {
        for (const ws of Array.from(subs)) {
          const tagged = ws as WebSocket & { __sapcodePrincipalId?: string };
          if (tagged.__sapcodePrincipalId === revoked.id) {
            ws.close(4403, 'NODE_REVOKED');
            subs.delete(ws);
          }
        }
      }
      await storage.recordAudit({
        actor: 'local-owner',
        action: 'node.revoke',
        target: revoked.id,
        decision: 'allow',
        correlationId: request.id,
      });
      return revoked;
    },
  );

  app.get<{ Querystring: { refresh?: string } }>('/v1/agents', async (request) => {
    const forceRefresh = request.query.refresh === '1' || request.query.refresh === 'true';
    return agentRegistry.listDescriptors(forceRefresh);
  });

  app.get<{ Params: { runtimeId: string } }>(
    '/v1/agents/:runtimeId/models',
    async (request, reply) => {
      const adapter = agentRegistry.get(request.params.runtimeId);
      if (!adapter) {
        return reply.code(404).send({ error: 'AGENT_NOT_FOUND' });
      }
      const models = adapter.listModelOptions ? await adapter.listModelOptions() : [];
      return { runtimeId: adapter.runtimeId, models };
    },
  );

  app.get<{ Params: { runtimeId: string } }>(
    '/v1/agents/:runtimeId/usage',
    async (request, reply) => {
      const adapter = agentRegistry.get(request.params.runtimeId);
      if (!adapter) {
        return reply.code(404).send({ error: 'AGENT_NOT_FOUND' });
      }
      const windows = adapter.readUsageLimits ? await adapter.readUsageLimits() : [];
      return { runtimeId: adapter.runtimeId, windows };
    },
  );

  app.post<{ Params: { runtimeId: string } }>(
    '/v1/agents/:runtimeId/login',
    async (request, reply) => {
      const adapter = agentRegistry.get(request.params.runtimeId);
      if (!adapter) {
        return reply.code(404).send({ error: 'AGENT_NOT_FOUND' });
      }
      if (!adapter.startLogin) {
        return reply.code(400).send({
          error: 'LOGIN_UNSUPPORTED',
          message: `${adapter.displayName} does not expose an interactive subscription login flow.`,
        });
      }
      const flow = await adapter.startLogin();
      await storage.recordAudit({
        actor: 'local-owner',
        action: 'agent.login.start',
        target: adapter.runtimeId,
        decision: 'allow',
        correlationId: request.id,
      });
      return flow;
    },
  );

  app.get('/v1/providers/acp', async () => {
    return loadCustomAcpProviders(storage);
  });

  app.post('/v1/providers/acp', async (request, reply) => {
    const parsed = CreateCustomAcpProviderInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    const existingList = await loadCustomAcpProviders(storage);
    const existingAdapter = agentRegistry.get(parsed.data.id);
    if (
      (existingAdapter !== undefined && existingAdapter.source !== 'custom-acp') ||
      existingList.some((p) => p.id === parsed.data.id)
    ) {
      return reply.code(409).send({
        error: 'PROVIDER_EXISTS',
        message: `Provider or runtime ID "${parsed.data.id}" already exists`,
      });
    }
    const now = new Date().toISOString();
    const created: CustomAcpProviderConfig = {
      id: parsed.data.id,
      displayName: parsed.data.displayName,
      command: parsed.data.command,
      args: parsed.data.args ?? ['acp'],
      healthArgs: parsed.data.healthArgs ?? ['--version'],
      ...(parsed.data.loginCommand !== undefined ? { loginCommand: parsed.data.loginCommand } : {}),
      enabled: parsed.data.enabled ?? true,
      createdAt: now,
      updatedAt: now,
    };
    const nextList = [...existingList, created];
    await saveCustomAcpProviders(storage, nextList);
    syncCustomAcpProvidersToRegistry(nextList, agentRegistry);
    await storage.recordAudit({
      actor: 'local-owner',
      action: 'provider.acp.create',
      target: created.id,
      decision: 'allow',
      correlationId: request.id,
    });
    return reply.code(201).send(created);
  });

  app.patch<{ Params: { providerId: string } }>(
    '/v1/providers/acp/:providerId',
    async (request, reply) => {
      const idCheck = NativeProviderIdSchema.safeParse(request.params.providerId);
      if (!idCheck.success) {
        return reply.code(400).send({ error: 'INVALID_PROVIDER_ID' });
      }
      const parsed = UpdateCustomAcpProviderInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      const existingList = await loadCustomAcpProviders(storage);
      const index = existingList.findIndex((p) => p.id === idCheck.data);
      const current = existingList[index];
      if (index === -1 || !current) {
        return reply.code(404).send({ error: 'PROVIDER_NOT_FOUND' });
      }
      const { loginCommand, ...rest } = parsed.data;
      const updated: CustomAcpProviderConfig = {
        ...current,
        ...(rest.displayName !== undefined ? { displayName: rest.displayName } : {}),
        ...(rest.command !== undefined ? { command: rest.command } : {}),
        ...(rest.args !== undefined ? { args: rest.args } : {}),
        ...(rest.healthArgs !== undefined ? { healthArgs: rest.healthArgs } : {}),
        ...(rest.enabled !== undefined ? { enabled: rest.enabled } : {}),
        ...(loginCommand === null
          ? {}
          : loginCommand !== undefined
            ? { loginCommand }
            : current.loginCommand !== undefined
              ? { loginCommand: current.loginCommand }
              : {}),
        updatedAt: new Date().toISOString(),
      };
      if (loginCommand === null) {
        delete (updated as { loginCommand?: readonly string[] }).loginCommand;
      }
      const nextList = existingList.map((p, i) => (i === index ? updated : p));
      await saveCustomAcpProviders(storage, nextList);
      syncCustomAcpProvidersToRegistry(nextList, agentRegistry);
      await storage.recordAudit({
        actor: 'local-owner',
        action: 'provider.acp.update',
        target: updated.id,
        decision: 'allow',
        correlationId: request.id,
      });
      return updated;
    },
  );

  app.delete<{ Params: { providerId: string } }>(
    '/v1/providers/acp/:providerId',
    async (request, reply) => {
      const idCheck = NativeProviderIdSchema.safeParse(request.params.providerId);
      if (!idCheck.success) {
        return reply.code(400).send({ error: 'INVALID_PROVIDER_ID' });
      }
      const existingList = await loadCustomAcpProviders(storage);
      const nextList = existingList.filter((p) => p.id !== idCheck.data);
      if (nextList.length === existingList.length) {
        return reply.code(404).send({ error: 'PROVIDER_NOT_FOUND' });
      }
      await saveCustomAcpProviders(storage, nextList);
      syncCustomAcpProvidersToRegistry(nextList, agentRegistry);
      await storage.recordAudit({
        actor: 'local-owner',
        action: 'provider.acp.delete',
        target: idCheck.data,
        decision: 'allow',
        correlationId: request.id,
      });
      return { ok: true };
    },
  );

  app.get('/v1/providers/native', async () => {
    return loadNativeProviders(storage);
  });

  app.post('/v1/providers/native', async (request, reply) => {
    const parsed = CreateNativeProviderInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    const existingList = await loadNativeProviders(storage);
    const existingAdapter = agentRegistry.get(parsed.data.id);
    const isBuiltInNonNative =
      existingAdapter !== undefined &&
      existingAdapter.protocol !== 'openai-compatible' &&
      existingAdapter.protocol !== 'anthropic-api';
    if (isBuiltInNonNative || existingList.some((p) => p.id === parsed.data.id)) {
      return reply.code(409).send({
        error: 'PROVIDER_EXISTS',
        message: `Provider or runtime ID "${parsed.data.id}" already exists`,
      });
    }

    const now = new Date().toISOString();
    const created: NativeProviderConfig = {
      id: parsed.data.id,
      displayName: parsed.data.displayName,
      kind: parsed.data.kind,
      baseUrl: parsed.data.baseUrl,
      defaultModel: parsed.data.defaultModel,
      ...(parsed.data.apiKeyRef !== undefined ? { apiKeyRef: parsed.data.apiKeyRef } : {}),
      enabled: parsed.data.enabled ?? true,
      timeoutMs: parsed.data.timeoutMs ?? 60_000,
      createdAt: now,
      updatedAt: now,
    };
    const nextList = [...existingList, created];
    await saveNativeProviders(storage, nextList);
    syncNativeProvidersToRegistry(nextList, agentRegistry, vault, nativeSyncOptions);
    await storage.recordAudit({
      actor: 'local-owner',
      action: 'provider.native.create',
      target: created.id,
      decision: 'allow',
      correlationId: request.id,
    });
    return reply.code(201).send(created);
  });

  app.patch<{ Params: { providerId: string } }>(
    '/v1/providers/native/:providerId',
    async (request, reply) => {
      const idCheck = NativeProviderIdSchema.safeParse(request.params.providerId);
      if (!idCheck.success) {
        return reply.code(400).send({ error: 'INVALID_PROVIDER_ID' });
      }
      const parsed = UpdateNativeProviderInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }

      const existingList = await loadNativeProviders(storage);
      const index = existingList.findIndex((p) => p.id === idCheck.data);
      if (index === -1) {
        return reply.code(404).send({ error: 'PROVIDER_NOT_FOUND' });
      }
      const current = existingList[index];
      if (!current) {
        return reply.code(404).send({ error: 'PROVIDER_NOT_FOUND' });
      }

      const nextApiKeyRef =
        parsed.data.apiKeyRef === null
          ? undefined
          : parsed.data.apiKeyRef !== undefined
            ? parsed.data.apiKeyRef
            : current.apiKeyRef;

      const updated: NativeProviderConfig = {
        id: current.id,
        displayName: parsed.data.displayName ?? current.displayName,
        kind: current.kind,
        baseUrl: parsed.data.baseUrl ?? current.baseUrl,
        defaultModel: parsed.data.defaultModel ?? current.defaultModel,
        ...(nextApiKeyRef !== undefined ? { apiKeyRef: nextApiKeyRef } : {}),
        enabled: parsed.data.enabled ?? current.enabled,
        timeoutMs: parsed.data.timeoutMs ?? current.timeoutMs,
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString(),
      };

      const nextList = [...existingList];
      nextList[index] = updated;
      await saveNativeProviders(storage, nextList);
      syncNativeProvidersToRegistry(nextList, agentRegistry, vault, nativeSyncOptions);
      await storage.recordAudit({
        actor: 'local-owner',
        action: 'provider.native.update',
        target: updated.id,
        decision: 'allow',
        correlationId: request.id,
      });
      return updated;
    },
  );

  app.delete<{ Params: { providerId: string } }>(
    '/v1/providers/native/:providerId',
    async (request, reply) => {
      const idCheck = NativeProviderIdSchema.safeParse(request.params.providerId);
      if (!idCheck.success) {
        return reply.code(400).send({ error: 'INVALID_PROVIDER_ID' });
      }
      const existingList = await loadNativeProviders(storage);
      const nextList = existingList.filter((p) => p.id !== idCheck.data);
      if (nextList.length === existingList.length) {
        return reply.code(404).send({ error: 'PROVIDER_NOT_FOUND' });
      }
      await saveNativeProviders(storage, nextList);
      syncNativeProvidersToRegistry(nextList, agentRegistry, vault, nativeSyncOptions);
      await storage.recordAudit({
        actor: 'local-owner',
        action: 'provider.native.delete',
        target: idCheck.data,
        decision: 'allow',
        correlationId: request.id,
      });
      return { ok: true };
    },
  );

  app.get<{ Params: { providerId: string } }>(
    '/v1/providers/native/:providerId/models',
    async (request, reply) => {
      const idCheck = NativeProviderIdSchema.safeParse(request.params.providerId);
      if (!idCheck.success) {
        return reply.code(400).send({ error: 'INVALID_PROVIDER_ID' });
      }
      const adapter = agentRegistry.get(idCheck.data);
      if (!adapter || !(adapter instanceof NativeHttpModelAdapter)) {
        return reply.code(404).send({ error: 'PROVIDER_NOT_FOUND' });
      }
      try {
        const models = await adapter.listModels();
        return { providerId: idCheck.data, models };
      } catch (err) {
        return reply.code(502).send({
          error: 'MODEL_FETCH_FAILED',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.get('/v1/accounts', async () => {
    return loadSubscriptionAccounts(storage);
  });

  app.post('/v1/accounts', async (request, reply) => {
    const parsed = CreateSubscriptionAccountInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    const existing = await loadSubscriptionAccounts(storage);
    if (existing.some((a) => a.id === parsed.data.id)) {
      return reply.code(409).send({
        error: 'ACCOUNT_EXISTS',
        message: `Account profile ID "${parsed.data.id}" already exists`,
      });
    }
    const now = new Date().toISOString();
    const homeDir = resolveAccountProfileHomeDir(options.dbPath, parsed.data.provider, parsed.data.id);
    const created: SubscriptionAccountProfile = {
      id: parsed.data.id,
      provider: parsed.data.provider,
      label: parsed.data.label,
      homeDir,
      active: false,
      createdAt: now,
      updatedAt: now,
    };
    const next = [...existing, created];
    await saveSubscriptionAccounts(storage, next);
    await storage.recordAudit({
      actor: 'local-owner',
      action: 'account.profile.create',
      target: `${created.provider}:${created.id}`,
      decision: 'allow',
      correlationId: request.id,
    });
    return reply.code(201).send(created);
  });

  app.post<{ Params: { accountId: string } }>(
    '/v1/accounts/:accountId/activate',
    async (request, reply) => {
      const existing = await loadSubscriptionAccounts(storage);
      const target = existing.find((a) => a.id === request.params.accountId);
      if (!target) {
        return reply.code(404).send({ error: 'ACCOUNT_NOT_FOUND' });
      }
      const now = new Date().toISOString();
      const next = existing.map((a) =>
        a.provider === target.provider
          ? { ...a, active: a.id === target.id, ...(a.id === target.id ? { updatedAt: now } : {}) }
          : a,
      );
      await saveSubscriptionAccounts(storage, next);
      applyActiveAccountsToRegistry(next, agentRegistry);
      await storage.recordAudit({
        actor: 'local-owner',
        action: 'account.profile.activate',
        target: `${target.provider}:${target.id}`,
        decision: 'allow',
        correlationId: request.id,
      });
      return next.find((a) => a.id === target.id);
    },
  );

  app.post<{ Params: { provider: string } }>(
    '/v1/accounts/default/:provider/activate',
    async (request, reply) => {
      const parsed = SubscriptionProviderKindSchema.safeParse(request.params.provider);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_PROVIDER' });
      }
      const existing = await loadSubscriptionAccounts(storage);
      const next = existing.map((a) =>
        a.provider === parsed.data ? { ...a, active: false } : a,
      );
      await saveSubscriptionAccounts(storage, next);
      applyActiveAccountsToRegistry(next, agentRegistry);
      await storage.recordAudit({
        actor: 'local-owner',
        action: 'account.profile.reset_default',
        target: parsed.data,
        decision: 'allow',
        correlationId: request.id,
      });
      return { ok: true, provider: parsed.data };
    },
  );

  app.delete<{ Params: { accountId: string } }>(
    '/v1/accounts/:accountId',
    async (request, reply) => {
      const existing = await loadSubscriptionAccounts(storage);
      const target = existing.find((a) => a.id === request.params.accountId);
      if (!target) {
        return reply.code(404).send({ error: 'ACCOUNT_NOT_FOUND' });
      }
      const next = existing.filter((a) => a.id !== target.id);
      await saveSubscriptionAccounts(storage, next);
      applyActiveAccountsToRegistry(next, agentRegistry);
      await storage.recordAudit({
        actor: 'local-owner',
        action: 'account.profile.delete',
        target: `${target.provider}:${target.id}`,
        decision: 'allow',
        correlationId: request.id,
      });
      return { ok: true };
    },
  );

  app.get('/v1/failover/status', async () => {
    return failoverManager.getStatus();
  });

  app.put('/v1/failover/config', async (request, reply) => {
    const parsed = FailoverConfigSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    const saved = await saveFailoverConfig(storage, parsed.data);
    failoverManager.updateConfig(saved);
    await storage.recordAudit({
      actor: 'local-owner',
      action: 'failover.config.save',
      target: `enabled=${saved.enabled};chain=${saved.chain.length}`,
      decision: 'allow',
      correlationId: request.id,
    });
    return failoverManager.getStatus();
  });

  app.post('/v1/failover/cooldowns/reset', async (request) => {
    const rawBody = request.body as { readonly key?: unknown } | undefined;
    const key = typeof rawBody?.key === 'string' && rawBody.key.trim() ? rawBody.key.trim() : undefined;
    failoverManager.clearCooldowns(key);
    await storage.recordAudit({
      actor: 'local-owner',
      action: 'failover.cooldowns.reset',
      target: key ?? 'all',
      decision: 'allow',
      correlationId: request.id,
    });
    return failoverManager.getStatus();
  });

  app.get('/v1/usage/summary', async (): Promise<GlobalUsageSummaryResponse> => {
    const projects = await storage.listProjects();
    let totalSessions = 0;
    let totalTurns = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;

    const byRuntimeMap = new Map<
      string,
      {
        readonly sessionIds: Set<string>;
        turns: number;
        inputTokens: number;
        outputTokens: number;
        latencySum: number;
        latencyCount: number;
      }
    >();
    const byProject: GlobalUsageSummaryResponse['byProject'] = [];

    for (const proj of projects) {
      const sessions = await storage.listSessions(proj.id);
      let projTurns = 0;
      let projIn = 0;
      let projOut = 0;

      for (const sess of sessions) {
        totalSessions += 1;
        let rtBucket = byRuntimeMap.get(sess.runtimeId);
        if (!rtBucket) {
          rtBucket = {
            sessionIds: new Set<string>(),
            turns: 0,
            inputTokens: 0,
            outputTokens: 0,
            latencySum: 0,
            latencyCount: 0,
          };
          byRuntimeMap.set(sess.runtimeId, rtBucket);
        }
        rtBucket.sessionIds.add(sess.id);

        let afterSeq = 0;
        while (true) {
          const batch = await storage.listEventsAfter(sess.id, afterSeq, 500);
          if (batch.length === 0) break;
          for (const ev of batch) {
            afterSeq = Math.max(afterSeq, ev.seq);
            if (ev.type === 'message.completed' && ev.payload.role !== 'user') {
              const turnRuntimeId =
                typeof ev.payload.runtimeId === 'string' && ev.payload.runtimeId.trim().length > 0
                  ? ev.payload.runtimeId
                  : sess.runtimeId;
              let turnRtBucket = byRuntimeMap.get(turnRuntimeId);
              if (!turnRtBucket) {
                turnRtBucket = {
                  sessionIds: new Set<string>(),
                  turns: 0,
                  inputTokens: 0,
                  outputTokens: 0,
                  latencySum: 0,
                  latencyCount: 0,
                };
                byRuntimeMap.set(turnRuntimeId, turnRtBucket);
              }
              turnRtBucket.sessionIds.add(sess.id);

              projTurns += 1;
              totalTurns += 1;
              turnRtBucket.turns += 1;
              const rawUsage = ev.payload.usage;
              if (rawUsage && typeof rawUsage === 'object' && !Array.isArray(rawUsage)) {
                const u = rawUsage as Record<string, unknown>;
                const inTok =
                  typeof u.inputTokens === 'number' && Number.isFinite(u.inputTokens) && u.inputTokens > 0
                    ? Math.trunc(u.inputTokens)
                    : 0;
                const outTok =
                  typeof u.outputTokens === 'number' && Number.isFinite(u.outputTokens) && u.outputTokens > 0
                    ? Math.trunc(u.outputTokens)
                    : 0;
                const latMs =
                  typeof u.latencyMs === 'number' && Number.isFinite(u.latencyMs) && u.latencyMs >= 0
                    ? u.latencyMs
                    : undefined;
                projIn += inTok;
                projOut += outTok;
                totalInputTokens += inTok;
                totalOutputTokens += outTok;
                turnRtBucket.inputTokens += inTok;
                turnRtBucket.outputTokens += outTok;
                if (latMs !== undefined) {
                  turnRtBucket.latencySum += latMs;
                  turnRtBucket.latencyCount += 1;
                }
              }
            }
          }
          if (batch.length < 500) break;
        }
      }

      byProject.push({
        projectId: proj.id,
        projectName: proj.name,
        sessions: sessions.length,
        turns: projTurns,
        inputTokens: projIn,
        outputTokens: projOut,
      });
    }

    const byRuntime = Array.from(byRuntimeMap.entries())
      .map(([runtimeId, b]) => ({
        runtimeId,
        sessions: b.sessionIds.size,
        turns: b.turns,
        inputTokens: b.inputTokens,
        outputTokens: b.outputTokens,
        avgLatencyMs: b.latencyCount > 0 ? Math.round(b.latencySum / b.latencyCount) : 0,
      }))
      .sort((a, b) => b.turns - a.turns || a.runtimeId.localeCompare(b.runtimeId));

    return {
      totalSessions,
      totalTurns,
      totalInputTokens,
      totalOutputTokens,
      byRuntime,
      byProject,
    };
  });

  app.get('/v1/vault/secrets', async (): Promise<VaultStatus> => {
    const keys = await loadVaultKeyIndex(storage);
    return {
      backendName: vault.backendName,
      available: vault.backendName !== 'unavailable-fail-closed',
      keys,
      ...(vault.diagnostic !== undefined ? { diagnostic: vault.diagnostic } : {}),
    };
  });

  app.put('/v1/vault/secrets', async (request, reply) => {
    const parsed = SetVaultSecretInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    try {
      await vault.setSecret(parsed.data.key, parsed.data.secret);
    } catch (err) {
      if (err instanceof VaultUnavailableError) {
        return reply.code(503).send({ error: err.code, message: err.message });
      }
      throw err;
    }
    const currentKeys = await loadVaultKeyIndex(storage);
    await saveVaultKeyIndex(storage, [...currentKeys, parsed.data.key]);
    await storage.recordAudit({
      actor: 'local-owner',
      action: 'vault.secret.set',
      target: `vault:${parsed.data.key}`,
      decision: 'allow',
      correlationId: request.id,
    });
    return {
      ok: true,
      ref: `vault:${parsed.data.key}`,
      backendName: vault.backendName,
    };
  });

  app.delete<{ Params: { key: string } }>('/v1/vault/secrets/:key', async (request, reply) => {
    const keyCheck = VaultKeySchema.safeParse(request.params.key);
    if (!keyCheck.success) {
      return reply.code(400).send({ error: 'INVALID_VAULT_KEY' });
    }
    let deleted = false;
    try {
      deleted = await vault.deleteSecret(keyCheck.data);
    } catch (err) {
      if (err instanceof VaultUnavailableError) {
        return reply.code(503).send({ error: err.code, message: err.message });
      }
      throw err;
    }
    const currentKeys = await loadVaultKeyIndex(storage);
    await saveVaultKeyIndex(
      storage,
      currentKeys.filter((k) => k !== keyCheck.data),
    );
    await storage.recordAudit({
      actor: 'local-owner',
      action: 'vault.secret.delete',
      target: `vault:${keyCheck.data}`,
      decision: 'allow',
      correlationId: request.id,
    });
    return { ok: true, deleted };
  });

  app.get('/v1/projects', async () => {
    return storage.listProjects();
  });

  app.post('/v1/projects', async (request, reply) => {
    const parsed = CreateProjectInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    try {
      const canonicalRoot = assertPathWithinRoot(parsed.data.rootPath, '.', { allowGitMetadata: true });
      const project = await storage.createProject({
        name: parsed.data.name,
        rootPath: canonicalRoot,
      });
      await storage.recordAudit({
        actor: 'local-owner',
        action: 'project.create',
        target: canonicalRoot,
        decision: 'allow',
        correlationId: request.id,
      });
      return reply.code(201).send(project);
    } catch (err) {
      if (err instanceof PathSecurityError) {
        return reply.code(400).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.get<{ Params: { projectId: string } }>('/v1/projects/:projectId/sessions', async (request) => {
    return storage.listSessions(request.params.projectId);
  });

  app.get<{ Querystring: { source?: string; limit?: string } }>(
    '/v1/external-sessions',
    async (request, reply) => {
      let source: 'codex' | 'claude' | undefined;
      if (request.query.source !== undefined) {
        const parsed = ExternalSessionSourceSchema.safeParse(request.query.source);
        if (!parsed.success) {
          return reply.code(400).send({ error: 'INVALID_SOURCE' });
        }
        source = parsed.data;
      }
      const rawLimit = Number(request.query.limit ?? '40');
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, rawLimit) : 40;
      return listExternalSessions({
        ...(options.externalSessionsOptions ?? {}),
        ...(source !== undefined ? { source } : {}),
        limit,
      });
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/sessions/import-external',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });

      const parsed = ImportExternalSessionInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }

      const transcript = await readExternalSessionTranscript(
        parsed.data.source,
        parsed.data.externalId,
        options.externalSessionsOptions,
      );
      if (!transcript) {
        return reply.code(404).send({ error: 'EXTERNAL_SESSION_NOT_FOUND' });
      }

      const runtimeId = parsed.data.targetRuntimeId ?? parsed.data.source;
      const created = await storage.createSession(project.id, {
        title: parsed.data.title ?? `${parsed.data.source}: ${transcript.summary.title}`,
        runtimeId,
        policyProfile: 'balanced',
        isolationTier: 'protocol_gated',
      });

      const capped = transcript.messages.slice(-200);
      const corrId = `cor_import_${created.id}`;
      const runId = `run_import_${created.id}`;
      for (const msg of capped) {
        await storage.appendEventWithOutbox(created.id, {
          correlationId: corrId,
          runId,
          type: 'message.completed',
          payload: {
            role: msg.role,
            text: msg.text,
            importedFrom: parsed.data.source,
            externalId: parsed.data.externalId,
          },
        });
      }
      await storage.appendEventWithOutbox(
        created.id,
        {
          correlationId: corrId,
          runId,
          type: 'session.status',
          payload: {
            status: 'paused',
            importedFrom: parsed.data.source,
            externalId: parsed.data.externalId,
          },
        },
        { nextStatus: 'paused' },
      );

      const hydrated = (await storage.getSession(created.id)) ?? created;
      await storage.recordAudit({
        actor: 'local-owner',
        action: 'session.import_external',
        target: `${parsed.data.source}:${parsed.data.externalId}->${created.id}`,
        decision: 'allow',
        correlationId: request.id,
      });

      return reply.code(201).send({
        session: hydrated,
        importedMessages: capped.length,
        source: parsed.data.source,
        externalId: parsed.data.externalId,
      });
    },
  );

  app.delete<{ Params: { projectId: string } }>('/v1/projects/:projectId', async (request, reply) => {
    const deleted = await storage.deleteProject(request.params.projectId);
    if (!deleted) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
    return { ok: true };
  });

  app.patch<{ Params: { sessionId: string } }>('/v1/sessions/:sessionId', async (request, reply) => {
    const parsed = UpdateSessionInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    const updated = await storage.updateSession(request.params.sessionId, parsed.data);
    if (!updated) return reply.code(404).send({ error: 'SESSION_NOT_FOUND' });
    return updated;
  });

  app.delete<{ Params: { sessionId: string } }>('/v1/sessions/:sessionId', async (request, reply) => {
    const existing = await storage.getSession(request.params.sessionId);
    if (!existing) return reply.code(404).send({ error: 'SESSION_NOT_FOUND' });
    await sessionRunner.cancelSession(existing.id).catch(() => undefined);
    await storage.deleteSession(existing.id);
    return { ok: true };
  });

  app.get<{ Params: { projectId: string } }>('/v1/projects/:projectId/git/status', async (request, reply) => {
    const project = await storage.getProject(request.params.projectId);
    if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
    return getGitStatus(project.rootPath);
  });

  app.get<{ Params: { projectId: string }; Querystring: { staged?: string; filePath?: string } }>(
    '/v1/projects/:projectId/git/diff',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      try {
        return await getGitDiff(project.rootPath, {
          staged: request.query.staged === 'true',
          ...(request.query.filePath ? { filePath: request.query.filePath } : {}),
        });
      } catch (err) {
        if (err instanceof PathSecurityError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/worktrees',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      return listWorktrees(project.rootPath);
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/worktrees',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = CreateWorktreeInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        const wt = await createWorktree(project.rootPath, parsed.data);
        const cfgResp = loadProjectConfig(project.rootPath);
        const setup = cfgResp.exists
          ? await applyWorktreeSetup(project.rootPath, wt.path, cfgResp.config)
          : undefined;
        await storage.recordAudit({
          actor: 'local-owner',
          action: 'git.worktree.create',
          target: wt.path,
          decision: 'allow',
          correlationId: request.id,
        });
        return reply.code(201).send(setup !== undefined ? { ...wt, setup } : wt);
      } catch (err) {
        if (err instanceof GitOperationError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.delete<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/worktrees',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = RemoveWorktreeInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        await removeWorktree(project.rootPath, parsed.data);
        return { removed: true };
      } catch (err) {
        if (err instanceof GitOperationError) {
          const code = err.code === 'DIRTY_WORKTREE' ? 409 : 400;
          return reply.code(code).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/checkpoints',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      return listHiddenCheckpoints(project.rootPath);
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/checkpoints',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const body = (request.body ?? {}) as { id?: unknown };
      if (typeof body.id !== 'string' || body.id.length === 0) {
        return reply.code(400).send({ error: 'INVALID_CHECKPOINT_ID' });
      }
      try {
        const cp = await createHiddenCheckpoint(project.rootPath, body.id);
        return reply.code(201).send(cp);
      } catch (err) {
        if (err instanceof GitOperationError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { projectId: string; checkpointId: string } }>(
    '/v1/projects/:projectId/git/checkpoints/:checkpointId/restore',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      try {
        const restored = await restoreHiddenCheckpoint(
          project.rootPath,
          request.params.checkpointId,
        );
        await storage.recordAudit({
          actor: 'local-owner',
          action: 'git.checkpoint.restore',
          target: `${project.id}:${request.params.checkpointId}`,
          decision: 'allow',
          correlationId: request.id,
        });
        return restored;
      } catch (err) {
        if (err instanceof GitOperationError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/stage',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = GitPathsInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        await stageFiles(project.rootPath, parsed.data.paths);
        await storage.recordAudit({
          actor: 'local-owner',
          action: 'git.stage',
          target: `${project.id}:${parsed.data.paths.join(',')}`,
          decision: 'allow',
          correlationId: request.id,
        });
        return getGitStatus(project.rootPath);
      } catch (err) {
        if (err instanceof PathSecurityError || err instanceof GitOperationError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/unstage',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = GitPathsInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        await unstageFiles(project.rootPath, parsed.data.paths);
        await storage.recordAudit({
          actor: 'local-owner',
          action: 'git.unstage',
          target: `${project.id}:${parsed.data.paths.join(',')}`,
          decision: 'allow',
          correlationId: request.id,
        });
        return getGitStatus(project.rootPath);
      } catch (err) {
        if (err instanceof PathSecurityError || err instanceof GitOperationError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/branches',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      try {
        return await listBranches(project.rootPath);
      } catch (err) {
        if (err instanceof GitOperationError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/branches/switch',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = GitSwitchBranchInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        const switchInput = {
          branch: parsed.data.branch,
          ...(parsed.data.create !== undefined ? { create: parsed.data.create } : {}),
          ...(parsed.data.baseRef !== undefined ? { baseRef: parsed.data.baseRef } : {}),
        };
        const status = await switchBranch(project.rootPath, switchInput);
        const branches = await listBranches(project.rootPath);
        await storage.recordAudit({
          actor: 'local-owner',
          action: 'git.branch.switch',
          target: `${project.id}:${parsed.data.branch}`,
          decision: 'allow',
          correlationId: request.id,
        });
        return { status, branches };
      } catch (err) {
        if (err instanceof GitOperationError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { projectId: string }; Querystring: { limit?: string } }>(
    '/v1/projects/:projectId/git/log',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const rawLimit = Number(request.query.limit ?? '25');
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 25;
      try {
        return await getCommitLog(project.rootPath, limit);
      } catch (err) {
        if (err instanceof GitOperationError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/hunk',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = GitApplyHunkInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        const status = await applyHunkPatch(
          project.rootPath,
          parsed.data.patch,
          parsed.data.action,
        );
        await storage.recordAudit({
          actor: 'local-owner',
          action: `git.hunk.${parsed.data.action}`,
          target: project.id,
          decision: 'allow',
          correlationId: request.id,
        });
        return status;
      } catch (err) {
        if (err instanceof GitOperationError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/discard',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = GitPathsInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        await discardFiles(project.rootPath, parsed.data.paths);
        await storage.recordAudit({
          actor: 'local-owner',
          action: 'git.discard',
          target: `${project.id}:${parsed.data.paths.join(',')}`,
          decision: 'allow',
          correlationId: request.id,
        });
        return getGitStatus(project.rootPath);
      } catch (err) {
        if (err instanceof PathSecurityError || err instanceof GitOperationError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/commit',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = GitCommitInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        const commitSha = await commitChanges(project.rootPath, {
          message: parsed.data.message,
          ...(parsed.data.paths && parsed.data.paths.length > 0
            ? { paths: parsed.data.paths }
            : { onlyStaged: true }),
          ...(parsed.data.disableHooks !== undefined
            ? { disableHooks: parsed.data.disableHooks }
            : {}),
        });
        await storage.recordAudit({
          actor: 'local-owner',
          action: 'git.commit',
          target: `${project.id}:${commitSha}`,
          decision: 'allow',
          correlationId: request.id,
        });
        return reply.code(201).send({ commitSha, message: parsed.data.message });
      } catch (err) {
        if (err instanceof PathSecurityError || err instanceof GitOperationError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/commit-message',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = GenerateCommitMessageInputSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      const status = await getGitStatus(project.rootPath);
      const hasStaged = status.files.some((f) => f.indexStatus !== ' ' && f.indexStatus !== '?');
      const effectiveStaged = parsed.data.staged ?? hasStaged;
      const diffRes = await getGitDiff(project.rootPath, { staged: effectiveStaged });
      const message = synthesizeCommitMessage(diffRes.diff, status, effectiveStaged);
      const filesChanged = status.files.filter((f) =>
        effectiveStaged ? f.indexStatus !== ' ' && f.indexStatus !== '?' : true,
      ).length;
      return {
        message,
        staged: effectiveStaged,
        filesChanged,
        source: 'heuristic' as const,
      };
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/pr',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      return getPullRequestStatus(project.rootPath);
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/pr-draft',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      return synthesizePrDraft(project.rootPath);
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/config',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      return loadProjectConfig(project.rootPath);
    },
  );

  app.put<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/config',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = SapCodeProjectConfigSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      const saved = saveProjectConfig(project.rootPath, parsed.data);
      await storage.recordAudit({
        actor: 'local-owner',
        action: 'project.config.save',
        target: saved.path,
        decision: 'allow',
        correlationId: request.id,
      });
      return saved;
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/git/pr',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = CreateGitPrInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        const pr = await createPullRequest(project.rootPath, parsed.data);
        await storage.recordAudit({
          actor: 'local-owner',
          action: 'git.pr.create',
          target: `${project.id}:#${pr.number}`,
          decision: 'allow',
          correlationId: request.id,
        });
        return reply.code(201).send(pr);
      } catch (err) {
        if (err instanceof GitOperationError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { projectId: string }; Querystring: { limit?: string } }>(
    '/v1/projects/:projectId/github/items',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const rawLimit = Number(request.query.limit ?? '15');
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(40, Math.trunc(rawLimit)) : 15;
      return listGitHubIssuesAndPrs(project.rootPath, limit);
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/github/import-context',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = ImportGitHubContextInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      const fetched = await getGitHubIssueOrPrDetail(
        project.rootPath,
        parsed.data.number,
        parsed.data.kind,
      );
      if (!fetched.ok) {
        return reply.code(400).send({ error: 'GITHUB_FETCH_FAILED', message: fetched.diagnostic });
      }
      const entry = await storage.createContextEntry(project.id, {
        kind: 'summary',
        title: `GitHub ${parsed.data.kind === 'pr' ? 'PR' : 'Issue'} #${fetched.detail.number}: ${fetched.detail.title}`,
        content: formatGitHubDetailAsContext(fetched.detail),
        pinned: parsed.data.pinned ?? true,
      });
      await storage.recordAudit({
        actor: 'local-owner',
        action: 'github.context.import',
        target: `${project.id}:${parsed.data.kind}#${fetched.detail.number}`,
        decision: 'allow',
        correlationId: request.id,
      });
      return reply.code(201).send({ entry, detail: fetched.detail });
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/files/index',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const files = await listWorkspaceFileIndex(project.rootPath);
      return { files };
    },
  );

  app.get<{ Params: { projectId: string }; Querystring: { q?: string; limit?: string } }>(
    '/v1/projects/:projectId/files/search',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const query = request.query.q ?? '';
      const rawLimit = Number(request.query.limit ?? '80');
      const maxMatches = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 80;
      const matches = await searchWorkspaceText(project.rootPath, query, { maxMatches });
      return { query, matches };
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/files/rename',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const body = (request.body ?? {}) as { fromPath?: unknown; toPath?: unknown };
      if (typeof body.fromPath !== 'string' || typeof body.toPath !== 'string') {
        return reply.code(400).send({ error: 'INVALID_INPUT', message: 'fromPath and toPath strings are required' });
      }
      try {
        const renamed = await renameWorkspaceEntry(project.rootPath, body.fromPath, body.toPath);
        await storage.recordAudit({
          actor: 'local-owner',
          action: 'file.rename',
          target: `${project.id}:${renamed.fromPath}->${renamed.toPath}`,
          decision: 'allow',
          correlationId: request.id,
        });
        return renamed;
      } catch (err) {
        if (err instanceof PathSecurityError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        if (err instanceof WorkspaceFileError) {
          return reply.code(err.code === 'NOT_FOUND' ? 404 : 400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.delete<{ Params: { projectId: string }; Querystring: { path?: string } }>(
    '/v1/projects/:projectId/files',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const targetPath = request.query.path;
      if (!targetPath) {
        return reply.code(400).send({ error: 'INVALID_INPUT', message: 'Query parameter "path" is required' });
      }
      try {
        const res = await deleteWorkspaceEntry(project.rootPath, targetPath);
        await storage.recordAudit({
          actor: 'local-owner',
          action: 'file.delete',
          target: `${project.id}:${res.relativePath}`,
          decision: 'allow',
          correlationId: request.id,
        });
        return res;
      } catch (err) {
        if (err instanceof PathSecurityError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        if (err instanceof WorkspaceFileError) {
          return reply.code(err.code === 'NOT_FOUND' ? 404 : 400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { projectId: string }; Querystring: { dir?: string } }>(
    '/v1/projects/:projectId/files',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      try {
        return await listWorkspaceEntries(project.rootPath, request.query.dir ?? '.');
      } catch (err) {
        if (err instanceof PathSecurityError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        if (err instanceof WorkspaceFileError) {
          return reply.code(err.code === 'NOT_FOUND' ? 404 : 400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { projectId: string }; Querystring: { path?: string } }>(
    '/v1/projects/:projectId/file',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const filePath = request.query.path;
      if (!filePath) {
        return reply.code(400).send({ error: 'INVALID_INPUT', message: 'Query parameter "path" is required' });
      }
      try {
        return await readWorkspaceFile(project.rootPath, filePath);
      } catch (err) {
        if (err instanceof PathSecurityError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        if (err instanceof WorkspaceFileError) {
          return reply.code(err.code === 'NOT_FOUND' ? 404 : 400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.put<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/file',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = WriteFileInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        const result = await writeWorkspaceFile(project.rootPath, parsed.data.relativePath, parsed.data.content);
        await storage.recordAudit({
          actor: 'local-owner',
          action: 'file.write',
          target: `${project.id}:${result.relativePath}`,
          decision: 'allow',
          correlationId: request.id,
        });
        return result;
      } catch (err) {
        if (err instanceof PathSecurityError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/sessions',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) {
        return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      }
      const parsed = CreateSessionInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      const session = await storage.createSession(project.id, parsed.data);
      return reply.code(201).send(session);
    },
  );

  app.get<{ Params: { sessionId: string }; Querystring: { afterSeq?: string } }>(
    '/v1/sessions/:sessionId/events',
    async (request, reply) => {
      const session = await storage.getSession(request.params.sessionId);
      if (!session) {
        return reply.code(404).send({ error: 'SESSION_NOT_FOUND' });
      }
      const afterSeq = Number(request.query.afterSeq ?? '0');
      const safeAfter = Number.isFinite(afterSeq) && afterSeq >= 0 ? Math.floor(afterSeq) : 0;
      return storage.listEventsAfter(session.id, safeAfter);
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    '/v1/sessions/:sessionId/events',
    async (request, reply) => {
      const session = await storage.getSession(request.params.sessionId);
      if (!session) {
        return reply.code(404).send({ error: 'SESSION_NOT_FOUND' });
      }
      const bodyObj = (request.body ?? {}) as Record<string, unknown>;
      const parsed = AppendEventInputSchema.safeParse(bodyObj);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      const nextStatusParsed =
        bodyObj.nextStatus !== undefined ? SessionStatusSchema.safeParse(bodyObj.nextStatus) : null;
      if (nextStatusParsed && !nextStatusParsed.success) {
        return reply.code(400).send({ error: 'INVALID_STATUS' });
      }

      const event = await storage.appendEventWithOutbox(session.id, parsed.data, {
        ...(nextStatusParsed ? { nextStatus: nextStatusParsed.data } : {}),
        ...(typeof bodyObj.outboxKind === 'string' ? { outboxKind: bodyObj.outboxKind } : {}),
      });
      broadcastSessionEvent(sessionSubscribers, session.id, event);
      return reply.code(201).send(event);
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    '/v1/sessions/:sessionId/turns',
    { bodyLimit: 20 * 1024 * 1024 },
    async (request, reply) => {
      const parsed = SendTurnInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        const result = await sessionRunner.startTurn(request.params.sessionId, parsed.data);
        return reply.code(202).send(result);
      } catch (err) {
        if (err instanceof SessionRunnerError) {
          const status =
            err.code === 'SESSION_NOT_FOUND' || err.code === 'PROJECT_NOT_FOUND'
              ? 404
              : err.code === 'TURN_ALREADY_ACTIVE'
                ? 409
                : 400;
          return reply.code(status).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    '/v1/sessions/:sessionId/approvals',
    async (request, reply) => {
      const parsed = ApprovalDecisionInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        return await sessionRunner.respondToApproval(request.params.sessionId, parsed.data);
      } catch (err) {
        if (err instanceof SessionRunnerError) {
          const status =
            err.code === 'APPROVAL_NOT_FOUND'
              ? 404
              : err.code === 'APPROVAL_DIGEST_MISMATCH'
                ? 409
                : 400;
          return reply.code(status).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    '/v1/sessions/:sessionId/cancel',
    async (request) => {
      await subAgentManager.cancelChildrenOf(request.params.sessionId);
      return sessionRunner.cancelSession(request.params.sessionId);
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    '/v1/sessions/:sessionId/steer',
    async (request, reply) => {
      const parsed = SendTurnInputSchema.pick({ prompt: true }).safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        return await sessionRunner.steerTurn(request.params.sessionId, parsed.data.prompt);
      } catch (err) {
        if (err instanceof SessionRunnerError) {
          const status =
            err.code === 'SESSION_NOT_FOUND'
              ? 404
              : err.code === 'TURN_NOT_ACTIVE' || err.code === 'STEER_UNSUPPORTED'
                ? 409
                : 400;
          return reply.code(status).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    '/v1/sessions/:sessionId/recover',
    async (request, reply) => {
      try {
        return await sessionRunner.recoverSessionToPaused(request.params.sessionId);
      } catch (err) {
        if (err instanceof SessionRunnerError) {
          const status = err.code === 'SESSION_NOT_FOUND' ? 404 : 409;
          return reply.code(status).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    '/v1/sessions/:sessionId/fork',
    async (request, reply) => {
      const source = await storage.getSession(request.params.sessionId);
      if (!source) {
        return reply.code(404).send({ error: 'SESSION_NOT_FOUND' });
      }
      const forked = await storage.createSession(source.projectId, {
        title: `${source.title} (Fork)`,
        runtimeId: source.runtimeId,
        policyProfile: source.policyProfile,
        isolationTier: source.isolationTier,
      });
      const priorEvents = await storage.listEventsAfter(source.id, 0);
      const replayMsgs = priorEvents.filter((e) => e.type === 'message.completed').slice(-40);
      for (const ev of replayMsgs) {
        await storage.appendEventWithOutbox(forked.id, {
          correlationId: `cor_fork_${forked.id}`,
          runId: `run_fork_${forked.id}`,
          type: 'message.completed',
          payload: ev.payload,
        });
      }
      await storage.appendEventWithOutbox(
        forked.id,
        {
          correlationId: `cor_fork_${forked.id}`,
          runId: `run_fork_${forked.id}`,
          type: 'session.status',
          payload: { status: 'paused', forkedFromSessionId: source.id },
        },
        { nextStatus: 'paused' },
      );
      const updated = await storage.getSession(forked.id);
      await storage.recordAudit({
        actor: 'local-owner',
        action: 'session.fork',
        target: `${source.id}->${forked.id}`,
        decision: 'allow',
        correlationId: request.id,
      });
      return reply.code(201).send(updated ?? forked);
    },
  );

  app.get('/v1/subagents/presets', async () => {
    return subAgentManager.listPresets();
  });

  app.get<{ Params: { sessionId: string } }>(
    '/v1/sessions/:sessionId/subagents',
    async (request, reply) => {
      const session = await storage.getSession(request.params.sessionId);
      if (!session) return reply.code(404).send({ error: 'SESSION_NOT_FOUND' });
      return subAgentManager.listByParentSession(request.params.sessionId);
    },
  );

  app.post<{ Params: { sessionId: string }; Querystring: { wait?: string } }>(
    '/v1/sessions/:sessionId/subagents',
    async (request, reply) => {
      const parsed = SpawnSubAgentInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      const wait = request.query.wait === '1' || request.query.wait === 'true';
      try {
        const run = await subAgentManager.spawn(request.params.sessionId, parsed.data, { wait });
        return reply.code(wait ? 200 : 201).send(run);
      } catch (err) {
        if (err instanceof SubAgentError) {
          const status =
            err.code === 'DELEGATION_PRIVILEGE_ESCALATION'
              ? 403
              : err.code === 'SESSION_NOT_FOUND' ||
                  err.code === 'PROJECT_NOT_FOUND' ||
                  err.code === 'SUBAGENT_NOT_FOUND'
                ? 404
                : 400;
          return reply.code(status).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { subAgentId: string } }>(
    '/v1/subagents/:subAgentId/cancel',
    async (request, reply) => {
      try {
        return await subAgentManager.cancel(request.params.subAgentId);
      } catch (err) {
        if (err instanceof SubAgentError && err.code === 'SUBAGENT_NOT_FOUND') {
          return reply.code(404).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{
    Params: { projectId: string };
    Querystring: { kind?: string; pinnedOnly?: string; limit?: string };
  }>('/v1/projects/:projectId/context', async (request, reply) => {
    const project = await storage.getProject(request.params.projectId);
    if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });

    const kindParsed =
      request.query.kind !== undefined ? ContextEntryKindSchema.safeParse(request.query.kind) : null;
    if (kindParsed && !kindParsed.success) {
      return reply.code(400).send({ error: 'INVALID_CONTEXT_KIND' });
    }
    const limitRaw = request.query.limit !== undefined ? Number(request.query.limit) : undefined;
    const limit =
      limitRaw !== undefined && Number.isFinite(limitRaw) && limitRaw > 0
        ? Math.min(200, Math.floor(limitRaw))
        : undefined;

    return storage.listContextEntries(project.id, {
      ...(kindParsed ? { kind: kindParsed.data } : {}),
      ...(request.query.pinnedOnly === 'true' ? { pinnedOnly: true } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
  });

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/context',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = CreateContextEntryInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      const created = await storage.createContextEntry(project.id, parsed.data);
      return reply.code(201).send(created);
    },
  );

  app.patch<{ Params: { entryId: string } }>(
    '/v1/context/:entryId',
    async (request, reply) => {
      const parsed = UpdateContextEntryInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      const updated = await storage.updateContextEntry(request.params.entryId, parsed.data);
      if (!updated) {
        return reply.code(404).send({ error: 'CONTEXT_ENTRY_NOT_FOUND' });
      }
      return updated;
    },
  );

  app.delete<{ Params: { entryId: string } }>(
    '/v1/context/:entryId',
    async (request, reply) => {
      const deleted = await storage.deleteContextEntry(request.params.entryId);
      if (!deleted) {
        return reply.code(404).send({ error: 'CONTEXT_ENTRY_NOT_FOUND' });
      }
      return { ok: true };
    },
  );

  app.get<{
    Params: { projectId: string };
    Querystring: { scope?: string; limit?: string };
  }>('/v1/projects/:projectId/memory', async (request, reply) => {
    const project = await storage.getProject(request.params.projectId);
    if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });

    const scopeParsed =
      request.query.scope !== undefined ? MemoryScopeSchema.safeParse(request.query.scope) : null;
    if (scopeParsed && !scopeParsed.success) {
      return reply.code(400).send({ error: 'INVALID_MEMORY_SCOPE' });
    }
    const limitRaw = request.query.limit !== undefined ? Number(request.query.limit) : undefined;
    const limit =
      limitRaw !== undefined && Number.isFinite(limitRaw) && limitRaw > 0
        ? Math.min(200, Math.floor(limitRaw))
        : undefined;

    return listScopedMemory(storage, project, {
      ...(scopeParsed ? { scope: scopeParsed.data } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
  });

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/memory',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = CreateMemoryEntryInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        const created = await createScopedMemoryEntry(storage, project, parsed.data);
        return reply.code(201).send(created);
      } catch (err) {
        if (err instanceof PathSecurityError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/memory/search',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = SearchMemoryInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      return searchScopedMemory(storage, project, parsed.data);
    },
  );

  app.patch<{ Params: { entryId: string } }>(
    '/v1/memory/:entryId',
    async (request, reply) => {
      const parsed = UpdateMemoryEntryInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        const updated = await storage.updateMemoryEntry(request.params.entryId, parsed.data);
        if (!updated) {
          return reply.code(404).send({ error: 'MEMORY_ENTRY_NOT_FOUND' });
        }
        return updated;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.startsWith('MEMORY_LOCKED')) {
          return reply.code(423).send({ error: 'MEMORY_LOCKED', message: msg });
        }
        throw err;
      }
    },
  );

  app.delete<{ Params: { entryId: string } }>(
    '/v1/memory/:entryId',
    async (request, reply) => {
      try {
        const deleted = await storage.deleteMemoryEntry(request.params.entryId);
        if (!deleted) {
          return reply.code(404).send({ error: 'MEMORY_ENTRY_NOT_FOUND' });
        }
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.startsWith('MEMORY_LOCKED')) {
          return reply.code(423).send({ error: 'MEMORY_LOCKED', message: msg });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/memory/export',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      return exportProjectMemoryBundle(storage, project.id);
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/memory/import',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = MemoryExportBundleSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        const imported = await importProjectMemoryBundle(storage, project, parsed.data);
        return reply.code(201).send({ importedCount: imported.length, entries: imported });
      } catch (err) {
        if (err instanceof PathSecurityError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    '/v1/sessions/:sessionId/handoff',
    async (request, reply) => {
      const fromSession = await storage.getSession(request.params.sessionId);
      if (!fromSession) return reply.code(404).send({ error: 'SESSION_NOT_FOUND' });
      const project = await storage.getProject(fromSession.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });

      const parsed = CreateHandoffInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      const bundle = await createCrossAgentHandoff(storage, project, fromSession, parsed.data);
      return reply.code(201).send(bundle);
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/handoffs',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      return storage.listHandoffs(project.id);
    },
  );

  app.get<{ Querystring: { includeArchived?: string } }>(
    '/v1/custom-agents',
    async (request) => {
      return storage.listCustomAgents(request.query.includeArchived === 'true');
    },
  );

  app.post('/v1/custom-agents', async (request, reply) => {
    const parsed = CreateCustomAgentInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    if (!agentRegistry.get(parsed.data.runtimeId)) {
      return reply.code(400).send({
        error: 'UNKNOWN_RUNTIME',
        message: `Unknown agent runtime: ${parsed.data.runtimeId}`,
      });
    }
    const created = await storage.createCustomAgent(parsed.data);
    return reply.code(201).send(created);
  });

  app.get('/v1/custom-agents/export', async () => {
    const agents = await storage.listCustomAgents(false);
    return CustomAgentExportBundleSchema.parse({
      schemaVersion: SCHEMA_VERSION_V1,
      exportedAt: new Date().toISOString(),
      agents: agents.map((a) => ({
        name: a.name,
        role: a.role,
        instructions: a.instructions,
        runtimeId: a.runtimeId,
        model: a.model,
        policyProfile: a.policyProfile,
        isolationTier: a.isolationTier,
        toolAllowlist: a.toolAllowlist,
        maxTurns: a.maxTurns,
        maxBudgetUsd: a.maxBudgetUsd,
      })),
    });
  });

  app.post('/v1/custom-agents/import', async (request, reply) => {
    const parsed = CustomAgentExportBundleSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    const imported = [];
    for (const item of parsed.data.agents) {
      if (!agentRegistry.get(item.runtimeId)) {
        return reply.code(400).send({
          error: 'UNKNOWN_RUNTIME',
          message: `Unknown agent runtime in bundle: ${item.runtimeId}`,
        });
      }
      imported.push(await storage.createCustomAgent(item));
    }
    return reply.code(201).send({ importedCount: imported.length, agents: imported });
  });

  app.patch<{ Params: { agentId: string } }>(
    '/v1/custom-agents/:agentId',
    async (request, reply) => {
      const parsed = UpdateCustomAgentInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      if (parsed.data.runtimeId !== undefined && !agentRegistry.get(parsed.data.runtimeId)) {
        return reply.code(400).send({
          error: 'UNKNOWN_RUNTIME',
          message: `Unknown agent runtime: ${parsed.data.runtimeId}`,
        });
      }
      const updated = await storage.updateCustomAgent(request.params.agentId, parsed.data);
      if (!updated) {
        return reply.code(404).send({ error: 'CUSTOM_AGENT_NOT_FOUND' });
      }
      return updated;
    },
  );

  app.post<{ Params: { agentId: string } }>(
    '/v1/custom-agents/:agentId/clone',
    async (request, reply) => {
      const body = (request.body ?? {}) as { newName?: unknown };
      const cloned = await storage.cloneCustomAgent(
        request.params.agentId,
        typeof body.newName === 'string' ? body.newName : undefined,
      );
      if (!cloned) {
        return reply.code(404).send({ error: 'CUSTOM_AGENT_NOT_FOUND' });
      }
      return reply.code(201).send(cloned);
    },
  );

  app.delete<{ Params: { agentId: string } }>(
    '/v1/custom-agents/:agentId',
    async (request, reply) => {
      const deleted = await storage.deleteCustomAgent(request.params.agentId);
      if (!deleted) {
        return reply.code(404).send({ error: 'CUSTOM_AGENT_NOT_FOUND' });
      }
      return { ok: true };
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/orchestrations',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      return storage.listOrchestrationRuns(project.id);
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/orchestrations',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = CreateOrchestrationRunInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        const run = await orchestrator.startRun(project, parsed.data);
        return reply.code(202).send(run);
      } catch (err) {
        if (err instanceof OrchestratorError) {
          const status =
            err.code === 'CUSTOM_AGENT_NOT_FOUND' || err.code === 'RUN_NOT_FOUND'
              ? 404
              : err.code === 'DELEGATION_PRIVILEGE_ESCALATION'
                ? 403
                : err.code === 'PATH_OWNERSHIP_CONFLICT'
                  ? 409
                  : 400;
          return reply.code(status).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { runId: string } }>(
    '/v1/orchestrations/:runId',
    async (request, reply) => {
      const run = await storage.getOrchestrationRun(request.params.runId);
      if (!run) return reply.code(404).send({ error: 'RUN_NOT_FOUND' });
      return run;
    },
  );

  app.post<{ Params: { runId: string } }>(
    '/v1/orchestrations/:runId/cancel',
    async (request, reply) => {
      try {
        return await orchestrator.cancelRun(request.params.runId);
      } catch (err) {
        if (err instanceof OrchestratorError && err.code === 'RUN_NOT_FOUND') {
          return reply.code(404).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { runId: string; taskId: string } }>(
    '/v1/orchestrations/:runId/tasks/:taskId/diff',
    async (request, reply) => {
      const run = await storage.getOrchestrationRun(request.params.runId);
      if (!run) return reply.code(404).send({ error: 'RUN_NOT_FOUND' });
      const task = run.tasks.find((t) => t.id === request.params.taskId);
      if (!task) return reply.code(404).send({ error: 'TASK_NOT_FOUND' });
      if (!task.worktreePath || !fs.existsSync(task.worktreePath)) {
        return reply.code(400).send({
          error: 'WORKTREE_UNAVAILABLE',
          message: `Task "${task.taskKey}" has no isolated worktree directory on disk.`,
        });
      }
      const [status, diffRes] = await Promise.all([
        getGitStatus(task.worktreePath),
        getGitDiff(task.worktreePath, { staged: false }).catch(() => ({ diff: '', staged: false })),
      ]);

      const parts: string[] = [];
      if (diffRes.diff.trim()) {
        parts.push(diffRes.diff.trimEnd());
      }
      for (const file of status.files) {
        if (file.indexStatus !== '?' && file.worktreeStatus !== '?') continue;
        try {
          const abs = assertPathWithinRoot(task.worktreePath, file.path);
          if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
          const content = fs.readFileSync(abs, 'utf8').slice(0, 8_000);
          const addedLines = content
            .split(/\r?\n/u)
            .map((line) => `+${line}`)
            .join('\n');
          parts.push(`diff --git a/${file.path} b/${file.path}\nnew file mode 100644\n--- /dev/null\n+++ b/${file.path}\n${addedLines}`);
        } catch {
          // Ignore binary/unreadable untracked entries
        }
      }

      const resp: OrchestrationTaskDiffResponse = {
        taskId: task.id,
        taskKey: task.taskKey,
        runtimeId: task.runtimeId,
        worktreePath: task.worktreePath,
        changedFiles: status.files.map((f) => f.path),
        diff: parts.join('\n\n'),
        ...(task.outputSummary ? { summary: task.outputSummary } : {}),
      };
      return resp;
    },
  );

  app.post<{ Params: { runId: string; taskId: string } }>(
    '/v1/orchestrations/:runId/tasks/:taskId/apply',
    async (request, reply) => {
      const run = await storage.getOrchestrationRun(request.params.runId);
      if (!run) return reply.code(404).send({ error: 'RUN_NOT_FOUND' });
      const task = run.tasks.find((t) => t.id === request.params.taskId);
      if (!task) return reply.code(404).send({ error: 'TASK_NOT_FOUND' });
      const project = await storage.getProject(run.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      if (!task.worktreePath || !fs.existsSync(task.worktreePath)) {
        return reply.code(400).send({
          error: 'WORKTREE_UNAVAILABLE',
          message: `Task "${task.taskKey}" has no isolated worktree directory on disk.`,
        });
      }

      let checkpointId: string | undefined;
      if (fs.existsSync(path.join(project.rootPath, '.git'))) {
        const cpName = `pre-arena-${task.id.slice(0, 12)}`;
        const created = await createHiddenCheckpoint(project.rootPath, cpName).catch(() => null);
        if (created) {
          checkpointId = cpName;
        }
      }

      const status = await getGitStatus(task.worktreePath);
      const appliedFiles: string[] = [];
      const deletedFiles: string[] = [];

      for (const file of status.files) {
        const dst = assertPathWithinRoot(project.rootPath, file.path);
        if (file.indexStatus === 'D' || file.worktreeStatus === 'D') {
          if (fs.existsSync(dst)) {
            fs.rmSync(dst, { force: true });
          }
          deletedFiles.push(file.path);
        } else {
          const src = assertPathWithinRoot(task.worktreePath, file.path);
          if (!fs.existsSync(src) || fs.statSync(src).isDirectory()) continue;
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(src, dst);
          appliedFiles.push(file.path);
        }
      }

      await storage.recordAudit({
        actor: 'local-owner',
        action: 'orchestration.task.apply',
        target: `${project.id}:${run.id}:${task.taskKey}`,
        decision: 'allow',
        correlationId: request.id,
      });

      const resp: ApplyOrchestrationTaskResponse = {
        taskId: task.id,
        appliedFiles,
        deletedFiles,
        ...(checkpointId !== undefined ? { checkpointId } : {}),
      };
      return resp;
    },
  );

  function mapWorkflowErrorStatus(code: WorkflowError['code']): number {
    switch (code) {
      case 'WORKFLOW_NOT_FOUND':
      case 'RUN_NOT_FOUND':
      case 'STEP_NOT_FOUND':
        return 404;
      case 'WORKFLOW_DISABLED':
      case 'STEP_NOT_AWAITING_APPROVAL':
        return 409;
      default:
        return 400;
    }
  }

  app.get<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/workflows',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      return storage.listWorkflowDefinitions(project.id);
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/workflows',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = CreateWorkflowDefinitionInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        validateWorkflowGraph(parsed.data.steps, parsed.data.triggers, agentRegistry);
        const created = await storage.createWorkflowDefinition(project.id, parsed.data);
        return reply.code(201).send(created);
      } catch (err) {
        if (err instanceof WorkflowError) {
          return reply
            .code(mapWorkflowErrorStatus(err.code))
            .send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { workflowId: string } }>(
    '/v1/workflows/:workflowId',
    async (request, reply) => {
      const wf = await storage.getWorkflowDefinition(request.params.workflowId);
      if (!wf) return reply.code(404).send({ error: 'WORKFLOW_NOT_FOUND' });
      return wf;
    },
  );

  app.patch<{ Params: { workflowId: string } }>(
    '/v1/workflows/:workflowId',
    async (request, reply) => {
      const existing = await storage.getWorkflowDefinition(request.params.workflowId);
      if (!existing) return reply.code(404).send({ error: 'WORKFLOW_NOT_FOUND' });
      const parsed = UpdateWorkflowDefinitionInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        validateWorkflowGraph(
          parsed.data.steps ?? existing.steps,
          parsed.data.triggers ?? existing.triggers,
          agentRegistry,
        );
        const updated = await storage.updateWorkflowDefinition(existing.id, parsed.data);
        return updated ?? reply.code(404).send({ error: 'WORKFLOW_NOT_FOUND' });
      } catch (err) {
        if (err instanceof WorkflowError) {
          return reply
            .code(mapWorkflowErrorStatus(err.code))
            .send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.delete<{ Params: { workflowId: string } }>(
    '/v1/workflows/:workflowId',
    async (request, reply) => {
      const deleted = await storage.deleteWorkflowDefinition(request.params.workflowId);
      if (!deleted) return reply.code(404).send({ error: 'WORKFLOW_NOT_FOUND' });
      return { ok: true };
    },
  );

  app.post<{ Params: { workflowId: string } }>(
    '/v1/workflows/:workflowId/runs',
    async (request, reply) => {
      const parsed = TriggerWorkflowRunInputSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        const res = await workflowEngine.triggerRun(request.params.workflowId, parsed.data);
        return reply.code(res.deduplicated ? 200 : 201).send(res);
      } catch (err) {
        if (err instanceof WorkflowError) {
          return reply
            .code(mapWorkflowErrorStatus(err.code))
            .send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { projectId: string }; Querystring: { workflowId?: string } }>(
    '/v1/projects/:projectId/workflow-runs',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      return storage.listWorkflowRuns(project.id, request.query.workflowId);
    },
  );

  app.get<{ Params: { runId: string } }>(
    '/v1/workflow-runs/:runId',
    async (request, reply) => {
      const run = await storage.getWorkflowRun(request.params.runId);
      if (!run) return reply.code(404).send({ error: 'RUN_NOT_FOUND' });
      return run;
    },
  );

  app.post<{ Params: { runId: string } }>(
    '/v1/workflow-runs/:runId/cancel',
    async (request, reply) => {
      try {
        return await workflowEngine.cancelRun(request.params.runId);
      } catch (err) {
        if (err instanceof WorkflowError) {
          return reply
            .code(mapWorkflowErrorStatus(err.code))
            .send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { runId: string; stepKey: string } }>(
    '/v1/workflow-runs/:runId/steps/:stepKey/approve',
    async (request, reply) => {
      const parsed = ResolveWorkflowApprovalInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        return await workflowEngine.resolveApproval(
          request.params.runId,
          request.params.stepKey,
          parsed.data.decision,
          parsed.data.note,
        );
      } catch (err) {
        if (err instanceof WorkflowError) {
          return reply
            .code(mapWorkflowErrorStatus(err.code))
            .send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get('/v1/security/sandbox', async () => {
    return detectOsSandboxCapabilities();
  });

  app.get<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/mcp',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      return storage.listMcpServers(project.id);
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/mcp',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      const parsed = CreateMcpServerInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        validateMcpServerConfig(parsed.data);
        const created = await storage.createMcpServer({
          ...parsed.data,
          projectId: parsed.data.scope === 'global' ? null : project.id,
        });
        return reply.code(201).send(created);
      } catch (err) {
        if (err instanceof McpManagerError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.patch<{ Params: { serverId: string } }>(
    '/v1/mcp/:serverId',
    async (request, reply) => {
      const parsed = UpdateMcpServerInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      const existing = await storage.getMcpServer(request.params.serverId);
      if (!existing) return reply.code(404).send({ error: 'MCP_SERVER_NOT_FOUND' });

      try {
        validateMcpServerConfig({
          transport: existing.transport,
          command: parsed.data.command !== undefined ? parsed.data.command : existing.command,
          url: parsed.data.url !== undefined ? parsed.data.url : existing.url,
        });
        const updated = await storage.updateMcpServer(existing.id, parsed.data);
        return updated ?? reply.code(404).send({ error: 'MCP_SERVER_NOT_FOUND' });
      } catch (err) {
        if (err instanceof McpManagerError) {
          return reply.code(400).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.delete<{ Params: { serverId: string } }>(
    '/v1/mcp/:serverId',
    async (request, reply) => {
      const deleted = await storage.deleteMcpServer(request.params.serverId);
      if (!deleted) return reply.code(404).send({ error: 'MCP_SERVER_NOT_FOUND' });
      return { ok: true };
    },
  );

  app.post<{ Params: { serverId: string } }>(
    '/v1/mcp/:serverId/probe',
    async (request, reply) => {
      const server = await storage.getMcpServer(request.params.serverId);
      if (!server) return reply.code(404).send({ error: 'MCP_SERVER_NOT_FOUND' });
      return probeMcpServer(server, vault);
    },
  );

  app.post<{ Params: { serverId: string } }>(
    '/v1/mcp/:serverId/tools/call',
    async (request, reply) => {
      const server = await storage.getMcpServer(request.params.serverId);
      if (!server) return reply.code(404).send({ error: 'MCP_SERVER_NOT_FOUND' });
      const parsed = McpToolCallInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      try {
        const res = await callMcpServerTool(server, parsed.data, vault);
        await storage.recordAudit({
          actor: 'local-owner',
          action: 'mcp.tools.call',
          target: `${server.id}:${parsed.data.toolName}`,
          decision: 'allow',
          correlationId: request.id,
        });
        return res;
      } catch (err) {
        if (err instanceof McpManagerError) {
          const status =
            err.code === 'MCP_TOOL_NOT_ALLOWED'
              ? 403
              : err.code === 'MCP_SERVER_DISABLED'
                ? 409
                : 502;
          return reply.code(status).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/skills',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      return storage.listSkills(project.id);
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/skills/discover',
    async (request, reply) => {
      const project = await storage.getProject(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
      return discoverProjectSkills(storage, project);
    },
  );

  app.patch<{ Params: { skillId: string } }>(
    '/v1/skills/:skillId',
    async (request, reply) => {
      const parsed = UpdateSkillInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
      }
      const updated = await storage.updateSkill(request.params.skillId, parsed.data);
      if (!updated) return reply.code(404).send({ error: 'SKILL_NOT_FOUND' });
      return updated;
    },
  );

  app.post('/v1/emergency-stop', async (request) => {
    await orchestrator.cancelAll();
    const runnerResult = await sessionRunner.emergencyStopAll();
    await ptyManager.killAll();
    await storage.recordAudit({
      actor: 'local-owner',
      action: 'emergency.stop',
      target: 'all-sessions-and-ptys',
      decision: 'allow',
      correlationId: request.id,
    });
    return {
      stopped: true,
      cancelledSessions: runnerResult.cancelledSessions,
    };
  });

  app.get('/v1/pty', async () => {
    return ptyManager.listPtys();
  });

  app.post('/v1/pty', async (request, reply) => {
    const parsed = CreatePtyInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    try {
      let resolvedCwd = process.cwd();
      if (parsed.data.projectId) {
        const project = await storage.getProject(parsed.data.projectId);
        if (!project) return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
        resolvedCwd = assertPathWithinRoot(project.rootPath, parsed.data.cwd ?? '.', {
          allowGitMetadata: false,
        });
      } else if (parsed.data.cwd) {
        resolvedCwd = assertPathWithinRoot(parsed.data.cwd, '.', { allowGitMetadata: true });
      }

      const created = await ptyManager.spawnPty({
        ...parsed.data,
        resolvedCwd,
      });
      return reply.code(201).send(created);
    } catch (err) {
      if (err instanceof PathSecurityError) {
        return reply.code(400).send({ error: err.code, message: err.message });
      }
      if (err instanceof PtyManagerError) {
        return reply.code(err.code === 'BINARY_NOT_FOUND' ? 503 : 500).send({
          error: err.code,
          message: err.message,
        });
      }
      throw err;
    }
  });

  app.get<{ Params: { ptyId: string } }>('/v1/pty/:ptyId/snapshot', async (request, reply) => {
    try {
      const data = await ptyManager.getSnapshot(request.params.ptyId);
      return { ptyId: request.params.ptyId, data };
    } catch (err) {
      if (err instanceof PtyManagerError && err.code === 'PTY_NOT_FOUND') {
        return reply.code(404).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post<{ Params: { ptyId: string } }>('/v1/pty/:ptyId/write', async (request, reply) => {
    const parsed = PtyWriteInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    try {
      ptyManager.write(request.params.ptyId, parsed.data.data);
      return { ok: true };
    } catch (err) {
      if (err instanceof PtyManagerError) {
        return reply.code(err.code === 'PTY_NOT_FOUND' ? 404 : 409).send({
          error: err.code,
          message: err.message,
        });
      }
      throw err;
    }
  });

  app.post<{ Params: { ptyId: string } }>('/v1/pty/:ptyId/resize', async (request, reply) => {
    const parsed = PtyResizeInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', details: parsed.error.flatten() });
    }
    try {
      ptyManager.resize(request.params.ptyId, parsed.data.cols, parsed.data.rows);
      return { ok: true };
    } catch (err) {
      if (err instanceof PtyManagerError && err.code === 'PTY_NOT_FOUND') {
        return reply.code(404).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.delete<{ Params: { ptyId: string } }>('/v1/pty/:ptyId', async (request, reply) => {
    const killed = await ptyManager.kill(request.params.ptyId);
    if (!killed) {
      return reply.code(404).send({ error: 'PTY_NOT_FOUND' });
    }
    return { ok: true };
  });

  app.get<{ Params: { ptyId: string }; Querystring: { ticket?: string } }>(
    '/v1/pty/:ptyId/ws',
    { websocket: true },
    (socket, request) => {
      if (!ticketManager.consume(request.query.ticket)) {
        socket.close(4401, 'UNAUTHORIZED');
        return;
      }
      const ptyId = request.params.ptyId;
      const pty = ptyManager.getPty(ptyId);
      if (!pty) {
        socket.close(4404, 'PTY_NOT_FOUND');
        return;
      }

      const unsubscribe = ptyManager.subscribe(ptyId, (event) => {
        if (socket.readyState === socket.OPEN) {
          socket.send(JSON.stringify(event));
        }
      });

      socket.on('message', (raw) => {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        try {
          const msg = JSON.parse(text) as { type?: unknown; data?: unknown; cols?: unknown; rows?: unknown };
          if (msg.type === 'input' && typeof msg.data === 'string') {
            ptyManager.write(ptyId, msg.data);
          } else if (
            msg.type === 'resize' &&
            typeof msg.cols === 'number' &&
            typeof msg.rows === 'number'
          ) {
            ptyManager.resize(ptyId, Math.max(10, Math.floor(msg.cols)), Math.max(4, Math.floor(msg.rows)));
          }
        } catch {
          // Ignore malformed control frames
        }
      });

      socket.on('close', () => {
        unsubscribe();
      });
    },
  );

  app.get<{ Querystring: { ticket?: string; sessionId?: string; afterSeq?: string } }>(
    '/v1/events/ws',
    { websocket: true },
    (socket, request) => {
      const ticketAuth = ticketManager.consumeWithPrincipal(request.query.ticket);
      if (!ticketAuth.valid) {
        socket.close(4401, 'UNAUTHORIZED');
        return;
      }
      const sessionId = request.query.sessionId;
      if (!sessionId) {
        socket.close(4400, 'SESSION_ID_REQUIRED');
        return;
      }

      (socket as WebSocket & { __sapcodePrincipalId?: string }).__sapcodePrincipalId =
        ticketAuth.principalId;

      const afterSeqRaw = Number(request.query.afterSeq ?? '0');
      let lastDeliveredSeq = Number.isFinite(afterSeqRaw) && afterSeqRaw >= 0 ? Math.floor(afterSeqRaw) : 0;
      let subs = sessionSubscribers.get(sessionId);
      if (!subs) {
        subs = new Set();
        sessionSubscribers.set(sessionId, subs);
      }
      subs.add(socket);

      const backlogBuffer: EventEnvelopeV1[] = [];
      let replayDone = false;

      void storage
        .listEventsAfter(sessionId, lastDeliveredSeq)
        .then((missed) => {
          for (const ev of missed) {
            if (ev.seq > lastDeliveredSeq) {
              lastDeliveredSeq = ev.seq;
              socket.send(JSON.stringify(ev));
            }
          }
          replayDone = true;
          for (const buffered of backlogBuffer) {
            if (buffered.seq > lastDeliveredSeq) {
              lastDeliveredSeq = buffered.seq;
              socket.send(JSON.stringify(buffered));
            }
          }
          backlogBuffer.length = 0;
        })
        .catch(() => {
          socket.close(1011, 'REPLAY_FAILED');
        });

      const originalSend = socket.send.bind(socket);
      // Tag socket with a helper for deduplicated live delivery during initial replay
      (socket as WebSocket & { __sapcodeDeliver?: (ev: EventEnvelopeV1) => void }).__sapcodeDeliver = (
        ev: EventEnvelopeV1,
      ) => {
        if (!replayDone) {
          backlogBuffer.push(ev);
          return;
        }
        if (ev.seq > lastDeliveredSeq) {
          lastDeliveredSeq = ev.seq;
          originalSend(JSON.stringify(ev));
        }
      };

      socket.on('close', () => {
        subs?.delete(socket);
        if (subs && subs.size === 0) {
          sessionSubscribers.delete(sessionId);
        }
      });
    },
  );

  let baseUrl = '';
  let wsBaseUrl = '';
  let boundPort: number | undefined;

  if (options.socketPath) {
    if (fs.existsSync(options.socketPath)) {
      fs.rmSync(options.socketPath, { force: true });
    }
    await app.listen({ path: options.socketPath });
    fs.chmodSync(options.socketPath, 0o600);
    baseUrl = `unix://${options.socketPath}`;
    wsBaseUrl = `ws+unix://${options.socketPath}`;
  } else {
    const host = options.host ?? '127.0.0.1';
    const port = options.port ?? 0;
    const address = await app.listen({ host, port });
    const parsedUrl = new URL(address);
    boundPort = Number(parsedUrl.port);
    baseUrl = `http://${host}:${boundPort}`;
    wsBaseUrl = `ws://${host}:${boundPort}`;
  }

  return {
    app,
    storage,
    outputHub,
    agentRegistry,
    ptyManager,
    sessionRunner,
    orchestrator,
    workflowEngine,
    recoveredSessions,
    token,
    baseUrl,
    wsBaseUrl,
    ...(options.socketPath !== undefined ? { socketPath: options.socketPath } : {}),
    ...(boundPort !== undefined ? { port: boundPort } : {}),
    async close() {
      await workflowEngine.close();
      await orchestrator.cancelAll();
      await sessionRunner.emergencyStopAll();
      await ptyManager.close();
      for (const subs of sessionSubscribers.values()) {
        for (const ws of subs) {
          ws.close(1001, 'SERVER_SHUTDOWN');
        }
      }
      sessionSubscribers.clear();
      await app.close();
      await storage.close();
      if (options.socketPath && fs.existsSync(options.socketPath)) {
        fs.rmSync(options.socketPath, { force: true });
      }
    },
  };
}

function broadcastSessionEvent(
  registry: Map<string, Set<WebSocket>>,
  sessionId: string,
  event: EventEnvelopeV1,
): void {
  const subs = registry.get(sessionId);
  if (!subs) return;
  for (const ws of subs) {
    const tagged = ws as WebSocket & { __sapcodeDeliver?: (ev: EventEnvelopeV1) => void };
    if (tagged.__sapcodeDeliver) {
      tagged.__sapcodeDeliver(event);
    } else if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(event));
    }
  }
}
