import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentDescriptor,
  EventEnvelopeV1,
  FailoverStatusResponse,
  GitStatus,
  HealthResponse,
  PermissionProfile,
  Project,
  ProjectConfigResponse,
  ProjectScript,
  Session,
  SpawnSubAgentInput,
  SubAgentPreset,
  SubAgentRun,
  SubscriptionAccountProfile,
  SubscriptionProviderKind,
  WorktreeInfo,
} from '@sapcode/contracts';
import { CoreApiClient, type DesktopCoreConnection, type SendTurnRequestInput } from './api.js';
import { ChatPanel } from './components/ChatPanel.js';
import { CommandPalette, type CommandPaletteItem } from './components/CommandPalette.js';
import { ExternalImportModal } from './components/ExternalImportModal.js';
import {
  IconBlocks,
  IconBot,
  IconDatabase,
  IconFileCode,
  IconGitBranch,
  IconGitCompare,
  IconGlobe,
  IconMessage,
  IconMoon,
  IconPanelLeft,
  IconPlay,
  IconSearch,
  IconSettings,
  IconSun,
  IconTerminal,
  IconWorkflow,
} from './components/Icons.js';
import { FileExplorerEditor } from './components/FileExplorerEditor.js';
import { WebPreviewPanel } from './components/WebPreviewPanel.js';
import { MultiTabTerminalDock, type PtyTabEntry } from './components/MultiTabTerminalDock.js';
import { Sidebar, type StudioSection } from './components/Sidebar.js';
import { WorkspaceDrawer } from './components/WorkspaceDrawer.js';

