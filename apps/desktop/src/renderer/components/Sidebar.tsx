import React, { useState } from 'react';
import type { AgentDescriptor, Project, Session, WorktreeInfo } from '@sapcode/contracts';
import {
  IconBlocks,
  IconBot,
  IconChevronDown,
  IconChevronRight,
  IconDatabase,
  IconDownload,
  IconFolder,
  IconFolderPlus,
  IconGitBranch,
  IconMoon,
  IconPanelLeft,
  IconPencil,
  IconPin,
  IconPlus,
  IconSearch,
  IconSettings,
  IconStop,
  IconSun,
  IconTrash,
  IconWorkflow,
  IconX,
  IconCheck,
  SapCodeMark,
} from './Icons.js';

export type StudioSection =
  | 'workspace'
  | 'workflows'
  | 'agents'
  | 'memory'
  | 'extensions'
  | 'system';

interface SidebarProps {
  readonly width: number;
  readonly isDarwin: boolean;
  readonly section: StudioSection;
  readonly theme: 'dark' | 'light';
  readonly projects: readonly Project[];
  readonly selectedProjectId: string;
  readonly selectedProjectRootPath: string;
  readonly onSelectProject: (projectId: string) => void;
  readonly onPickProjectFolder: () => Promise<void>;
  readonly onCreateProject: (name: string, rootPath: string) => Promise<void>;
  readonly onDeleteProject: (projectId: string) => Promise<void>;
  readonly worktrees: readonly WorktreeInfo[];
  readonly onCreateWorktree: (branchName: string, worktreePath: string) => Promise<void>;
  readonly onRemoveWorktree: (worktreePath: string, force: boolean) => Promise<void>;
  readonly sessions: readonly Session[];
  readonly selectedSessionId: string;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onCreateSession: (title: string, runtimeId: string) => Promise<void>;
  readonly onRenameSession: (sessionId: string, title: string) => Promise<void>;
  readonly onDeleteSession: (sessionId: string) => Promise<void>;
  readonly onSelectSection: (section: StudioSection) => void;
  readonly onOpenPalette: () => void;
  readonly onToggleSidebar: () => void;
  readonly onToggleTheme: () => void;
  readonly onEmergencyStop: () => void;
  readonly onOpenImportExternal?: () => void;
  readonly agents: readonly AgentDescriptor[];
}

