import React, { useState } from 'react';
import type { AgentDescriptor, Project, Session, WorktreeInfo } from '@sapcode/contracts';

interface SidebarProps {
  readonly projects: readonly Project[];
  readonly selectedProjectId: string;
  readonly selectedProjectRootPath: string;
  readonly onSelectProject: (projectId: string) => void;
  readonly onCreateProject: (name: string, rootPath: string) => Promise<void>;
  readonly worktrees: readonly WorktreeInfo[];
  readonly onCreateWorktree: (branchName: string, worktreePath: string) => Promise<void>;
  readonly onRemoveWorktree: (worktreePath: string, force: boolean) => Promise<void>;
  readonly sessions: readonly Session[];
  readonly selectedSessionId: string;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onCreateSession: (title: string, runtimeId: string) => Promise<void>;
  readonly agents: readonly AgentDescriptor[];
}

export function Sidebar(props: SidebarProps): React.ReactElement {
  const [projName, setProjName] = useState('Local Workspace');
  const [projPath, setProjPath] = useState('');
  const [sessionTitle, setSessionTitle] = useState('New Session');
  const [selectedRuntime, setSelectedRuntime] = useState(
    props.agents[0]?.runtimeId ?? 'codex',
  );
  const [wtBranch, setWtBranch] = useState('');
  const [wtPath, setWtPath] = useState('');
  const [dirtyConfirmPath, setDirtyConfirmPath] = useState<string | null>(null);

  const effectiveRuntime =
    props.agents.some((a) => a.runtimeId === selectedRuntime)
      ? selectedRuntime
      : (props.agents[0]?.runtimeId ?? selectedRuntime);

  return (
    <aside className="panel sidebar" aria-label="Workspace navigation">
      <section className="sidebar-section">
        <div className="section-header">Projects</div>
        <form
          className="stack-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!projPath.trim()) return;
            void props.onCreateProject(projName.trim() || 'Workspace', projPath.trim()).then(() => {
              setProjPath('');
            });
          }}
        >
          <input
            aria-label="Project name"
            placeholder="Name"
            value={projName}
            onChange={(e) => setProjName(e.target.value)}
          />
          <input
            aria-label="Project root path"
            placeholder="/path/to/repo"
            value={projPath}
            onChange={(e) => setProjPath(e.target.value)}
          />
          <button type="submit" className="btn-primary">
            Add Project
          </button>
        </form>
        <div className="item-list">
          {props.projects.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`list-item ${p.id === props.selectedProjectId ? 'active' : ''}`}
              onClick={() => props.onSelectProject(p.id)}
            >
              <div className="item-title">{p.name}</div>
              <div className="item-sub">{p.rootPath}</div>
            </button>
          ))}
        </div>
      </section>

      {props.selectedProjectId ? (
        <>
          <section className="sidebar-section">
            <div className="section-header">Sessions</div>
            <form
              className="stack-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!sessionTitle.trim()) return;
                void props.onCreateSession(sessionTitle.trim(), effectiveRuntime);
              }}
            >
              <input
                aria-label="Session title"
                placeholder="Session title"
                value={sessionTitle}
                onChange={(e) => setSessionTitle(e.target.value)}
              />
              <select
                aria-label="Agent runtime"
                value={effectiveRuntime}
                onChange={(e) => setSelectedRuntime(e.target.value)}
              >
                {props.agents.length === 0 ? (
                  <option value="codex">codex</option>
                ) : (
                  props.agents.map((a) => (
                    <option key={a.runtimeId} value={a.runtimeId}>
                      {a.displayName} ({a.health.status})
                    </option>
                  ))
                )}
              </select>
              <button type="submit" className="btn-secondary">
                New Session
              </button>
            </form>
            <div className="item-list">
              {props.sessions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`list-item ${s.id === props.selectedSessionId ? 'active' : ''}`}
                  onClick={() => props.onSelectSession(s.id)}
                >
                  <div className="item-row">
                    <span className="item-title">{s.title}</span>
                    <span className={`status-pill status-${s.status}`}>{s.status}</span>
                  </div>
                  <div className="item-sub">
                    {s.runtimeId} · seq {s.lastSeq}
                  </div>
                </button>
              ))}
            </div>
          </section>

          <section className="sidebar-section">
            <div className="section-header">Worktrees ({props.worktrees.length})</div>
            <form
              className="stack-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!wtBranch.trim() || !wtPath.trim()) return;
                void props.onCreateWorktree(wtBranch.trim(), wtPath.trim()).then(() => {
                  setWtBranch('');
                  setWtPath('');
                });
              }}
            >
              <input
                aria-label="Worktree branch"
                placeholder="feat/new-branch"
                value={wtBranch}
                onChange={(e) => setWtBranch(e.target.value)}
              />
              <input
                aria-label="Worktree path"
                placeholder="/tmp/wt-branch"
                value={wtPath}
                onChange={(e) => setWtPath(e.target.value)}
              />
              <button type="submit" className="btn-secondary">
                Create Worktree
              </button>
            </form>
            <div className="item-list">
              {props.worktrees.map((wt) => {
                const isMain = wt.path === props.selectedProjectRootPath;
                return (
                  <div key={wt.path} className="worktree-card">
                    <div className="item-row">
                      <span className="item-title">{wt.branch ?? 'detached'}</span>
                      {wt.locked ? (
                        <span className="status-pill status-awaiting_approval">locked</span>
                      ) : isMain ? (
                        <span className="status-pill">main</span>
                      ) : null}
                    </div>
                    <div className="item-sub">{wt.path}</div>
                    {!isMain ? (
                      <div className="wt-actions">
                        {dirtyConfirmPath === wt.path ? (
                          <>
                            <span className="warn-text">Dirty! Force remove?</span>
                            <button
                              type="button"
                              className="btn-danger btn-xs"
                              onClick={() => {
                                setDirtyConfirmPath(null);
                                void props.onRemoveWorktree(wt.path, true);
                              }}
                            >
                              Force
                            </button>
                            <button
                              type="button"
                              className="btn-secondary btn-xs"
                              onClick={() => setDirtyConfirmPath(null)}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            onClick={() => {
                              void props.onRemoveWorktree(wt.path, false).catch(() => {
                                setDirtyConfirmPath(wt.path);
                              });
                            }}
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        </>
      ) : null}

      <section className="sidebar-section">
        <div className="section-header">Agents Health</div>
        <div className="item-list">
          {props.agents.map((a) => (
            <div key={a.runtimeId} className="agent-row" title={a.health.diagnostic ?? a.health.status}>
              <span className={`health-dot health-${a.health.status}`} />
              <span className="agent-name">{a.runtimeId}</span>
              <span className="item-sub">{a.health.version ?? a.health.status}</span>
            </div>
          ))}
        </div>
      </section>
    </aside>
  );
}
