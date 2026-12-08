import React, { useEffect, useMemo, useState } from 'react';
import type {
  AgentDescriptor,
  EventEnvelopeV1,
  HealthResponse,
  Project,
  Session,
  WorktreeInfo,
} from '@sapcode/contracts';
import { CoreApiClient, type DesktopCoreConnection } from './api.js';
import { ChatPanel } from './components/ChatPanel.js';
import { Sidebar } from './components/Sidebar.js';
import { WorkspaceDrawer } from './components/WorkspaceDrawer.js';

export function App(): React.ReactElement {
  const [conn, setConn] = useState<DesktopCoreConnection | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [agents, setAgents] = useState<AgentDescriptor[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [worktrees, setWorktrees] = useState<WorktreeInfo[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [events, setEvents] = useState<EventEnvelopeV1[]>([]);
  const [activePtyId, setActivePtyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const api = useMemo(() => (conn ? new CoreApiClient(conn) : null), [conn]);

  useEffect(() => {
    let active = true;
    async function init(): Promise<void> {
      const bridge = window.sapcodeDesktop;
      if (!bridge) {
        setErrorMsg('Desktop preload bridge unavailable');
        return;
      }
      const c = await bridge.getCoreConnection();
      if (!active) return;
      setConn(c);
      const client = new CoreApiClient(c);

      const [healthData, agentList, projectList] = await Promise.all([
        client.getHealth(),
        client.listAgents(),
        client.listProjects(),
      ]);
      if (!active) return;

      setHealth(healthData);
      setAgents(agentList);
      setProjects(projectList);
      if (projectList[0]) {
        setSelectedProjectId(projectList[0].id);
      }
      bridge.notifyReady({ healthOk: healthData.ok });
    }

    void init().catch((err: unknown) => {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      window.sapcodeDesktop?.notifyReady({ healthOk: false });
    });

    return () => {
      active = false;
    };
  }, []);

  async function refreshProjectData(client: CoreApiClient, projectId: string): Promise<void> {
    const [sessionList, wtList] = await Promise.all([
      client.listSessions(projectId),
      client.listWorktrees(projectId).catch(() => []),
    ]);
    setSessions(sessionList);
    setWorktrees(wtList);
    setSelectedSessionId((prev) =>
      sessionList.some((s) => s.id === prev) ? prev : (sessionList[0]?.id ?? ''),
    );
  }

  useEffect(() => {
    if (!api || !selectedProjectId) return;
    void refreshProjectData(api, selectedProjectId).catch((err: unknown) =>
      setErrorMsg(err instanceof Error ? err.message : String(err)),
    );
  }, [api, selectedProjectId]);

  useEffect(() => {
    if (!api || !selectedSessionId) {
      setEvents([]);
      return;
    }
    const client = api;
    let active = true;
    let ws: WebSocket | null = null;

    async function subscribe(): Promise<void> {
      const initial = await client.listEvents(selectedSessionId);
      if (!active) return;
      setEvents(initial);
      const lastSeq = initial[initial.length - 1]?.seq ?? 0;

      const ticket = await client.issueWsTicket();
      if (!active) return;

      ws = new WebSocket(
        `${client.wsBaseUrl}/v1/events/ws?ticket=${ticket.ticket}&sessionId=${encodeURIComponent(selectedSessionId)}&afterSeq=${lastSeq}`,
      );
      ws.onmessage = (msg) => {
        if (!active) return;
        const ev = JSON.parse(String(msg.data)) as EventEnvelopeV1;
        setEvents((prev) => (prev.some((e) => e.eventId === ev.eventId) ? prev : [...prev, ev]));
        if (ev.type === 'session.status' && typeof ev.payload.status === 'string') {
          const nextStatus = ev.payload.status as Session['status'];
          setSessions((prev) =>
            prev.map((s) =>
              s.id === ev.sessionId ? { ...s, status: nextStatus, lastSeq: ev.seq } : s,
            ),
          );
        }
      };
    }

    void subscribe().catch((err: unknown) =>
      setErrorMsg(err instanceof Error ? err.message : String(err)),
    );

    return () => {
      active = false;
      ws?.close();
    };
  }, [api, selectedSessionId]);

  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? null;
  const activeSession = sessions.find((s) => s.id === selectedSessionId) ?? null;

  return (
    <div className="layout">
      <header className="topbar">
        <div className="brand">
          <strong>SapCode</strong> · Local-First AI Workspace
        </div>
        <div className="header-actions">
          <span className="badge">
            <span className={`dot ${health?.ok ? 'ok' : ''}`} />
            {health?.ok ? `Core PID ${conn?.corePid ?? '?'} Ready` : 'Connecting Core...'}
          </span>
          <button
            type="button"
            className="btn-danger"
            disabled={!api}
            onClick={() => {
              if (!api) return;
              void api
                .emergencyStop()
                .then(() => {
                  setActivePtyId(null);
                  if (selectedProjectId) {
                    return refreshProjectData(api, selectedProjectId);
                  }
                  return undefined;
                })
                .catch((err: unknown) => setErrorMsg(err instanceof Error ? err.message : String(err)));
            }}
          >
            Emergency Stop
          </button>
        </div>
      </header>

      <Sidebar
        projects={projects}
        selectedProjectId={selectedProjectId}
        selectedProjectRootPath={activeProject?.rootPath ?? ''}
        onSelectProject={setSelectedProjectId}
        onCreateProject={async (name, rootPath) => {
          if (!api) return;
          setErrorMsg(null);
          try {
            const created = await api.createProject(name, rootPath);
            setProjects((prev) => [created, ...prev]);
            setSelectedProjectId(created.id);
          } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
          }
        }}
        worktrees={worktrees}
        onCreateWorktree={async (branchName, worktreePath) => {
          if (!api || !selectedProjectId) return;
          setErrorMsg(null);
          try {
            await api.createWorktree(selectedProjectId, branchName, worktreePath);
            await refreshProjectData(api, selectedProjectId);
          } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
          }
        }}
        onRemoveWorktree={async (worktreePath, force) => {
          if (!api || !selectedProjectId) return;
          setErrorMsg(null);
          try {
            await api.removeWorktree(selectedProjectId, worktreePath, force);
            await refreshProjectData(api, selectedProjectId);
          } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
            throw err;
          }
        }}
        sessions={sessions}
        selectedSessionId={selectedSessionId}
        onSelectSession={setSelectedSessionId}
        onCreateSession={async (title, runtimeId) => {
          if (!api || !selectedProjectId) return;
          setErrorMsg(null);
          try {
            const created = await api.createSession(selectedProjectId, { title, runtimeId });
            setSessions((prev) => [created, ...prev]);
            setSelectedSessionId(created.id);
          } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
          }
        }}
        agents={agents}
      />

      <ChatPanel
        session={activeSession}
        events={events}
        agents={agents}
        onSendTurn={async (prompt) => {
          if (!api || !activeSession) return;
          setErrorMsg(null);
          try {
            await api.sendTurn(activeSession.id, { prompt });
          } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
          }
        }}
        onRespondApproval={async (approvalId, actionDigest, decision) => {
          if (!api || !activeSession) return;
          setErrorMsg(null);
          try {
            await api.respondApproval(activeSession.id, {
              approvalId,
              actionDigest,
              decision,
              decidedBy: 'user',
            });
          } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
          }
        }}
        onCancelSession={async () => {
          if (!api || !activeSession) return;
          setErrorMsg(null);
          try {
            await api.cancelSession(activeSession.id);
          } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
          }
        }}
        onRecoverSession={async () => {
          if (!api || !activeSession) return;
          setErrorMsg(null);
          try {
            await api.recoverSession(activeSession.id);
          } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
          }
        }}
        onHandoffSession={async (targetRuntimeId) => {
          if (!api || !activeSession || !selectedProjectId) return;
          setErrorMsg(null);
          try {
            const bundle = await api.createHandoff(activeSession.id, { targetRuntimeId });
            await refreshProjectData(api, selectedProjectId);
            setSelectedSessionId(bundle.toSessionId);
          } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
          }
        }}
      />

      <WorkspaceDrawer
        api={api}
        project={activeProject}
        agents={agents}
        ptyId={activePtyId}
        onPtyCreated={setActivePtyId}
        onPtyClosed={() => setActivePtyId(null)}
        onError={setErrorMsg}
      />

      {errorMsg ? (
        <div className="error-toast" role="alert">
          <span>{errorMsg}</span>
          <button type="button" className="btn-secondary btn-xs" onClick={() => setErrorMsg(null)}>
            Dismiss
          </button>
        </div>
      ) : null}
    </div>
  );
}