export function App(): React.ReactElement {
  const [conn, setConn] = useState<DesktopCoreConnection | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [agents, setAgents] = useState<AgentDescriptor[]>([]);
  const [subscriptionAccounts, setSubscriptionAccounts] = useState<SubscriptionAccountProfile[]>([]);
  const [failoverStatus, setFailoverStatus] = useState<FailoverStatusResponse | null>(null);
  const [subAgentPresets, setSubAgentPresets] = useState<SubAgentPreset[]>([]);
  const [sessionSubAgents, setSessionSubAgents] = useState<SubAgentRun[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [worktrees, setWorktrees] = useState<WorktreeInfo[]>([]);
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [projectConfig, setProjectConfig] = useState<ProjectConfigResponse | null>(null);
  const [fileIndex, setFileIndex] = useState<string[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [events, setEvents] = useState<EventEnvelopeV1[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [section, setSection] = useState<StudioSection>('workspace');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [ideSplitMode, setIdeSplitMode] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'git' | 'files' | 'preview'>('git');
  const [externalOpenReq, setExternalOpenReq] = useState<{
    readonly path: string;
    readonly nonce: number;
  } | null>(null);
  const [searchFocusNonce, setSearchFocusNonce] = useState(0);

  const [ptyDockOpen, setPtyDockOpen] = useState(false);
  const [ptyDockHeight, setPtyDockHeight] = useState(210);
  const [ptyTabs, setPtyTabs] = useState<PtyTabEntry[]>([]);
  const [activePtyId, setActivePtyId] = useState<string | null>(null);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<'commands' | 'files'>('commands');
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return localStorage.getItem('sapcode:theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  const [sidebarWidth, setSidebarWidth] = useState(248);
  const [inspectorWidth, setInspectorWidth] = useState(468);
  const [draggingPane, setDraggingPane] = useState<'sidebar' | 'inspector' | null>(null);

  const dragStartRef = useRef<{ readonly x: number; readonly initialWidth: number }>({
    x: 0,
    initialWidth: 248,
  });
  const projectRefreshSeqRef = useRef(0);

  const api = useMemo(() => (conn ? new CoreApiClient(conn) : null), [conn]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('sapcode:theme', theme);
    } catch {
      // Ignore storage error
    }
  }, [theme]);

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

      const [healthData, agentList, projectList, accountList, foStatus, presetList] = await Promise.all([
        client.getHealth(),
        client.listAgents(),
        client.listProjects(),
        client.listSubscriptionAccounts().catch(() => []),
        client.getFailoverStatus().catch(() => null),
        client.listSubAgentPresets().catch(() => []),
      ]);
      if (!active) return;

      setHealth(healthData);
      setAgents(agentList);
      setSubscriptionAccounts(accountList);
      setFailoverStatus(foStatus);
      setSubAgentPresets(presetList);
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

  const refreshProjectData = useCallback(
    async (client: CoreApiClient, projectId: string): Promise<void> => {
      const reqSeq = ++projectRefreshSeqRef.current;
      const [sessionList, wtList, st, cfg] = await Promise.all([
        client.listSessions(projectId),
        client.listWorktrees(projectId).catch(() => []),
        client.getGitStatus(projectId).catch(() => null),
        client.getProjectConfig(projectId).catch(() => null),
      ]);
      if (reqSeq !== projectRefreshSeqRef.current) {
        return;
      }
      setWorktrees(wtList);
      setGitStatus(st);
      setProjectConfig(cfg);
      setSessions(sessionList);
      setSelectedSessionId((prev) =>
        sessionList.some((s) => s.id === prev) ? prev : (sessionList[0]?.id ?? ''),
      );
    },
    [],
  );

  useEffect(() => {
    if (!api || !selectedProjectId) {
      setSessions([]);
      setWorktrees([]);
      setGitStatus(null);
      setProjectConfig(null);
      setFileIndex([]);
      setSelectedSessionId('');
      return;
    }
    void refreshProjectData(api, selectedProjectId).catch((err: unknown) =>
      setErrorMsg(err instanceof Error ? err.message : String(err)),
    );
  }, [api, selectedProjectId, refreshProjectData]);

  useEffect(() => {
    if (!api || !selectedSessionId) {
      setEvents([]);
      setSessionSubAgents([]);
      return;
    }
    const client = api;
    let active = true;
    let ws: WebSocket | null = null;

    async function subscribe(): Promise<void> {
      const [initial, initialSubs] = await Promise.all([
        client.listEvents(selectedSessionId),
        client.listSessionSubAgents(selectedSessionId).catch(() => []),
      ]);
      if (!active) return;
      setEvents(initial);
      setSessionSubAgents(initialSubs);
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
          const updatedTitle =
            typeof ev.payload.updatedTitle === 'string' && ev.payload.updatedTitle.trim()
              ? ev.payload.updatedTitle.trim()
              : undefined;
          const updatedRuntimeId =
            typeof ev.payload.updatedRuntimeId === 'string' && ev.payload.updatedRuntimeId.trim()
              ? ev.payload.updatedRuntimeId.trim()
              : undefined;
          setSessions((prev) =>
            prev.map((s) =>
              s.id === ev.sessionId
                ? {
                    ...s,
                    status: nextStatus,
                    lastSeq: ev.seq,
                    ...(updatedTitle !== undefined ? { title: updatedTitle } : {}),
                    ...(updatedRuntimeId !== undefined ? { runtimeId: updatedRuntimeId } : {}),
                  }
                : s,
            ),
          );
        }
        if (
          typeof document !== 'undefined' &&
          document.hidden &&
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted'
        ) {
          if (ev.type === 'approval.requested') {
            const toolName =
              typeof ev.payload.tool === 'string' ? ev.payload.tool : 'command approval';
            try {
              new Notification('Approval Needed · SapCode', {
                body: `${toolName} awaits your decision`,
              });
            } catch {
              // Ignore OS notification error
            }
          } else if (ev.type === 'message.completed' && ev.payload.role === 'assistant') {
            const snippet =
              typeof ev.payload.text === 'string'
                ? ev.payload.text.replace(/\s+/gu, ' ').trim().slice(0, 110)
                : 'Agent finished its turn.';
            try {
              new Notification('Turn Completed · SapCode', {
                body: snippet || 'Agent finished its turn.',
              });
            } catch {
              // Ignore OS notification error
            }
          }
        }
        if (ev.type === 'tool.completed' && selectedProjectId) {
          void client.getGitStatus(selectedProjectId).then(setGitStatus).catch(() => undefined);
        }
        if (
          (ev.type === 'tool.started' || ev.type === 'tool.completed') &&
          ev.payload.tool === 'subagent'
        ) {
          void client
            .listSessionSubAgents(selectedSessionId)
            .then((list) => {
              if (active) setSessionSubAgents(list);
            })
            .catch(() => undefined);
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

  useEffect(() => {
    if (!draggingPane) return;
    function onMove(e: MouseEvent): void {
      const delta = e.clientX - dragStartRef.current.x;
      if (draggingPane === 'sidebar') {
        setSidebarWidth(Math.min(360, Math.max(200, dragStartRef.current.initialWidth + delta)));
      } else {
        setInspectorWidth(Math.min(760, Math.max(340, dragStartRef.current.initialWidth - delta)));
      }
    }
    function onUp(): void {
      setDraggingPane(null);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingPane]);

  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? null;
  const activeSession = sessions.find((s) => s.id === selectedSessionId) ?? null;
  const currentBranch = gitStatus?.branch ?? worktrees[0]?.branch ?? 'main';

  const openFileInEditor = useCallback((relativePath: string): void => {
    setSection('workspace');
    setInspectorOpen(true);
    setDrawerTab('files');
    setExternalOpenReq({ path: relativePath, nonce: Date.now() });
  }, []);

  const openQuickFileModal = useCallback((): void => {
    setPaletteMode('files');
    setPaletteOpen(true);
    if (api && selectedProjectId) {
      void api
        .listFileIndex(selectedProjectId)
        .then(setFileIndex)
        .catch(() => undefined);
    }
  }, [api, selectedProjectId]);

  async function handleCreateOrSelectProject(name: string, rootPath: string): Promise<void> {
    if (!api) return;
    setErrorMsg(null);
    const existing = projects.find((p) => p.rootPath === rootPath);
    if (existing) {
      setSelectedProjectId(existing.id);
      setSection('workspace');
      return;
    }
    try {
      const created = await api.createProject(name, rootPath);
      setProjects((prev) => [created, ...prev]);
      setSelectedProjectId(created.id);
      setSection('workspace');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function handlePickProjectFolder(): Promise<void> {
    const bridge = window.sapcodeDesktop;
    if (!bridge?.pickDirectory) return;
    const picked = await bridge.pickDirectory();
    if (!picked.canceled && picked.path) {
      await handleCreateOrSelectProject(picked.name ?? 'Workspace', picked.path);
    }
  }

  async function handleDeleteProject(projectId: string): Promise<void> {
    if (!api) return;
    setErrorMsg(null);
    try {
      await api.deleteProject(projectId);
      const remaining = projects.filter((p) => p.id !== projectId);
      setProjects(remaining);
      if (selectedProjectId === projectId) {
        setSelectedProjectId(remaining[0]?.id ?? '');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleCreateSession(title: string, runtimeId: string): Promise<Session | null> {
    if (!api || !selectedProjectId) return null;
    setErrorMsg(null);
    projectRefreshSeqRef.current += 1;
    try {
      const created = await api.createSession(selectedProjectId, { title, runtimeId });
      setSessions((prev) => [created, ...prev]);
      setSelectedSessionId(created.id);
      setSection('workspace');
      return created;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  async function handleQuickStartSession(runtimeId: string, initialPrompt?: string): Promise<void> {
    const created = await handleCreateSession(`${runtimeId.toUpperCase()} Thread`, runtimeId);
    if (created && initialPrompt && api) {
      try {
        await api.sendTurn(created.id, { prompt: initialPrompt, includeProjectContext: true });
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    }
  }

  const refreshAgents = useCallback((): void => {
    if (!api) return;
    void Promise.all([
      api.listAgents(),
      api.listSubscriptionAccounts().catch(() => []),
    ])
      .then(([agentList, accountList]) => {
        setAgents(agentList);
        setSubscriptionAccounts(accountList);
      })
      .catch((err: unknown) => setErrorMsg(err instanceof Error ? err.message : String(err)));
  }, [api]);

  const handleSwitchSubscriptionAccount = useCallback(
    async (provider: SubscriptionProviderKind, accountId: string | null): Promise<void> => {
      if (!api) return;
      setErrorMsg(null);
      try {
        if (accountId) {
          await api.activateSubscriptionAccount(accountId);
        } else {
          await api.resetSubscriptionAccountDefault(provider);
        }
        const [agentList, accountList] = await Promise.all([
          api.listAgents(),
          api.listSubscriptionAccounts().catch(() => []),
        ]);
        setAgents(agentList);
        setSubscriptionAccounts(accountList);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    },
    [api],
  );

  const handleEmergencyStop = useCallback((): void => {
    if (!api) return;
    void api
      .emergencyStop()
      .then(() => {
        setPtyTabs([]);
        setActivePtyId(null);
        if (selectedProjectId) {
          return refreshProjectData(api, selectedProjectId);
        }
        return undefined;
      })
      .catch((err: unknown) => setErrorMsg(err instanceof Error ? err.message : String(err)));
  }, [api, selectedProjectId, refreshProjectData]);

  const handlePtyCreated = useCallback((ptyId: string): void => {
    setPtyTabs((prev) => {
      if (prev.some((t) => t.id === ptyId)) return prev;
      return [...prev, { id: ptyId, title: `PTY #${prev.length + 1}` }];
    });
    setActivePtyId(ptyId);
    setPtyDockOpen(true);
  }, []);

  const handleStartProviderLogin = useCallback(
    async (runtimeId: string): Promise<void> => {
      if (!api) return;
      setErrorMsg(null);
      try {
        const flow = await api.startAgentLogin(runtimeId);
        if (flow.command && flow.command.length > 0) {
          const targetProjectId = selectedProjectId || projects[0]?.id;
          const cmdText = flow.command
            .map((part) => (/[\s"'$`\\]/u.test(part) ? `'${part.replaceAll("'", "'\\''")}'` : part))
            .join(' ');
          try {
            const spawned = await api.spawnPty({
              ...(targetProjectId ? { projectId: targetProjectId } : {}),
            });
            setPtyTabs((prev) => [
              ...prev,
              { id: spawned.ptyId, title: `Sign In: ${runtimeId}` },
            ]);
            setActivePtyId(spawned.ptyId);
            setPtyDockOpen(true);
            setTimeout(() => {
              void api.writePty(spawned.ptyId, `${cmdText}\n`).catch(() => undefined);
            }, 350);
          } catch {
            if (typeof navigator !== 'undefined' && navigator.clipboard) {
              await navigator.clipboard.writeText(cmdText).catch(() => undefined);
            }
            setErrorMsg(`${flow.instructions} (Command: ${cmdText})`);
          }
          return;
        }
        setErrorMsg(flow.instructions);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    },
    [api, projects, selectedProjectId],
  );

  const handleRunProjectScript = useCallback(
    async (script: ProjectScript): Promise<void> => {
      if (!api || !selectedProjectId) return;
      setErrorMsg(null);
      try {
        const spawned = await api.spawnPty({ projectId: selectedProjectId });
        setPtyTabs((prev) => [...prev, { id: spawned.ptyId, title: script.name }]);
        setActivePtyId(spawned.ptyId);
        setPtyDockOpen(true);
        setTimeout(() => {
          void api.writePty(spawned.ptyId, `${script.command}\n`).catch(() => undefined);
        }, 350);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    },
    [api, selectedProjectId],
  );

  const handleInitProjectConfig = useCallback(async (): Promise<void> => {
    if (!api || !selectedProjectId) return;
    setErrorMsg(null);
    try {
      const saved = await api.saveProjectConfig(selectedProjectId, {
        copyFiles: ['.env.example'],
        worktreeSetupCommands: [],
        scripts: [
          {
            name: 'Dev',
            command: 'pnpm dev',
            runOnWorktreeCreate: false,
          },
          {
            name: 'Test',
            command: 'pnpm test',
            runOnWorktreeCreate: false,
          },
        ],
      });
      setProjectConfig(saved);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }, [api, selectedProjectId]);

  const handlePtyClosed = useCallback((ptyId?: string): void => {
    setPtyTabs((prev) => {
      const target = ptyId ?? activePtyId;
      const next = target ? prev.filter((t) => t.id !== target) : prev;
      setActivePtyId((curr) => (curr === target ? (next[next.length - 1]?.id ?? null) : curr));
      return next;
    });
  }, [activePtyId]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent): void {
      if (e.ctrlKey && e.key === '`') {
        e.preventDefault();
        setPtyDockOpen((prev) => !prev);
        return;
      }
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'k') {
        e.preventDefault();
        setPaletteMode('commands');
        setPaletteOpen((prev) => !prev);
      } else if (e.shiftKey && key === 'f') {
        e.preventDefault();
        setSection('workspace');
        setInspectorOpen(true);
        setDrawerTab('files');
        setSearchFocusNonce((n) => n + 1);
      } else if (key === 'p') {
        e.preventDefault();
        openQuickFileModal();
      } else if (key === 'b') {
        e.preventDefault();
        setSidebarOpen((prev) => !prev);
      } else if (e.key === '\\') {
        e.preventDefault();
        setInspectorOpen((prev) => !prev);
      } else if (key === 'n') {
        e.preventDefault();
        if (selectedProjectId) {
          const ready =
            agents.find((a) => a.health.status === 'ready')?.runtimeId ??
            agents[0]?.runtimeId ??
            'codex';
          void handleCreateSession(`${ready.toUpperCase()} Thread`, ready);
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const commandItems = useMemo<CommandPaletteItem[]>(() => {
    const readyRuntime =
      agents.find((a) => a.health.status === 'ready')?.runtimeId ??
      agents[0]?.runtimeId ??
      'codex';

    return [
      ...(selectedProjectId
        ? [
            {
              id: 'cmd-quick-file',
              category: 'Files',
              label: 'Quick Open File...',
              shortcut: '⌘P',
              description: 'Search workspace file index and open directly in CodeMirror 6.',
              action: openQuickFileModal,
            },
            {
              id: 'cmd-new-session',
              category: 'Thread',
              label: `New ${readyRuntime} Thread`,
              shortcut: '⌘N',
              description: `Start an isolated agent thread in ${activeProject?.name ?? 'project'}.`,
              action: () => void handleCreateSession(`${readyRuntime.toUpperCase()} Thread`, readyRuntime),
            },
            ...(projectConfig?.config?.scripts ?? []).map((sc, idx) => ({
              id: `cmd-script-${idx}-${sc.name}`,
              category: 'Project Script',
              label: `Run Script: ${sc.name}`,
              keywords: sc.command,
              description: sc.command,
              action: () => void handleRunProjectScript(sc),
            })),
            ...(!projectConfig?.exists
              ? [
                  {
                    id: 'cmd-init-sapcode-json',
                    category: 'Workspace',
                    label: 'Initialize sapcode.json repo config',
                    description:
                      'Create sapcode.json with worktree copyFiles, setup hooks, and quick scripts.',
                    action: () => void handleInitProjectConfig(),
                  },
                ]
              : []),
            {
              id: 'cmd-edit-sapcode-json',
              category: 'Workspace',
              label: 'Edit sapcode.json Repo Config',
              description: 'Open visual editor for copyFiles, worktree setup hooks, and quick scripts.',
              action: () => setSection('system'),
            },
          ]
        : []),
      {
        id: 'cmd-open-folder',
        category: 'Workspace',
        label: 'Open Local Repository...',
        description: 'Pick a local Git repository folder to add to SapCode Studio.',
        action: () => void handlePickProjectFolder(),
      },
      {
        id: 'cmd-open-preview',
        category: 'View',
        label: 'Open Local Web Preview',
        description: 'Open embedded sandboxed localhost preview alongside the thread.',
        action: () => {
          setSection('workspace');
          setDrawerTab('preview');
          setInspectorOpen(true);
        },
      },
      {
        id: 'cmd-view-workspace',
        category: 'View',
        label: 'Thread + Split Workbench',
        description: 'Return to agent thread with Combined Diff and File Explorer drawer.',
        action: () => setSection('workspace'),
      },
      {
        id: 'cmd-view-workflows',
        category: 'View',
        label: 'Deterministic Workflows & Quality Gates',
        action: () => setSection('workflows'),
      },
      {
        id: 'cmd-view-agents',
        category: 'View',
        label: 'Bots & Parallel Multi-Agent Swarm',
        action: () => setSection('agents'),
      },
      {
        id: 'cmd-view-arena',
        category: 'View',
        label: 'Open Compare Arena (Multi-Agent)',
        description: 'Run 1 prompt across 2 runtimes in isolated worktrees and apply winner.',
        action: () => setSection('agents'),
      },
      {
        id: 'cmd-view-memory',
        category: 'View',
        label: 'Scoped Memory Center (SQLite FTS5)',
        action: () => setSection('memory'),
      },
      {
        id: 'cmd-view-extensions',
        category: 'View',
        label: 'MCP Servers, Skills & Paired Nodes',
        action: () => setSection('extensions'),
      },
      {
        id: 'cmd-view-system',
        category: 'View',
        label: 'Settings, Telemetry & Redacted Diagnostics',
        action: () => setSection('system'),
      },
      {
        id: 'cmd-view-usage',
        category: 'View',
        label: 'View Global Usage & Quota Dashboard',
        description: 'Inspect SQLite token metrics and live subscription CLI quotas.',
        action: () => setSection('system'),
      },
      {
        id: 'cmd-view-failover',
        category: 'View',
        label: 'Configure AI Auto-Failover Chain',
        description: 'Manage fallback runtimes, cooldowns, and rate-limit auto-switching.',
        action: () => setSection('system'),
      },
      {
        id: 'cmd-toggle-sidebar',
        category: 'Layout',
        label: sidebarOpen ? 'Collapse Left Sidebar' : 'Expand Left Sidebar',
        shortcut: '⌘B',
        action: () => setSidebarOpen((prev) => !prev),
      },
      {
        id: 'cmd-toggle-inspector',
        category: 'Layout',
        label: inspectorOpen ? 'Hide Right Workbench Drawer' : 'Show Right Workbench Drawer',
        shortcut: '⌘\\',
        action: () => {
          setSection('workspace');
          setInspectorOpen((prev) => !prev);
        },
      },
      {
        id: 'cmd-toggle-pty',
        category: 'Layout',
        label: ptyDockOpen ? 'Hide Bottom Rust PTY Dock' : 'Show Bottom Rust PTY Dock',
        shortcut: 'Ctrl+`',
        action: () => setPtyDockOpen((prev) => !prev),
      },
      {
        id: 'cmd-toggle-theme',
        category: 'Appearance',
        label: theme === 'dark' ? 'Switch to Light Porcelain Theme' : 'Switch to Dark Obsidian Theme',
        action: () => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark')),
      },
      {
        id: 'cmd-emergency-stop',
        category: 'Safety',
        label: 'Emergency Stop All Agents & PTYs',
        action: handleEmergencyStop,
      },
      ...projects.map((p) => ({
        id: `cmd-proj-${p.id}`,
        category: 'Project',
        label: `Switch to ${p.name}`,
        keywords: p.rootPath,
        description: p.rootPath,
        action: () => {
          setSelectedProjectId(p.id);
          setSection('workspace');
        },
      })),
    ];
  }, [
    agents,
    activeProject?.name,
    handleEmergencyStop,
    handleInitProjectConfig,
    handleRunProjectScript,
    inspectorOpen,
    openQuickFileModal,
    projectConfig,
    projects,
    ptyDockOpen,
    selectedProjectId,
    sidebarOpen,
    theme,
  ]);

  const isDarwin = conn?.platform === 'darwin';
  const changedCount = gitStatus?.files.length ?? 0;

  const sectionLabelMap: Record<StudioSection, string> = {
    workspace: activeSession?.title ?? 'Studio Launchpad',
    workflows: 'Workflows & Quality Gates',
    agents: 'Bots & Parallel Swarm',
    memory: 'Scoped Memory & Project Context',
    extensions: 'MCP Servers, Skills & Nodes',
    system: 'Settings, Policy & Diagnostics',
  };

  return (
    <div className={`studio-shell ${isDarwin ? 'platform-darwin' : ''}`}>
      <div className="shell-row">
        {sidebarOpen ? (
          <>
            <Sidebar
              width={sidebarWidth}
              isDarwin={isDarwin}
              section={section}
              theme={theme}
              projects={projects}
              selectedProjectId={selectedProjectId}
              selectedProjectRootPath={activeProject?.rootPath ?? ''}
              onSelectProject={(id) => {
                setSelectedProjectId(id);
                setSection('workspace');
              }}
              onPickProjectFolder={handlePickProjectFolder}
              onCreateProject={handleCreateOrSelectProject}
              onDeleteProject={handleDeleteProject}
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
              onSelectSession={(id) => {
                setSelectedSessionId(id);
                setSection('workspace');
              }}
              onCreateSession={async (title, runtimeId) => {
                await handleCreateSession(title, runtimeId);
              }}
              onRenameSession={async (sessionId, title) => {
                if (!api) return;
                setErrorMsg(null);
                try {
                  const updated = await api.updateSession(sessionId, { title });
                  setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
                } catch (err) {
                  setErrorMsg(err instanceof Error ? err.message : String(err));
                }
              }}
              onDeleteSession={async (sessionId) => {
                if (!api) return;
                setErrorMsg(null);
                projectRefreshSeqRef.current += 1;
                try {
                  await api.deleteSession(sessionId);
                  const remaining = sessions.filter((s) => s.id !== sessionId);
                  setSessions(remaining);
                  if (selectedSessionId === sessionId) {
                    setSelectedSessionId(remaining[0]?.id ?? '');
                  }
                } catch (err) {
                  setErrorMsg(err instanceof Error ? err.message : String(err));
                }
              }}
              onSelectSection={setSection}
              onOpenPalette={() => {
                setPaletteMode('commands');
                setPaletteOpen(true);
              }}
              onToggleSidebar={() => setSidebarOpen(false)}
              onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              onEmergencyStop={handleEmergencyStop}
              onOpenImportExternal={() => setImportModalOpen(true)}
              agents={agents}
            />
            <div
              className={`split-handle ${draggingPane === 'sidebar' ? 'dragging' : ''}`}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize sidebar"
              onMouseDown={(e) => {
                dragStartRef.current = { x: e.clientX, initialWidth: sidebarWidth };
                setDraggingPane('sidebar');
              }}
            />
          </>
        ) : (
          <aside className="compact-rail" aria-label="Compact navigation rail">
            <div className="rail-top">
              <button
                type="button"
                className="r-btn"
                title="Expand Sidebar (⌘B)"
                aria-label="Expand sidebar"
                onClick={() => setSidebarOpen(true)}
              >
                <IconPanelLeft size={15} />
              </button>
              <button
                type="button"
                className={`r-btn ${section === 'workspace' && !ideSplitMode ? 'active' : ''}`}
                title="Workspace Chat"
                aria-label="Workspace chat"
                onClick={() => {
                  setSection('workspace');
                  setIdeSplitMode(false);
                }}
              >
                <IconMessage size={15} />
              </button>
              <button
                type="button"
                className={`r-btn ${section === 'workspace' && ideSplitMode ? 'active' : ''}`}
                title="Full-stage IDE Split"
                aria-label="IDE split view"
                onClick={() => {
                  setSection('workspace');
                  setIdeSplitMode(true);
                }}
              >
                <IconFileCode size={15} />
              </button>
              <button
                type="button"
                className={`r-btn ${section === 'workflows' ? 'active' : ''}`}
                title="Workflows DAG"
                aria-label="Workflows"
                onClick={() => setSection('workflows')}
              >
                <IconWorkflow size={15} />
              </button>
              <button
                type="button"
                className={`r-btn ${section === 'agents' ? 'active' : ''}`}
                title="Bots & Swarm"
                aria-label="Bots & Swarm"
                onClick={() => setSection('agents')}
              >
                <IconBot size={15} />
              </button>
              <button
                type="button"
                className={`r-btn ${section === 'memory' ? 'active' : ''}`}
                title="Scoped Memory"
                aria-label="Scoped Memory"
                onClick={() => setSection('memory')}
              >
                <IconDatabase size={15} />
              </button>
              <button
                type="button"
                className={`r-btn ${section === 'extensions' ? 'active' : ''}`}
                title="MCP & Models"
                aria-label="MCP & Models"
                onClick={() => setSection('extensions')}
              >
                <IconBlocks size={15} />
              </button>
            </div>
            <div className="rail-bot">
              <button
                type="button"
                className="r-btn"
                title={theme === 'dark' ? 'Switch to Porcelain Light' : 'Switch to Obsidian Dark'}
                aria-label="Toggle color theme"
                onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              >
                {theme === 'dark' ? <IconMoon size={15} /> : <IconSun size={15} />}
              </button>
              <button
                type="button"
                className={`r-btn ${section === 'system' ? 'active' : ''}`}
                title="Settings & Vault"
                aria-label="Settings & Vault"
                onClick={() => setSection('system')}
              >
                <IconSettings size={15} />
              </button>
            </div>
          </aside>
        )}

        <div className={`sheet-wrapper ${sidebarOpen ? '' : 'sidebar-collapsed'}`}>
          <div className="floating-sheet">
            <header className="sheet-header">
              <div className="sheet-hdr-left">
                {!sidebarOpen ? (
                  <button
                    type="button"
                    className="icon-btn"
                    title="Expand Sidebar (⌘B)"
                    aria-label="Expand sidebar"
                    onClick={() => setSidebarOpen(true)}
                  >
                    <IconPanelLeft size={14} />
                  </button>
                ) : null}
                <IconGitBranch size={13} className="brand-ico" />
                <div className="sheet-crumb-group">
                  <span className="sheet-crumb">
                    {activeProject ? `${activeProject.name} /` : 'sapcode /'}
                  </span>
                  <span className="sheet-title">{sectionLabelMap[section]}</span>
                </div>
                {activeProject ? (
                  <span className="sheet-branch-mono">{currentBranch}</span>
                ) : null}
              </div>

              <div className="sheet-hdr-right">
                {section === 'workspace' && (projectConfig?.config?.scripts.length ?? 0) > 0 ? (
                  <div className="header-scripts" aria-label="Project scripts">
                    {projectConfig!.config!.scripts.slice(0, 3).map((sc) => (
                      <button
                        key={`${sc.name}:${sc.command}`}
                        type="button"
                        className="btn-secondary btn-xs"
                        title={`${sc.name}: ${sc.command}`}
                        onClick={() => void handleRunProjectScript(sc)}
                      >
                        <IconPlay size={10} />
                        <span>{sc.name}</span>
                      </button>
                    ))}
                  </div>
                ) : null}

                {section === 'workspace' ? (
                  <div className="segmented-tabs" role="tablist" aria-label="Workbench drawers">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!ideSplitMode && inspectorOpen && drawerTab === 'git'}
                      className={`seg-btn ${!ideSplitMode && inspectorOpen && drawerTab === 'git' ? 'active' : ''}`}
                      onClick={() => {
                        setIdeSplitMode(false);
                        if (inspectorOpen && drawerTab === 'git' && !ideSplitMode) {
                          setInspectorOpen(false);
                        } else {
                          setDrawerTab('git');
                          setInspectorOpen(true);
                        }
                      }}
                    >
                      <IconGitCompare size={11} />
                      <span>
                        Diff {changedCount > 0 ? `(${changedCount})` : ''}
                      </span>
                    </button>

                    <button
                      type="button"
                      role="tab"
                      aria-selected={!ideSplitMode && inspectorOpen && drawerTab === 'files'}
                      className={`seg-btn ${!ideSplitMode && inspectorOpen && drawerTab === 'files' ? 'active' : ''}`}
                      onClick={() => {
                        setIdeSplitMode(false);
                        if (inspectorOpen && drawerTab === 'files' && !ideSplitMode) {
                          setInspectorOpen(false);
                        } else {
                          setDrawerTab('files');
                          setInspectorOpen(true);
                        }
                      }}
                    >
                      <IconFileCode size={11} />
                      <span>Files</span>
                    </button>

                    <button
                      type="button"
                      role="tab"
                      aria-selected={!ideSplitMode && inspectorOpen && drawerTab === 'preview'}
                      className={`seg-btn ${!ideSplitMode && inspectorOpen && drawerTab === 'preview' ? 'active' : ''}`}
                      onClick={() => {
                        setIdeSplitMode(false);
                        if (inspectorOpen && drawerTab === 'preview' && !ideSplitMode) {
                          setInspectorOpen(false);
                        } else {
                          setDrawerTab('preview');
                          setInspectorOpen(true);
                        }
                      }}
                    >
                      <IconGlobe size={11} />
                      <span>Preview</span>
                    </button>

                    <button
                      type="button"
                      role="tab"
                      aria-selected={ideSplitMode}
                      aria-label="Toggle full-stage IDE split"
                      title="Full-stage IDE Split: Explorer + CodeMirror 6 + Live Preview"
                      className={`seg-btn ${ideSplitMode ? 'active' : ''}`}
                      onClick={() => setIdeSplitMode((prev) => !prev)}
                    >
                      <IconFileCode size={11} />
                      <span>IDE</span>
                    </button>

                    <button
                      type="button"
                      role="tab"
                      aria-selected={ptyDockOpen}
                      className={`seg-btn ${ptyDockOpen ? 'active' : ''}`}
                      onClick={() => setPtyDockOpen((prev) => !prev)}
                      title="Toggle Bottom Rust PTY Dock (Ctrl+`)"
                    >
                      <IconTerminal size={11} />
                      <span>PTY {ptyTabs.length > 0 ? `(${ptyTabs.length})` : ''}</span>
                    </button>
                  </div>
                ) : null}

                <button
                  type="button"
                  className="btn-ghost btn-xs sheet-quick-open-btn"
                  title="Quick Open File (⌘P)"
                  aria-label="Quick open file"
                  onClick={openQuickFileModal}
                >
                  <IconSearch size={12} />
                  <kbd className="quiet-kbd">⌘P</kbd>
                </button>

                <span
                  className="seatbelt-whisper"
                  title={`Core daemon PID ${conn?.corePid ?? '?'}`}
                >
                  <span className={`dot ${health?.ok ? 'ok' : ''}`} />
                  <span>{health?.ok ? 'Seatbelt' : 'Connecting'}</span>
                </span>
              </div>
            </header>

            <div className="sheet-body">
              <div className="sheet-upper">
                {section === 'workspace' && ideSplitMode ? (
                  <div className="ide-full-split">
                    <div className="ide-full-editor">
                      <FileExplorerEditor
                        api={api}
                        project={activeProject}
                        externalOpenRequest={externalOpenReq}
                        searchFocusNonce={searchFocusNonce}
                        theme={theme}
                        onError={setErrorMsg}
                      />
                    </div>
                    <div className="ide-full-preview">
                      <WebPreviewPanel
                        project={activeProject}
                        {...(projectConfig?.config?.scripts !== undefined
                          ? { scripts: projectConfig.config.scripts }
                          : {})}
                        onRunProjectScript={handleRunProjectScript}
                        onError={setErrorMsg}
                      />
                    </div>
                  </div>
                ) : section === 'workspace' ? (
                  <>
                    <div className="main-stage">
                      <ChatPanel
                        project={activeProject}
                        projects={projects}
                        session={activeSession}
                        branchName={currentBranch}
                        events={events}
                        agents={agents}
                        subscriptionAccounts={subscriptionAccounts}
                        onSwitchSubscriptionAccount={handleSwitchSubscriptionAccount}
                        onOpenFileInEditor={openFileInEditor}
                        failoverEnabled={Boolean(failoverStatus?.config.enabled)}
                        failoverChainCount={
                          failoverStatus?.config.chain.filter((c) => c.enabled).length ?? 0
                        }
                        onOpenFailoverSettings={() => setSection('system')}
                        subAgentPresets={subAgentPresets}
                        subAgents={sessionSubAgents}
                        onSpawnSubAgent={async (input: SpawnSubAgentInput) => {
                          if (!api || !activeSession) return;
                          setErrorMsg(null);
                          try {
                            const run = await api.spawnSubAgent(activeSession.id, input);
                            setSessionSubAgents((prev) => [run, ...prev.filter((r) => r.id !== run.id)]);
                            if (selectedProjectId) {
                              void api.listSessions(selectedProjectId).then(setSessions).catch(() => undefined);
                            }
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : String(err));
                          }
                        }}
                        onCancelSubAgent={async (subAgentId: string) => {
                          if (!api) return;
                          try {
                            const updated = await api.cancelSubAgent(subAgentId);
                            setSessionSubAgents((prev) =>
                              prev.map((r) => (r.id === updated.id ? updated : r)),
                            );
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : String(err));
                          }
                        }}
                        onInspectSubAgentSession={(childSessionId: string) => {
                          if (api && selectedProjectId) {
                            void api
                              .listSessions(selectedProjectId)
                              .then((list) => {
                                setSessions(list);
                                setSelectedSessionId(childSessionId);
                                setSection('workspace');
                              })
                              .catch(() => setSelectedSessionId(childSessionId));
                          } else {
                            setSelectedSessionId(childSessionId);
                            setSection('workspace');
                          }
                        }}
                        onAcceptFailoverSuggestion={async (runtimeId, promptText, model, accountId) => {
                          if (!api || !activeSession) return;
                          setErrorMsg(null);
                          try {
                            if (accountId) {
                              await api.activateSubscriptionAccount(accountId);
                            }
                            const updatedSess = await api.updateSession(activeSession.id, {
                              runtimeId,
                            });
                            setSessions((prev) =>
                              prev.map((s) => (s.id === updatedSess.id ? updatedSess : s)),
                            );
                            refreshAgents();
                            await api.sendTurn(activeSession.id, {
                              prompt: promptText,
                              runtimeId,
                              includeProjectContext: true,
                              ...(model ? { model } : {}),
                            });
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : String(err));
                          }
                        }}
                        onPickProjectFolder={handlePickProjectFolder}
                        onSelectProject={(id) => setSelectedProjectId(id)}
                        onQuickStartSession={handleQuickStartSession}
                        onOpenExtensions={() => setSection('extensions')}
                        onSendTurn={async (input: SendTurnRequestInput) => {
                          if (!api || !activeSession) return;
                          setErrorMsg(null);
                          try {
                            await api.sendTurn(activeSession.id, input);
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
                        onUpdateSessionPolicy={async (policyProfile: PermissionProfile) => {
                          if (!api || !activeSession) return;
                          setErrorMsg(null);
                          try {
                            const updated = await api.updateSession(activeSession.id, { policyProfile });
                            setSessions((prev) =>
                              prev.map((s) => (s.id === updated.id ? updated : s)),
                            );
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : String(err));
                          }
                        }}
                        onHandoffSession={async (targetRuntimeId) => {
                          if (!api || !activeSession || !selectedProjectId) return;
                          setErrorMsg(null);
                          try {
                            const bundle = await api.createHandoff(activeSession.id, {
                              targetRuntimeId,
                            });
                            await refreshProjectData(api, selectedProjectId);
                            setSelectedSessionId(bundle.toSessionId);
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : String(err));
                          }
                        }}
                        onForkSession={async () => {
                          if (!api || !activeSession) return;
                          setErrorMsg(null);
                          try {
                            const forked = await api.forkSession(activeSession.id);
                            setSessions((prev) => [forked, ...prev]);
                            setSelectedSessionId(forked.id);
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : String(err));
                          }
                        }}
                        onListProjectFiles={async () => {
                          if (!api || !activeProject) return [];
                          return api.listFileIndex(activeProject.id);
                        }}
                        onListAgentModels={async (runtimeId) => {
                          if (!api) return [];
                          const res = await api.listAgentModels(runtimeId);
                          return res.models;
                        }}
                        onStartProviderLogin={handleStartProviderLogin}
                        onSteerSession={async (steerPrompt) => {
                          if (!api || !activeSession) return;
                          setErrorMsg(null);
                          try {
                            await api.steerSession(activeSession.id, steerPrompt);
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : String(err));
                          }
                        }}
                        onRestoreCheckpoint={async (checkpointId) => {
                          if (!api || !activeProject) return;
                          setErrorMsg(null);
                          try {
                            await api.restoreGitCheckpoint(activeProject.id, checkpointId);
                            const nextStatus = await api.getGitStatus(activeProject.id).catch(() => null);
                            setGitStatus(nextStatus);
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : String(err));
                          }
                        }}
                      />
                    </div>

                    {inspectorOpen ? (
                      <>
                        <div
                          className={`split-handle ${draggingPane === 'inspector' ? 'dragging' : ''}`}
                          role="separator"
                          aria-orientation="vertical"
                          aria-label="Resize inspector"
                          onMouseDown={(e) => {
                            dragStartRef.current = {
                              x: e.clientX,
                              initialWidth: inspectorWidth,
                            };
                            setDraggingPane('inspector');
                          }}
                        />
                        <WorkspaceDrawer
                          api={api}
                          project={activeProject}
                          agents={agents}
                          worktrees={worktrees}
                          projectConfig={projectConfig}
                          onProjectConfigSaved={setProjectConfig}
                          onRunProjectScript={handleRunProjectScript}
                          ptyId={activePtyId}
                          onPtyCreated={handlePtyCreated}
                          onPtyClosed={() => handlePtyClosed()}
                          onError={setErrorMsg}
                          width={inspectorWidth}
                          inspectorOnly
                          theme={theme}
                          forcedTab={drawerTab}
                          externalOpenRequest={externalOpenReq}
                          searchFocusNonce={searchFocusNonce}
                          onOpenFileInEditor={openFileInEditor}
                          onGitStatusUpdated={setGitStatus}
                          onAgentsChanged={refreshAgents}
                          onStartProviderLogin={handleStartProviderLogin}
                        />
                      </>
                    ) : null}
                  </>
                ) : (
                  <WorkspaceDrawer
                    api={api}
                    project={activeProject}
                    agents={agents}
                    worktrees={worktrees}
                    subscriptionAccounts={subscriptionAccounts}
                    projectConfig={projectConfig}
                    onProjectConfigSaved={setProjectConfig}
                    onRunProjectScript={handleRunProjectScript}
                    onFailoverChanged={setFailoverStatus}
                    ptyId={activePtyId}
                    onPtyCreated={handlePtyCreated}
                    onPtyClosed={() => handlePtyClosed()}
                    onError={setErrorMsg}
                    theme={theme}
                    onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
                    onEmergencyStop={handleEmergencyStop}
                    onOpenFileInEditor={openFileInEditor}
                    onAgentsChanged={refreshAgents}
                    onStartProviderLogin={handleStartProviderLogin}
                    forcedTab={
                      section === 'memory'
                        ? 'memory'
                        : section === 'workflows'
                          ? 'workflows'
                          : section === 'agents'
                            ? 'agents'
                            : section === 'extensions'
                              ? 'extensions'
                              : 'system'
                    }
                  />
                )}
              </div>

              {ptyDockOpen ? (
                <MultiTabTerminalDock
                  api={api}
                  projectId={selectedProjectId}
                  tabs={ptyTabs}
                  activeTabId={activePtyId}
                  height={ptyDockHeight}
                  theme={theme}
                  onHeightChange={setPtyDockHeight}
                  onSelectTab={setActivePtyId}
                  onTabCreated={handlePtyCreated}
                  onTabClosed={handlePtyClosed}
                  onHideDock={() => setPtyDockOpen(false)}
                />
              ) : null}
            </div>
          </div>
        </div>
      </div>

      <footer className="quiet-status-strip" aria-label="Workspace telemetry">
        <div className="status-left">
          <span className="status-item">
            <span className={`dot ${health?.ok ? 'ok' : ''}`} />
            <span className="mono">
              daemon {health?.version ?? 'v0.2.1'} ({health?.ok ? 'ready' : 'offline'})
            </span>
          </span>
          {activeProject ? (
            <span className="mono muted">
              {currentBranch}
              {changedCount > 0 ? ` · ${changedCount} changed` : ' · clean'}
            </span>
          ) : null}
          <span className="mono muted">PTY: {ptyTabs.length} active</span>
        </div>

        <div className="status-right">
          <span className="mono muted">⌘K Commands · ⌘P Files · Ctrl+` PTY</span>
          <span className="mono status-ok">Telemetry: Off</span>
        </div>
      </footer>

      <CommandPalette
        open={paletteOpen}
        mode={paletteMode}
        items={commandItems}
        files={fileIndex}
        onSelectFile={openFileInEditor}
        onSwitchMode={setPaletteMode}
        onOpenImport={() => setImportModalOpen(true)}
        onClose={() => setPaletteOpen(false)}
      />

      <ExternalImportModal
        open={importModalOpen}
        api={api}
        projectId={selectedProjectId}
        onImported={async (newSessionId) => {
          if (api && selectedProjectId) {
            await refreshProjectData(api, selectedProjectId);
          }
          setSelectedSessionId(newSessionId);
          setSection('workspace');
        }}
        onClose={() => setImportModalOpen(false)}
        onError={(msg) => setErrorMsg(msg)}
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
