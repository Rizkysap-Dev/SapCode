import crypto from 'node:crypto';
import fs from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import {
  AppendEventInputSchema,
  CreateProjectInputSchema,
  CreateSessionInputSchema,
  CreateWorktreeInputSchema,
  type EventEnvelopeV1,
  HealthResponseSchema,
  RemoveWorktreeInputSchema,
  SessionStatusSchema,
} from '@sapcode/contracts';
import { AgentRegistry } from '@sapcode/agent-core';
import {
  ClaudeCodeCliAdapter,
  CodexAppServerAdapter,
  StrictAcpAdapter,
} from '@sapcode/agent-adapters';
import {
  createHiddenCheckpoint,
  createWorktree,
  getGitDiff,
  getGitStatus,
  GitOperationError,
  listHiddenCheckpoints,
  listWorktrees,
  removeWorktree,
} from '@sapcode/git';
import { assertPathWithinRoot, PathSecurityError } from '@sapcode/security';
import { StorageClient } from '@sapcode/storage';
import { isAllowedOrigin, verifyBearerToken, WsTicketManager } from './auth.js';
import { CommandOutputHub } from './command-output-hub.js';

export interface CoreServerOptions {
  readonly dbPath: string;
  readonly token?: string;
  readonly host?: string;
  readonly port?: number;
  readonly socketPath?: string;
  readonly allowedOrigins?: readonly string[];
  readonly version?: string;
  readonly agentRegistry?: AgentRegistry;
}

export interface CoreServerHandle {
  readonly app: FastifyInstance;
  readonly storage: StorageClient;
  readonly outputHub: CommandOutputHub;
  readonly agentRegistry: AgentRegistry;
  readonly token: string;
  readonly baseUrl: string;
  readonly wsBaseUrl: string;
  readonly socketPath?: string;
  readonly port?: number;
  close(): Promise<void>;
}

function createDefaultAgentRegistry(): AgentRegistry {
  const registry = new AgentRegistry();
  registry.register(new CodexAppServerAdapter());
  registry.register(new ClaudeCodeCliAdapter());
  registry.register(
    new StrictAcpAdapter({
      runtimeId: 'gemini',
      displayName: 'Google Gemini CLI (ACP)',
      command: 'gemini',
      args: ['--acp'],
    }),
  );
  registry.register(
    new StrictAcpAdapter({
      runtimeId: 'opencode',
      displayName: 'OpenCode (ACP)',
      command: 'opencode',
      args: ['acp'],
    }),
  );
  return registry;
}

export async function startCoreServer(options: CoreServerOptions): Promise<CoreServerHandle> {
  const token = options.token ?? crypto.randomBytes(32).toString('hex');
  const version = options.version ?? '0.1.0';
  const startedAt = Date.now();
  const allowedOrigins = new Set(
    options.allowedOrigins ?? ['file://', 'app://sapcode', 'http://127.0.0.1:5173', 'http://localhost:5173'],
  );

  const storage = new StorageClient(options.dbPath);
  const outputHub = new CommandOutputHub();
  const agentRegistry = options.agentRegistry ?? createDefaultAgentRegistry();
  const ticketManager = new WsTicketManager();
  const sessionSubscribers = new Map<string, Set<WebSocket>>();

  const app = Fastify({ logger: false });
  await app.register(websocket);

  app.addHook('onRequest', async (request, reply) => {
    if (!isAllowedOrigin(request.headers.origin, allowedOrigins)) {
      return reply.code(403).send({ error: 'ORIGIN_FORBIDDEN' });
    }
    const urlPath = request.url.split('?')[0];
    if (urlPath === '/v1/events/ws') {
      // WebSocket route authenticates via single-use ticket during handler check
      return;
    }
    if (!verifyBearerToken(request.headers.authorization, token)) {
      return reply.code(401).send({ error: 'UNAUTHORIZED' });
    }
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

  app.post('/v1/auth/ws-ticket', async () => {
    return ticketManager.issue();
  });

  app.get('/v1/agents', async () => {
    return agentRegistry.listDescriptors();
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
        await storage.recordAudit({
          actor: 'local-owner',
          action: 'git.worktree.create',
          target: wt.path,
          decision: 'allow',
          correlationId: request.id,
        });
        return reply.code(201).send(wt);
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

  app.get<{ Querystring: { ticket?: string; sessionId?: string; afterSeq?: string } }>(
    '/v1/events/ws',
    { websocket: true },
    (socket, request) => {
      if (!ticketManager.consume(request.query.ticket)) {
        socket.close(4401, 'UNAUTHORIZED');
        return;
      }
      const sessionId = request.query.sessionId;
      if (!sessionId) {
        socket.close(4400, 'SESSION_ID_REQUIRED');
        return;
      }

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
    token,
    baseUrl,
    wsBaseUrl,
    ...(options.socketPath !== undefined ? { socketPath: options.socketPath } : {}),
    ...(boundPort !== undefined ? { port: boundPort } : {}),
    async close() {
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