export function Sidebar(props: SidebarProps): React.ReactElement {
  const [showManualPath, setShowManualPath] = useState(false);
  const [showNewSessionForm, setShowNewSessionForm] = useState(false);
  const [projName, setProjName] = useState('Local Workspace');
  const [projPath, setProjPath] = useState('');
  const [sessionTitle, setSessionTitle] = useState('');
  const [selectedRuntime, setSelectedRuntime] = useState(
    props.agents.find((a) => a.health.status === 'ready')?.runtimeId ??
      props.agents[0]?.runtimeId ??
      'codex',
  );
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [worktreesOpen, setWorktreesOpen] = useState(false);
  const [wtBranch, setWtBranch] = useState('');
  const [wtPath, setWtPath] = useState('');
  const [dirtyConfirmPath, setDirtyConfirmPath] = useState<string | null>(null);
  const [pinnedSessionIds, setPinnedSessionIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('sapcode:pinned-sessions');
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [showThreadFilter, setShowThreadFilter] = useState(false);
  const [threadSearch, setThreadSearch] = useState('');
  const [threadFilter, setThreadFilter] = useState<'all' | 'pinned' | 'active'>('all');

  function togglePinSession(sessionId: string): void {
    setPinnedSessionIds((prev) => {
      const next = prev.includes(sessionId)
        ? prev.filter((id) => id !== sessionId)
        : [sessionId, ...prev];
      try {
        localStorage.setItem('sapcode:pinned-sessions', JSON.stringify(next));
      } catch {
        // Ignore storage error
      }
      return next;
    });
  }

  const effectiveRuntime =
    props.agents.some((a) => a.runtimeId === selectedRuntime)
      ? selectedRuntime
      : (props.agents[0]?.runtimeId ?? selectedRuntime);

  function submitRename(sessionId: string): void {
    const trimmed = editingTitle.trim();
    if (!trimmed) {
      setEditingSessionId(null);
      return;
    }
    void props.onRenameSession(sessionId, trimmed).finally(() => {
      setEditingSessionId(null);
    });
  }

  return (
    <aside
      className={`quiet-sidebar ${props.isDarwin ? 'darwin' : ''}`}
      style={{ width: `${props.width}px` }}
      aria-label="Workspace navigation"
    >
      <div className="sb-chrome">
        <div className="sb-brand">
          <SapCodeMark size={18} />
          <span className="sb-brand-name">SapCode</span>
        </div>

        <div className="sb-chrome-actions">
          <button
            type="button"
            className="icon-btn"
            title="Command Palette (⌘K)"
            aria-label="Open command palette"
            onClick={props.onOpenPalette}
          >
            <IconSearch size={13} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Collapse Sidebar (⌘B)"
            aria-label="Collapse sidebar"
            onClick={props.onToggleSidebar}
          >
            <IconPanelLeft size={13} />
          </button>
        </div>
      </div>

      <div className="sb-cta-wrap">
        <button
          type="button"
          className="new-thread-btn"
          onClick={() => {
            if (!props.selectedProjectId) {
              void props.onPickProjectFolder();
              return;
            }
            if (showNewSessionForm) {
              setShowNewSessionForm(false);
            } else {
              void props.onCreateSession(`${effectiveRuntime.toUpperCase()} Thread`, effectiveRuntime);
            }
          }}
        >
          <span className="new-thread-left">
            <IconPlus size={13} className="brand-ico" />
            <span>{props.selectedProjectId ? 'New thread' : 'Open repository'}</span>
          </span>
          <kbd className="quiet-kbd">⌘N</kbd>
        </button>
      </div>

      <div className="sb-scroll-tree">
        <section className="sb-group">
          <div className="sb-group-hdr">
            <span className="section-label">Workspaces &amp; threads</span>
            <div className="header-actions" style={{ gap: '2px' }}>
              <button
                type="button"
                className="icon-btn"
                title="Open repository folder..."
                aria-label="Open repository folder"
                onClick={() => void props.onPickProjectFolder()}
              >
                <IconFolderPlus size={12} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Add repository by path"
                aria-label="Toggle manual project path entry"
                onClick={() => setShowManualPath((prev) => !prev)}
              >
                <IconPencil size={11} />
              </button>
            </div>
          </div>

          {showManualPath ? (
            <form
              className="stack-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!projPath.trim()) return;
                void props
                  .onCreateProject(projName.trim() || 'Workspace', projPath.trim())
                  .then(() => {
                    setProjPath('');
                    setShowManualPath(false);
                  });
              }}
            >
              <input
                aria-label="Project name"
                placeholder="Workspace name"
                value={projName}
                onChange={(e) => setProjName(e.target.value)}
              />
              <input
                aria-label="Project root path"
                placeholder="/path/to/repo"
                value={projPath}
                onChange={(e) => setProjPath(e.target.value)}
              />
              <button type="submit" className="btn-secondary btn-xs">
                Add Workspace
              </button>
            </form>
          ) : null}

          <div className="sb-items">
            {props.projects.length === 0 ? (
              <div className="sb-empty-hint">No workspaces yet. Open a local folder.</div>
            ) : (
              props.projects.map((p) => {
                const isProjAct = p.id === props.selectedProjectId;
                return (
                  <div key={p.id} className="sb-project-block">
                    <div className={`sb-row-wrap ${isProjAct ? 'active' : ''}`}>
                      <button
                        type="button"
                        className={`sb-proj-btn ${isProjAct ? 'active' : ''}`}
                        title={p.rootPath}
                        onClick={() => props.onSelectProject(p.id)}
                      >
                        <IconFolder size={13} className={isProjAct ? 'brand-ico' : ''} />
                        <span className="sb-row-title">{p.name}</span>
                      </button>
                      <button
                        type="button"
                        className="icon-btn sb-hover-btn"
                        title="Remove workspace"
                        aria-label={`Remove workspace ${p.name}`}
                        onClick={() => void props.onDeleteProject(p.id)}
                      >
                        <IconTrash size={11} />
                      </button>
                    </div>

                    {isProjAct ? (
                      <div className="sb-nested-threads">
                        <div className="sb-sub-hdr">
                          <span>Threads ({props.sessions.length})</span>
                          <span className="header-actions" style={{ gap: '4px' }}>
                            {props.sessions.length > 0 ? (
                              <button
                                type="button"
                                className={`icon-btn ${showThreadFilter ? 'active' : ''}`}
                                title="Search & filter threads"
                                aria-label="Filter threads"
                                onClick={() => setShowThreadFilter((prev) => !prev)}
                              >
                                <IconSearch size={11} />
                              </button>
                            ) : null}
                            {props.onOpenImportExternal ? (
                              <button
                                type="button"
                                className="icon-btn"
                                title="Import session from Codex or Claude Code"
                                aria-label="Import external CLI session"
                                onClick={props.onOpenImportExternal}
                              >
                                <IconDownload size={11} />
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="icon-btn"
                              title="Configure new thread"
                              aria-label="Toggle custom new thread form"
                              onClick={() => setShowNewSessionForm((prev) => !prev)}
                            >
                              <IconPlus size={11} />
                            </button>
                          </span>
                        </div>

                        {showNewSessionForm ? (
                          <form
                            className="stack-form"
                            onSubmit={(e) => {
                              e.preventDefault();
                              const title =
                                sessionTitle.trim() || `${effectiveRuntime.toUpperCase()} Thread`;
                              void props.onCreateSession(title, effectiveRuntime).then(() => {
                                setSessionTitle('');
                                setShowNewSessionForm(false);
                              });
                            }}
                          >
                            <input
                              aria-label="Session title"
                              placeholder="Thread title..."
                              value={sessionTitle}
                              onChange={(e) => setSessionTitle(e.target.value)}
                            />
                            <div className="header-actions">
                              <select
                                aria-label="Agent runtime"
                                style={{ flex: 1, minWidth: 0 }}
                                value={effectiveRuntime}
                                onChange={(e) => setSelectedRuntime(e.target.value)}
                              >
                                {props.agents.length === 0 ? (
                                  <option value="codex">codex</option>
                                ) : (
                                  props.agents.map((a) => (
                                    <option key={a.runtimeId} value={a.runtimeId}>
                                      {a.runtimeId} ({a.health.status})
                                    </option>
                                  ))
                                )}
                              </select>
                              <button type="submit" className="btn-cta btn-xs">
                                Create
                              </button>
                            </div>
                          </form>
                        ) : null}

                        {showThreadFilter || props.sessions.length > 4 ? (
                          <div className="sb-filter-box">
                            <input
                              aria-label="Filter workspace threads"
                              placeholder="Filter threads..."
                              value={threadSearch}
                              onChange={(e) => setThreadSearch(e.target.value)}
                            />
                            <div className="sb-filter-pills" role="group" aria-label="Thread filter">
                              {(['all', 'pinned', 'active'] as const).map((mode) => (
                                <button
                                  key={mode}
                                  type="button"
                                  className={`sb-filter-pill ${threadFilter === mode ? 'active' : ''}`}
                                  onClick={() => setThreadFilter(mode)}
                                >
                                  {mode === 'all' ? 'All' : mode === 'pinned' ? 'Pinned' : 'Active'}
                                </button>
                              ))}
                            </div>
                          </div>
                        ) : null}

                        {(() => {
                          const attentionSessions = props.sessions.filter(
                            (s) => s.status === 'awaiting_approval',
                          );
                          return attentionSessions.length > 0 ? (
                            <div className="sb-attention-strip">
                              <span className="sb-attention-title mono">
                                Needs Attention ({attentionSessions.length})
                              </span>
                              <div className="sb-attention-actions">
                                {attentionSessions.slice(0, 3).map((att) => (
                                  <button
                                    key={att.id}
                                    type="button"
                                    className="sb-attention-btn"
                                    onClick={() => props.onSelectSession(att.id)}
                                    title={`Jump to approval needed in ${att.title}`}
                                  >
                                    {att.title}
                                  </button>
                                ))}
                              </div>
                            </div>
                          ) : null;
                        })()}

                        {(() => {
                          const q = threadSearch.trim().toLowerCase();
                          const filtered = props.sessions.filter((s) => {
                            if (threadFilter === 'pinned' && !pinnedSessionIds.includes(s.id)) {
                              return false;
                            }
                            if (
                              threadFilter === 'active' &&
                              s.status !== 'running' &&
                              s.status !== 'awaiting_approval' &&
                              s.status !== 'queued'
                            ) {
                              return false;
                            }
                            if (q) {
                              return (
                                s.title.toLowerCase().includes(q) ||
                                s.runtimeId.toLowerCase().includes(q)
                              );
                            }
                            return true;
                          });
                          const ordered = [...filtered].sort((a, b) => {
                            const ap = pinnedSessionIds.includes(a.id) ? 0 : 1;
                            const bp = pinnedSessionIds.includes(b.id) ? 0 : 1;
                            return ap - bp;
                          });
                          return ordered.map((s) => {
                            const isSessAct =
                              props.section === 'workspace' && s.id === props.selectedSessionId;
                            const isPinned = pinnedSessionIds.includes(s.id);
                            return (
                              <div
                                key={s.id}
                                className={`sb-thread-wrap ${isSessAct ? 'active' : ''}`}
                              >
                                {editingSessionId === s.id ? (
                                  <form
                                    className="header-actions"
                                    style={{ flex: 1, padding: '2px 4px' }}
                                    onSubmit={(e) => {
                                      e.preventDefault();
                                      submitRename(s.id);
                                    }}
                                  >
                                    <input
                                      aria-label="Edit session title"
                                      value={editingTitle}
                                      autoFocus
                                      style={{ flex: 1, minWidth: 0 }}
                                      onChange={(e) => setEditingTitle(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Escape') setEditingSessionId(null);
                                      }}
                                    />
                                    <button type="submit" className="icon-btn" aria-label="Save title">
                                      <IconCheck size={12} />
                                    </button>
                                    <button
                                      type="button"
                                      className="icon-btn"
                                      aria-label="Cancel rename"
                                      onClick={() => setEditingSessionId(null)}
                                    >
                                      <IconX size={12} />
                                    </button>
                                  </form>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className={`sb-thread-btn ${isSessAct ? 'active' : ''}`}
                                      onClick={() => props.onSelectSession(s.id)}
                                    >
                                      {isSessAct ? (
                                        <span className="sb-active-bar" />
                                      ) : (
                                        <span className={`sb-status-dot st-${s.status}`} />
                                      )}
                                      <span className="sb-thread-col">
                                        <span className="sb-thread-title">
                                          {isPinned ? (
                                            <span className="sb-pin-indicator" title="Pinned thread">
                                              <IconPin size={10} />
                                            </span>
                                          ) : null}
                                          {s.title}
                                        </span>
                                        <span className="sb-thread-meta">
                                          {s.runtimeId} · {s.status}
                                          {s.status === 'awaiting_approval' ? (
                                            <span className="sb-attention-pill">Approval</span>
                                          ) : null}
                                        </span>
                                      </span>
                                    </button>
                                    <div className="sb-hover-actions">
                                      <button
                                        type="button"
                                        className={`icon-btn ${isPinned ? 'active' : ''}`}
                                        title={isPinned ? 'Unpin thread' : 'Pin thread'}
                                        aria-label={isPinned ? `Unpin session ${s.title}` : `Pin session ${s.title}`}
                                        onClick={() => togglePinSession(s.id)}
                                      >
                                        <IconPin size={11} />
                                      </button>
                                      <button
                                        type="button"
                                        className="icon-btn"
                                        title="Rename thread"
                                        aria-label={`Rename session ${s.title}`}
                                        onClick={() => {
                                          setEditingSessionId(s.id);
                                          setEditingTitle(s.title);
                                        }}
                                      >
                                        <IconPencil size={11} />
                                      </button>
                                      <button
                                        type="button"
                                        className="icon-btn"
                                        title="Delete thread"
                                        aria-label={`Delete session ${s.title}`}
                                        onClick={() => void props.onDeleteSession(s.id)}
                                      >
                                        <IconTrash size={11} />
                                      </button>
                                    </div>
                                  </>
                                )}
                              </div>
                            );
                          });
                        })()}

                        <button
                          type="button"
                          className="sb-wt-toggle"
                          onClick={() => setWorktreesOpen((prev) => !prev)}
                        >
                          <span className="header-actions" style={{ gap: '6px' }}>
                            <IconGitBranch size={11} />
                            <span>Worktrees ({props.worktrees.length})</span>
                          </span>
                          {worktreesOpen ? (
                            <IconChevronDown size={12} />
                          ) : (
                            <IconChevronRight size={12} />
                          )}
                        </button>

                        {worktreesOpen ? (
                          <div className="sb-wt-list">
                            <form
                              className="stack-form"
                              onSubmit={(e) => {
                                e.preventDefault();
                                if (!wtBranch.trim() || !wtPath.trim()) return;
                                void props
                                  .onCreateWorktree(wtBranch.trim(), wtPath.trim())
                                  .then(() => {
                                    setWtBranch('');
                                    setWtPath('');
                                  });
                              }}
                            >
                              <input
                                aria-label="Worktree branch"
                                placeholder="wt/feature-branch"
                                value={wtBranch}
                                onChange={(e) => setWtBranch(e.target.value)}
                              />
                              <input
                                aria-label="Worktree path"
                                placeholder="/tmp/wt-feature"
                                value={wtPath}
                                onChange={(e) => setWtPath(e.target.value)}
                              />
                              <button type="submit" className="btn-secondary btn-xs">
                                Create Worktree
                              </button>
                            </form>

                            {props.worktrees.map((wt) => {
                              const isMain = wt.path === props.selectedProjectRootPath;
                              return (
                                <div key={wt.path} className="sb-wt-card">
                                  <div className="item-row">
                                    <span className="mono" style={{ fontSize: '11px' }}>
                                      {wt.branch ?? 'detached'}
                                    </span>
                                    {isMain ? (
                                      <span className="muted" style={{ fontSize: '10px' }}>
                                        root
                                      </span>
                                    ) : null}
                                  </div>
                                  {!isMain ? (
                                    <div className="wt-actions">
                                      {dirtyConfirmPath === wt.path ? (
                                        <>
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
                                            className="btn-ghost btn-xs"
                                            onClick={() => setDirtyConfirmPath(null)}
                                          >
                                            Cancel
                                          </button>
                                        </>
                                      ) : (
                                        <button
                                          type="button"
                                          className="btn-ghost btn-xs"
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
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>

      <nav className="quiet-utility-nav" aria-label="Studio views">
        {(
          [
            ['workflows', 'Workflows', IconWorkflow],
            ['agents', 'Bots & Swarm', IconBot],
            ['memory', 'Scoped Memory', IconDatabase],
            ['extensions', 'MCP & Models', IconBlocks],
            ['system', 'Settings & Vault', IconSettings],
          ] as const
        ).map(([id, label, IconComp]) => {
          const isA = props.section === id;
          return (
            <button
              key={id}
              type="button"
              className={`quiet-nav-btn ${isA ? 'active' : ''}`}
              onClick={() => props.onSelectSection(id)}
            >
              {isA ? <span className="sb-active-bar" /> : null}
              <IconComp size={13} className={isA ? 'brand-ico' : ''} />
              <span>{label}</span>
            </button>
          );
        })}

        <div className="sb-bottom-tools">
          <div className="util-theme" role="group" aria-label="Theme mode">
            <button
              type="button"
              className={`u-tbtn ${props.theme === 'dark' ? 'on' : ''}`}
              title={props.theme === 'dark' ? 'Switch to Porcelain Light' : 'Switch to Obsidian Dark'}
              aria-label="Toggle color theme"
              onClick={props.onToggleTheme}
            >
              {props.theme === 'dark' ? <IconMoon size={12} /> : <IconSun size={12} />}
            </button>
            <span className="u-tbtn-label mono">
              {props.theme === 'dark' ? 'Dark' : 'Light'}
            </span>
          </div>

          <button
            type="button"
            className="btn-stop-quiet"
            title="Emergency Stop all sessions & PTYs"
            onClick={props.onEmergencyStop}
          >
            <IconStop size={11} />
            <span>Stop All</span>
          </button>
        </div>
      </nav>
    </aside>
  );
}
