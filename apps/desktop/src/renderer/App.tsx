import React, { useEffect, useRef, useState } from 'react';
import { EditorView, basicSetup } from 'codemirror';
import { javascript } from '@codemirror/lang-javascript';
import type { EventEnvelopeV1, HealthResponse, Project, Session } from '@sapcode/contracts';

interface DesktopCoreConnection {
  readonly baseUrl: string;
  readonly wsBaseUrl: string;
  readonly token: string;
  readonly corePid: number;
}

declare global {
  interface Window {
    sapcodeDesktop?: {
      getCoreConnection(): Promise<DesktopCoreConnection>;
      notifyReady(payload: { readonly healthOk: boolean }): void;
    };
  }
}

export function App(): React.ReactElement {
  const [conn, setConn] = useState<DesktopCoreConnection | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [events, setEvents] = useState<EventEnvelopeV1[]>([]);
  const [projectName, setProjectName] = useState('Local Workspace');
  const [projectPath, setProjectPath] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!editorRef.current) return;
    const view = new EditorView({
      doc: '// SapCode Phase 01 Foundation (CodeMirror 6 + Strict TypeScript)\nexport const status = "ready";\n',
      extensions: [basicSetup, javascript({ typescript: true })],
      parent: editorRef.current,
    });
    return () => view.destroy();
  }, []);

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

      const healthRes = await fetch(`${c.baseUrl}/v1/health`, {
        headers: { authorization: `Bearer ${c.token}` },
      });
      const healthData = (await healthRes.json()) as HealthResponse;
      if (!active) return;
      setHealth(healthData);

      const projRes = await fetch(`${c.baseUrl}/v1/projects`, {
        headers: { authorization: `Bearer ${c.token}` },
      });
      const projList = (await projRes.json()) as Project[];
      if (!active) return;
      setProjects(projList);
      if (projList[0]) {
        setSelectedProjectId(projList[0].id);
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

  useEffect(() => {
    if (!conn || !selectedProjectId) return;
    const activeConn = conn;
    void fetch(`${activeConn.baseUrl}/v1/projects/${selectedProjectId}/sessions`, {
      headers: { authorization: `Bearer ${activeConn.token}` },
    })
      .then((r) => r.json() as Promise<Session[]>)
      .then((list) => {
        setSessions(list);
        if (list[0]) setSelectedSessionId(list[0].id);
      })
      .catch((err: unknown) => setErrorMsg(err instanceof Error ? err.message : String(err)));
  }, [conn, selectedProjectId]);

  useEffect(() => {
    if (!conn || !selectedSessionId) return;
    const activeConn = conn;
    let ws: WebSocket | null = null;
    let closed = false;

    async function connectWs(): Promise<void> {
      const tRes = await fetch(`${activeConn.baseUrl}/v1/auth/ws-ticket`, {
        method: 'POST',
        headers: { authorization: `Bearer ${activeConn.token}` },
      });
      const { ticket } = (await tRes.json()) as { ticket: string };
      if (closed) return;
      setEvents([]);
      ws = new WebSocket(
        `${activeConn.wsBaseUrl}/v1/events/ws?ticket=${encodeURIComponent(ticket)}&sessionId=${encodeURIComponent(selectedSessionId)}&afterSeq=0`,
      );
      ws.onmessage = (msg) => {
        const ev = JSON.parse(String(msg.data)) as EventEnvelopeV1;
        setEvents((prev) => (prev.some((p) => p.seq === ev.seq) ? prev : [...prev, ev]));
      };
    }

    void connectWs().catch((err: unknown) => setErrorMsg(err instanceof Error ? err.message : String(err)));
    return () => {
      closed = true;
      ws?.close();
    };
  }, [conn, selectedSessionId]);

  async function handleCreateProject(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!conn) return;
    setErrorMsg(null);
    const res = await fetch(`${conn.baseUrl}/v1/projects`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${conn.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: projectName, rootPath: projectPath }),
    });
    if (!res.ok) {
      const body = (await res.json()) as { message?: string; error?: string };
      setErrorMsg(body.message ?? body.error ?? 'Failed to create project');
      return;
    }
    const created = (await res.json()) as Project;
    setProjects((prev) => [created, ...prev]);
    setSelectedProjectId(created.id);
  }

  return (
    <div className="layout">
      <header className="topbar">
        <strong>SapCode</strong>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <span className="badge" aria-label="Core connection status">
            Core: {health?.ok ? `Connected (PID ${health.pid})` : 'Connecting...'}
          </span>
          <span className="badge" aria-label="Isolation strength">
            Isolation: protocol_gated
          </span>
        </div>
      </header>

      <aside className="panel" aria-label="Projects and Sessions">
        <h2>Projects</h2>
        <form onSubmit={(e) => void handleCreateProject(e)}>
          <input
            className="input"
            aria-label="Project name"
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            placeholder="Project name"
          />
          <input
            className="input"
            aria-label="Repository root path"
            value={projectPath}
            onChange={(e) => setProjectPath(e.target.value)}
            placeholder="/path/to/repo"
          />
          <button className="btn" type="submit">
            Add Project
          </button>
        </form>

        <div style={{ marginTop: '12px' }}>
          {projects.map((p) => (
            <button
              key={p.id}
              type="button"
              className="card"
              style={{ width: '100%', textAlign: 'left', color: 'inherit', cursor: 'pointer' }}
              onClick={() => setSelectedProjectId(p.id)}
            >
              <div>{p.name}</div>
              <small style={{ color: 'var(--text-muted)' }}>{p.rootPath}</small>
            </button>
          ))}
        </div>

        <h3>Sessions</h3>
        {sessions.map((s) => (
          <div key={s.id} className="card">
            <div>{s.title}</div>
            <small style={{ color: 'var(--text-muted)' }}>
              {s.status} · {s.policyProfile}
            </small>
          </div>
        ))}
      </aside>

      <main className="panel" aria-label="Session Event Stream">
        <h2>Event Stream</h2>
        {errorMsg && (
          <div role="alert" className="card" style={{ borderColor: 'var(--warn)' }}>
            {errorMsg}
          </div>
        )}
        {events.length === 0 ? (
          <p style={{ color: 'var(--text-muted)' }}>No events yet. Detached core is ready for Phase 02 adapters.</p>
        ) : (
          events.map((ev) => (
            <div key={ev.eventId} className="card">
              <code>
                #{ev.seq} {ev.type}
              </code>
              <pre style={{ margin: '6px 0 0', fontSize: '12px' }}>{JSON.stringify(ev.payload)}</pre>
            </div>
          ))
        )}
      </main>

      <section className="panel" aria-label="Code Editor">
        <h2>Editor (CodeMirror 6)</h2>
        <div ref={editorRef} className="editor-host" />
      </section>
    </div>
  );
}
