import React, { useEffect, useRef, useState } from 'react';
import { EditorView, basicSetup } from 'codemirror';
import { javascript } from '@codemirror/lang-javascript';
import type {
  AgentDescriptor,
  ContextEntry,
  ContextEntryKind,
  CustomAgent,
  DiagnosticsBundle,
  FileEntry,
  GitDiffResult,
  GitStatus,
  McpHealthResult,
  McpServer,
  MemoryEntryView,
  MemoryScope,
  OrchestrationRun,
  OsSandboxCapabilities,
  PairedNode,
  PairingTokenResponse,
  PermissionProfile,
  Project,
  ReadFileResponse,
  SkillEntry,
  TelemetryPreferences,
  WorkflowDefinition,
  WorkflowRun,
  WorkflowStepSpec,
} from '@sapcode/contracts';
import type { CoreApiClient, ExternalIdeKind } from '../api.js';
import { TerminalPanel } from './TerminalPanel.js';

interface WorkspaceDrawerProps {
  readonly api: CoreApiClient | null;
  readonly project: Project | null;
  readonly agents: readonly AgentDescriptor[];
  readonly ptyId: string | null;
  readonly onPtyCreated: (ptyId: string) => void;
  readonly onPtyClosed: () => void;
  readonly onError: (msg: string) => void;
}

type DrawerTab = 'files' | 'git' | 'context' | 'agents' | 'extensions' | 'terminal';

export function WorkspaceDrawer(props: WorkspaceDrawerProps): React.ReactElement {
  const [activeTab, setActiveTab] = useState<DrawerTab>('files');
  const [currentDir, setCurrentDir] = useState('.');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [selectedFile, setSelectedFile] = useState<ReadFileResponse | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [gitDiff, setGitDiff] = useState<GitDiffResult | null>(null);
  const [stagedDiff, setStagedDiff] = useState(false);
  const [contextEntries, setContextEntries] = useState<ContextEntry[]>([]);
  const [ctxSubView, setCtxSubView] = useState<'context' | 'memory'>('context');
  const [ctxKind, setCtxKind] = useState<ContextEntryKind>('fact');
  const [ctxTitle, setCtxTitle] = useState('');
  const [ctxContent, setCtxContent] = useState('');
  const [ctxPinned, setCtxPinned] = useState(true);
  const [memories, setMemories] = useState<MemoryEntryView[]>([]);
  const [memQuery, setMemQuery] = useState('');
  const [memScope, setMemScope] = useState<MemoryScope>('project');
  const [memKind, setMemKind] = useState<ContextEntryKind>('fact');
  const [memTitle, setMemTitle] = useState('');
  const [memContent, setMemContent] = useState('');
  const [memSourcePath, setMemSourcePath] = useState('');
  const [memPinned, setMemPinned] = useState(false);
  const [memLocked, setMemLocked] = useState(false);
  const [exportedJson, setExportedJson] = useState<string | null>(null);
  const [agentsSubView, setAgentsSubView] = useState<'custom' | 'runs' | 'workflows'>('custom');
  const [customAgents, setCustomAgents] = useState<CustomAgent[]>([]);
  const [caName, setCaName] = useState('');
  const [caRole, setCaRole] = useState('reviewer');
  const [caRuntime, setCaRuntime] = useState('codex');
  const [caPolicy, setCaPolicy] = useState<PermissionProfile>('balanced');
  const [caInstructions, setCaInstructions] = useState('');
  const [caExportJson, setCaExportJson] = useState<string | null>(null);
  const [runs, setRuns] = useState<OrchestrationRun[]>([]);
  const [runTitle, setRunTitle] = useState('Parallel Inspection');
  const [taskAPrompt, setTaskAPrompt] = useState('Inspect workspace structure');
  const [taskBPrompt, setTaskBPrompt] = useState('Review recent diffs');
  const [useWorktrees, setUseWorktrees] = useState(false);
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>([]);
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRun[]>([]);
  const [wfName, setWfName] = useState('Quality Gate Flow');
  const [wfCron, setWfCron] = useState('');
  const [wfStepsJson, setWfStepsJson] = useState(
    JSON.stringify(
      [
        {
          stepKey: 'check',
          name: 'Quality Gate',
          kind: 'quality_gate',
          command: 'pnpm',
          args: ['test'],
        },
        {
          stepKey: 'approve',
          name: 'Release Approval',
          kind: 'manual_approval',
          dependsOn: ['check'],
          condition: 'on_success',
        },
      ],
      null,
      2,
    ),
  );
  const [extSubView, setExtSubView] = useState<'mcp' | 'skills' | 'nodes' | 'system'>('mcp');
  const [sandboxCaps, setSandboxCaps] = useState<OsSandboxCapabilities | null>(null);
  const [mcpServers, setMcpServers] = useState<McpServer[]>([]);
  const [mcpProbeMap, setMcpProbeMap] = useState<Record<string, McpHealthResult>>({});
  const [mcpName, setMcpName] = useState('');
  const [mcpCmd, setMcpCmd] = useState('');
  const [mcpArgsText, setMcpArgsText] = useState('');
  const [mcpAllowedText, setMcpAllowedText] = useState('');
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [nodes, setNodes] = useState<PairedNode[]>([]);
  const [pairingLabel, setPairingLabel] = useState('');
  const [pairingToken, setPairingToken] = useState<PairingTokenResponse | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryPreferences | null>(null);
  const [diagBundle, setDiagBundle] = useState<DiagnosticsBundle | null>(null);
  const [selectedIde, setSelectedIde] = useState<ExternalIdeKind>('code');

  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const editorViewRef = useRef<EditorView | null>(null);

  useEffect(() => {
    setCurrentDir('.');
    setEntries([]);
    setSelectedFile(null);
    setDirty(false);
    setGitStatus(null);
    setGitDiff(null);
    setContextEntries([]);
    setMemories([]);
    setExportedJson(null);
    setMcpServers([]);
    setSkills([]);
    setMcpProbeMap({});
    setWorkflows([]);
    setWorkflowRuns([]);
  }, [props.project?.id]);

  useEffect(() => {
    const api = props.api;
    const project = props.project;
    if (!api || !project || activeTab !== 'files') return;
    void api
      .listFiles(project.id, currentDir)
      .then(setEntries)
      .catch((err: unknown) => props.onError(err instanceof Error ? err.message : String(err)));
  }, [props.api, props.project?.id, currentDir, activeTab]);

  useEffect(() => {
    const api = props.api;
    const project = props.project;
    if (!api || !project || activeTab !== 'git') return;
    void Promise.all([api.getGitStatus(project.id), api.getGitDiff(project.id, stagedDiff)])
      .then(([status, diff]) => {
        setGitStatus(status);
        setGitDiff(diff);
      })
      .catch((err: unknown) => props.onError(err instanceof Error ? err.message : String(err)));
  }, [props.api, props.project?.id, activeTab, stagedDiff]);

  useEffect(() => {
    const api = props.api;
    const project = props.project;
    if (!api || !project || activeTab !== 'context') return;
    void Promise.all([api.listContextEntries(project.id), api.listMemory(project.id)])
      .then(([ctxList, memList]) => {
        setContextEntries(ctxList);
        setMemories(memList);
      })
      .catch((err: unknown) => props.onError(err instanceof Error ? err.message : String(err)));
  }, [props.api, props.project?.id, activeTab]);

  useEffect(() => {
    const api = props.api;
    if (!api || activeTab !== 'agents') return;
    void Promise.all([
      api.listCustomAgents(),
      props.project ? api.listOrchestrations(props.project.id) : Promise.resolve([]),
      props.project ? api.listWorkflows(props.project.id) : Promise.resolve([]),
      props.project ? api.listWorkflowRuns(props.project.id) : Promise.resolve([]),
    ])
      .then(([agentDefs, runList, wfList, wfRunList]) => {
        setCustomAgents(agentDefs);
        setRuns(runList);
        setWorkflows(wfList);
        setWorkflowRuns(wfRunList);
      })
      .catch((err: unknown) => props.onError(err instanceof Error ? err.message : String(err)));
  }, [props.api, props.project?.id, activeTab]);

  useEffect(() => {
    const api = props.api;
    if (!api || activeTab !== 'extensions') return;
    void Promise.all([
      api.getSandboxCapabilities(),
      props.project ? api.listMcpServers(props.project.id) : Promise.resolve([]),
      props.project ? api.listSkills(props.project.id) : Promise.resolve([]),
      api.listPairedNodes(),
      api.getTelemetryPreferences(),
    ])
      .then(([caps, srvs, skls, nodeList, tel]) => {
        setSandboxCaps(caps);
        setMcpServers(srvs);
        setSkills(skls);
        setNodes(nodeList);
        setTelemetry(tel);
      })
      .catch((err: unknown) => props.onError(err instanceof Error ? err.message : String(err)));
  }, [props.api, props.project?.id, activeTab]);

  useEffect(() => {
    if (activeTab !== 'files' || !editorHostRef.current) return;
    const initialDoc = selectedFile
      ? selectedFile.isBinary
        ? `// Binary file (${selectedFile.size} bytes) — preview disabled`
        : selectedFile.content
      : '// Select a workspace file on the left to inspect or edit\n';
    const isReadOnly = !selectedFile || selectedFile.isBinary || selectedFile.truncated;

    const view = new EditorView({
      doc: initialDoc,
      extensions: [
        basicSetup,
        javascript({ typescript: true }),
        EditorView.editable.of(!isReadOnly),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && selectedFile && !isReadOnly) {
            setDirty(true);
          }
        }),
      ],
      parent: editorHostRef.current,
    });
    editorViewRef.current = view;
    setDirty(false);

    return () => {
      editorViewRef.current = null;
      view.destroy();
    };
  }, [activeTab, selectedFile?.relativePath, selectedFile?.content, selectedFile?.isBinary]);

  function openFile(relPath: string): void {
    const api = props.api;
    const project = props.project;
    if (!api || !project) return;
    void api
      .readFile(project.id, relPath)
      .then(setSelectedFile)
      .catch((err: unknown) => props.onError(err instanceof Error ? err.message : String(err)));
  }

  async function saveCurrentFile(): Promise<void> {
    const api = props.api;
    const project = props.project;
    const view = editorViewRef.current;
    if (!api || !project || !selectedFile || !view || selectedFile.isBinary || selectedFile.truncated) {
      return;
    }
    setSaving(true);
    try {
      const nextContent = view.state.doc.toString();
      await api.writeFile(project.id, selectedFile.relativePath, nextContent);
      setSelectedFile({ ...selectedFile, content: nextContent });
      setDirty(false);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  const parentDir =
    currentDir === '.' || !currentDir.includes('/')
      ? '.'
      : currentDir.slice(0, currentDir.lastIndexOf('/'));

  return (
    <section className="panel drawer-panel" aria-label="Workspace tools">
      <div className="drawer-tabs">
        <div className="tab-group" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'files'}
            className={`tab-btn ${activeTab === 'files' ? 'active' : ''}`}
            onClick={() => setActiveTab('files')}
          >
            Files &amp; Editor
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'git'}
            className={`tab-btn ${activeTab === 'git' ? 'active' : ''}`}
            onClick={() => setActiveTab('git')}
          >
            Git &amp; Diff
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'context'}
            className={`tab-btn ${activeTab === 'context' ? 'active' : ''}`}
            onClick={() => setActiveTab('context')}
          >
            Context
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'agents'}
            className={`tab-btn ${activeTab === 'agents' ? 'active' : ''}`}
            onClick={() => setActiveTab('agents')}
          >
            Agents
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'extensions'}
            className={`tab-btn ${activeTab === 'extensions' ? 'active' : ''}`}
            onClick={() => setActiveTab('extensions')}
          >
            Extensions
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'terminal'}
            className={`tab-btn ${activeTab === 'terminal' ? 'active' : ''}`}
            onClick={() => setActiveTab('terminal')}
          >
            Terminal
          </button>
        </div>

        <div className="header-actions">
          <select
            aria-label="External IDE"
            value={selectedIde}
            onChange={(e) => setSelectedIde(e.target.value as ExternalIdeKind)}
          >
            <option value="code">VS Code</option>
            <option value="cursor">Cursor</option>
            <option value="zed">Zed</option>
            <option value="default">OS Default</option>
          </select>
          <button
            type="button"
            className="btn-secondary btn-xs"
            disabled={!props.project || !window.sapcodeDesktop?.openExternalIde}
            onClick={() => {
              if (!props.project || !window.sapcodeDesktop?.openExternalIde) return;
              void window.sapcodeDesktop
                .openExternalIde({ targetPath: props.project.rootPath, ide: selectedIde })
                .then((res) => {
                  if (!res.ok && res.error) {
                    props.onError(`External IDE launch failed: ${res.error}`);
                  }
                });
            }}
          >
            Open in IDE
          </button>
        </div>
      </div>

      {activeTab === 'files' ? (
        <div className="files-workspace">
          <div className="file-tree">
            <div className="tree-path">
              <span>/{currentDir === '.' ? '' : currentDir}</span>
              {currentDir !== '.' ? (
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  onClick={() => setCurrentDir(parentDir)}
                >
                  ..
                </button>
              ) : null}
            </div>
            {entries.map((entry) => (
              <button
                key={entry.relativePath}
                type="button"
                className={`file-row ${selectedFile?.relativePath === entry.relativePath ? 'active' : ''}`}
                onClick={() => {
                  if (entry.kind === 'directory') {
                    setCurrentDir(entry.relativePath);
                  } else {
                    openFile(entry.relativePath);
                  }
                }}
              >
                <span>{entry.kind === 'directory' ? '[dir]' : '[file]'}</span>
                <span className="file-name">{entry.name}</span>
              </button>
            ))}
          </div>

          <div className="editor-pane">
            <div className="editor-toolbar">
              <span className="item-sub">
                {selectedFile ? selectedFile.relativePath : 'No file selected'}
                {selectedFile?.truncated ? ' (truncated read-only)' : ''}
                {dirty ? ' *' : ''}
              </span>
              <button
                type="button"
                className="btn-primary btn-xs"
                disabled={!dirty || saving || !selectedFile || selectedFile.isBinary || selectedFile.truncated}
                onClick={() => void saveCurrentFile()}
              >
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
            <div ref={editorHostRef} className="cm-host" />
          </div>
        </div>
      ) : null}

      {activeTab === 'git' ? (
        <div className="git-workspace">
          <div className="editor-toolbar">
            <span className="item-sub">
              {gitStatus
                ? `${gitStatus.branch ?? 'detached'} (${gitStatus.headSha ? gitStatus.headSha.slice(0, 7) : 'unborn'}) · ${gitStatus.clean ? 'clean' : `${gitStatus.files.length} changed`}`
                : 'No Git status loaded'}
            </span>
            <div className="header-actions">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={stagedDiff}
                  onChange={(e) => setStagedDiff(e.target.checked)}
                />
                Staged
              </label>
              <button
                type="button"
                className="btn-secondary btn-xs"
                disabled={!props.api || !props.project}
                onClick={() => {
                  if (!props.api || !props.project) return;
                  void props.api
                    .createCheckpoint(props.project.id, `ui-${Date.now()}`)
                    .then(() => props.api?.getGitStatus(props.project!.id).then(setGitStatus))
                    .catch((err: unknown) =>
                      props.onError(err instanceof Error ? err.message : String(err)),
                    );
                }}
              >
                Checkpoint
              </button>
            </div>
          </div>

          <div className="diff-viewer">
            {gitDiff && gitDiff.diff ? (
              gitDiff.diff.split('\n').map((line: string, idx: number) => {
                const cls = line.startsWith('+')
                  ? 'diff-add'
                  : line.startsWith('-')
                    ? 'diff-del'
                    : line.startsWith('@@')
                      ? 'diff-hunk'
                      : 'diff-ctx';
                return (
                  <div key={idx} className={cls}>
                    {line}
                  </div>
                );
              })
            ) : (
              <div className="empty-state">Working tree has no diff.</div>
            )}
          </div>
        </div>
      ) : null}

      {activeTab === 'context' ? (
        <div className="context-workspace">
          <div className="editor-toolbar">
            <div className="header-actions">
              <button
                type="button"
                className={`tab-btn btn-xs ${ctxSubView === 'context' ? 'active' : ''}`}
                onClick={() => setCtxSubView('context')}
              >
                Project Rules ({contextEntries.length})
              </button>
              <button
                type="button"
                className={`tab-btn btn-xs ${ctxSubView === 'memory' ? 'active' : ''}`}
                onClick={() => setCtxSubView('memory')}
              >
                Memory Center ({memories.length})
              </button>
            </div>
            {ctxSubView === 'memory' ? (
              <button
                type="button"
                className="btn-secondary btn-xs"
                disabled={!props.api || !props.project}
                onClick={() => {
                  if (!props.api || !props.project) return;
                  void props.api
                    .exportMemory(props.project.id)
                    .then((bundle) => setExportedJson(JSON.stringify(bundle, null, 2)))
                    .catch((err: unknown) =>
                      props.onError(err instanceof Error ? err.message : String(err)),
                    );
                }}
              >
                Export JSON
              </button>
            ) : null}
          </div>

          {ctxSubView === 'context' ? (
            <>
              <form
                className="context-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!props.api || !props.project || !ctxTitle.trim() || !ctxContent.trim()) return;
                  void props.api
                    .createContextEntry(props.project.id, {
                      kind: ctxKind,
                      title: ctxTitle.trim(),
                      content: ctxContent.trim(),
                      pinned: ctxPinned,
                    })
                    .then((created) => {
                      setContextEntries((prev) => [created, ...prev]);
                      setCtxTitle('');
                      setCtxContent('');
                    })
                    .catch((err: unknown) =>
                      props.onError(err instanceof Error ? err.message : String(err)),
                    );
                }}
              >
                <div className="header-actions">
                  <select
                    aria-label="Context kind"
                    value={ctxKind}
                    onChange={(e) => setCtxKind(e.target.value as ContextEntryKind)}
                  >
                    <option value="fact">fact</option>
                    <option value="decision">decision</option>
                    <option value="convention">convention</option>
                    <option value="summary">summary</option>
                  </select>
                  <input
                    aria-label="Context title"
                    placeholder="Rule / fact title"
                    value={ctxTitle}
                    onChange={(e) => setCtxTitle(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={ctxPinned}
                      onChange={(e) => setCtxPinned(e.target.checked)}
                    />
                    Pin
                  </label>
                  <button
                    type="submit"
                    className="btn-primary btn-xs"
                    disabled={!props.project || !ctxTitle.trim() || !ctxContent.trim()}
                  >
                    Save Context
                  </button>
                </div>
                <textarea
                  aria-label="Context content"
                  rows={2}
                  placeholder="Durable architectural rule, decision, or project convention..."
                  value={ctxContent}
                  onChange={(e) => setCtxContent(e.target.value)}
                />
              </form>

              <div className="context-list">
                {contextEntries.length === 0 ? (
                  <div className="empty-state">No project context entries yet.</div>
                ) : (
                  contextEntries.map((entry) => (
                    <div key={entry.id} className="context-card">
                      <div className="item-row">
                        <div className="header-actions">
                          <span className="status-pill">{entry.kind}</span>
                          {entry.pinned ? <span className="status-pill status-running">pinned</span> : null}
                          <strong>{entry.title}</strong>
                        </div>
                        <div className="header-actions">
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            onClick={() => {
                              if (!props.api || !props.project) return;
                              void props.api
                                .updateContextEntry(entry.id, { pinned: !entry.pinned })
                                .then(() => props.api?.listContextEntries(props.project!.id).then(setContextEntries))
                                .catch((err: unknown) =>
                                  props.onError(err instanceof Error ? err.message : String(err)),
                                );
                            }}
                          >
                            {entry.pinned ? 'Unpin' : 'Pin'}
                          </button>
                          <button
                            type="button"
                            className="btn-danger btn-xs"
                            onClick={() => {
                              if (!props.api) return;
                              void props.api
                                .deleteContextEntry(entry.id)
                                .then(() =>
                                  setContextEntries((prev) => prev.filter((item) => item.id !== entry.id)),
                                )
                                .catch((err: unknown) =>
                                  props.onError(err instanceof Error ? err.message : String(err)),
                                );
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                      <div className="event-body">{entry.content}</div>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <>
              <form
                className="context-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!props.api || !props.project || !memTitle.trim() || !memContent.trim()) return;
                  void props.api
                    .createMemory(props.project.id, {
                      scope: memScope,
                      kind: memKind,
                      title: memTitle.trim(),
                      content: memContent.trim(),
                      ...(memSourcePath.trim() ? { sourcePath: memSourcePath.trim() } : {}),
                      pinned: memPinned,
                      locked: memLocked,
                    })
                    .then((created) => {
                      setMemories((prev) => [created, ...prev]);
                      setMemTitle('');
                      setMemContent('');
                      setMemSourcePath('');
                    })
                    .catch((err: unknown) =>
                      props.onError(err instanceof Error ? err.message : String(err)),
                    );
                }}
              >
                <div className="header-actions">
                  <select
                    aria-label="Memory scope"
                    value={memScope}
                    onChange={(e) => setMemScope(e.target.value as MemoryScope)}
                  >
                    <option value="project">project</option>
                    <option value="workspace">workspace</option>
                    <option value="user">user</option>
                    <option value="agent">agent</option>
                    <option value="session">session</option>
                    <option value="task">task</option>
                  </select>
                  <select
                    aria-label="Memory kind"
                    value={memKind}
                    onChange={(e) => setMemKind(e.target.value as ContextEntryKind)}
                  >
                    <option value="fact">fact</option>
                    <option value="decision">decision</option>
                    <option value="convention">convention</option>
                    <option value="summary">summary</option>
                  </select>
                  <input
                    aria-label="Memory title"
                    placeholder="Title"
                    value={memTitle}
                    onChange={(e) => setMemTitle(e.target.value)}
                    style={{ flex: 1 }}
                  />
                </div>
                <div className="header-actions">
                  <input
                    aria-label="Memory source path"
                    placeholder="Optional linked file (e.g. src/index.ts)"
                    value={memSourcePath}
                    onChange={(e) => setMemSourcePath(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={memPinned}
                      onChange={(e) => setMemPinned(e.target.checked)}
                    />
                    Pin
                  </label>
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={memLocked}
                      onChange={(e) => setMemLocked(e.target.checked)}
                    />
                    Lock
                  </label>
                  <button
                    type="submit"
                    className="btn-primary btn-xs"
                    disabled={!props.project || !memTitle.trim() || !memContent.trim()}
                  >
                    Store Memory
                  </button>
                </div>
                <textarea
                  aria-label="Memory content"
                  rows={2}
                  placeholder="Indexed scoped memory content..."
                  value={memContent}
                  onChange={(e) => setMemContent(e.target.value)}
                />
              </form>

              <div className="context-form">
                <div className="header-actions">
                  <input
                    aria-label="Search memory FTS5"
                    placeholder="FTS5 search memory..."
                    value={memQuery}
                    onChange={(e) => setMemQuery(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    disabled={!props.api || !props.project}
                    onClick={() => {
                      if (!props.api || !props.project) return;
                      const q = memQuery.trim();
                      if (!q) {
                        void props.api.listMemory(props.project.id).then(setMemories);
                        return;
                      }
                      void props.api
                        .searchMemory(props.project.id, q, true)
                        .then((hits) => setMemories(hits.map((h) => h.entry)))
                        .catch((err: unknown) =>
                          props.onError(err instanceof Error ? err.message : String(err)),
                        );
                    }}
                  >
                    Search
                  </button>
                </div>
              </div>

              {exportedJson ? (
                <div className="context-form">
                  <div className="item-row">
                    <span className="item-sub">Exported Memory JSON Bundle</span>
                    <button
                      type="button"
                      className="btn-secondary btn-xs"
                      onClick={() => setExportedJson(null)}
                    >
                      Close
                    </button>
                  </div>
                  <textarea rows={4} readOnly value={exportedJson} />
                </div>
              ) : null}

              <div className="context-list">
                {memories.length === 0 ? (
                  <div className="empty-state">No scoped memory entries match.</div>
                ) : (
                  memories.map((mem) => (
                    <div key={mem.id} className="context-card">
                      <div className="item-row">
                        <div className="header-actions">
                          <span className="status-pill">{mem.scope}</span>
                          <span className="status-pill">{mem.kind}</span>
                          {mem.pinned ? <span className="status-pill status-running">pinned</span> : null}
                          {mem.locked ? <span className="status-pill status-awaiting_approval">locked</span> : null}
                          {mem.stale ? <span className="status-pill status-failed">stale</span> : null}
                          <strong>{mem.title}</strong>
                        </div>
                        <div className="header-actions">
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            onClick={() => {
                              if (!props.api || !props.project) return;
                              void props.api
                                .updateMemory(mem.id, { locked: !mem.locked })
                                .then(() => props.api?.listMemory(props.project!.id).then(setMemories))
                                .catch((err: unknown) =>
                                  props.onError(err instanceof Error ? err.message : String(err)),
                                );
                            }}
                          >
                            {mem.locked ? 'Unlock' : 'Lock'}
                          </button>
                          <button
                            type="button"
                            className="btn-danger btn-xs"
                            disabled={mem.locked}
                            onClick={() => {
                              if (!props.api) return;
                              void props.api
                                .deleteMemory(mem.id)
                                .then(() =>
                                  setMemories((prev) => prev.filter((item) => item.id !== mem.id)),
                                )
                                .catch((err: unknown) =>
                                  props.onError(err instanceof Error ? err.message : String(err)),
                                );
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                      {mem.sourcePath ? (
                        <div className="item-sub">Source: {mem.sourcePath}</div>
                      ) : null}
                      <div className="event-body">{mem.content}</div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      ) : null}

      {activeTab === 'agents' ? (
        <div className="context-workspace">
          <div className="editor-toolbar">
            <div className="header-actions">
              <button
                type="button"
                className={`tab-btn btn-xs ${agentsSubView === 'custom' ? 'active' : ''}`}
                onClick={() => setAgentsSubView('custom')}
              >
                Custom Agents ({customAgents.length})
              </button>
              <button
                type="button"
                className={`tab-btn btn-xs ${agentsSubView === 'runs' ? 'active' : ''}`}
                onClick={() => setAgentsSubView('runs')}
              >
                Parallel Runs ({runs.length})
              </button>
              <button
                type="button"
                className={`tab-btn btn-xs ${agentsSubView === 'workflows' ? 'active' : ''}`}
                onClick={() => setAgentsSubView('workflows')}
              >
                Workflows ({workflows.length})
              </button>
            </div>
            {agentsSubView === 'custom' ? (
              <button
                type="button"
                className="btn-secondary btn-xs"
                disabled={!props.api}
                onClick={() => {
                  if (!props.api) return;
                  void props.api
                    .exportCustomAgents()
                    .then((b) => setCaExportJson(JSON.stringify(b, null, 2)))
                    .catch((err: unknown) =>
                      props.onError(err instanceof Error ? err.message : String(err)),
                    );
                }}
              >
                Export JSON
              </button>
            ) : agentsSubView === 'runs' ? (
              <button
                type="button"
                className="btn-secondary btn-xs"
                disabled={!props.api || !props.project}
                onClick={() => {
                  if (!props.api || !props.project) return;
                  void props.api.listOrchestrations(props.project.id).then(setRuns);
                }}
              >
                Refresh
              </button>
            ) : (
              <button
                type="button"
                className="btn-secondary btn-xs"
                disabled={!props.api || !props.project}
                onClick={() => {
                  if (!props.api || !props.project) return;
                  void Promise.all([
                    props.api.listWorkflows(props.project.id),
                    props.api.listWorkflowRuns(props.project.id),
                  ])
                    .then(([wfList, wfRunList]) => {
                      setWorkflows(wfList);
                      setWorkflowRuns(wfRunList);
                    })
                    .catch((err: unknown) =>
                      props.onError(err instanceof Error ? err.message : String(err)),
                    );
                }}
              >
                Refresh
              </button>
            )}
          </div>

          {agentsSubView === 'custom' ? (
            <>
              <form
                className="context-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!props.api || !caName.trim() || !caInstructions.trim()) return;
                  const runtime =
                    props.agents.some((a) => a.runtimeId === caRuntime)
                      ? caRuntime
                      : (props.agents[0]?.runtimeId ?? caRuntime);
                  void props.api
                    .createCustomAgent({
                      name: caName.trim(),
                      role: caRole.trim() || 'assistant',
                      runtimeId: runtime,
                      policyProfile: caPolicy,
                      instructions: caInstructions.trim(),
                    })
                    .then((created) => {
                      setCustomAgents((prev) => [created, ...prev]);
                      setCaName('');
                      setCaInstructions('');
                    })
                    .catch((err: unknown) =>
                      props.onError(err instanceof Error ? err.message : String(err)),
                    );
                }}
              >
                <div className="header-actions">
                  <input
                    aria-label="Custom agent name"
                    placeholder="Agent name"
                    value={caName}
                    onChange={(e) => setCaName(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  <input
                    aria-label="Custom agent role"
                    placeholder="Role"
                    value={caRole}
                    onChange={(e) => setCaRole(e.target.value)}
                    style={{ width: '95px' }}
                  />
                  <select
                    aria-label="Custom agent runtime"
                    value={
                      props.agents.some((a) => a.runtimeId === caRuntime)
                        ? caRuntime
                        : (props.agents[0]?.runtimeId ?? caRuntime)
                    }
                    onChange={(e) => setCaRuntime(e.target.value)}
                  >
                    {props.agents.length === 0 ? (
                      <option value="codex">codex</option>
                    ) : (
                      props.agents.map((a) => (
                        <option key={a.runtimeId} value={a.runtimeId}>
                          {a.runtimeId}
                        </option>
                      ))
                    )}
                  </select>
                  <select
                    aria-label="Custom agent profile"
                    value={caPolicy}
                    onChange={(e) => setCaPolicy(e.target.value as PermissionProfile)}
                  >
                    <option value="strict">strict</option>
                    <option value="balanced">balanced</option>
                    <option value="trusted">trusted</option>
                  </select>
                  <button
                    type="submit"
                    className="btn-primary btn-xs"
                    disabled={!props.api || !caName.trim() || !caInstructions.trim()}
                  >
                    Save Agent
                  </button>
                </div>
                <textarea
                  aria-label="Custom agent instructions"
                  rows={2}
                  placeholder="Role system instructions..."
                  value={caInstructions}
                  onChange={(e) => setCaInstructions(e.target.value)}
                />
              </form>

              {caExportJson ? (
                <div className="context-form">
                  <div className="item-row">
                    <span className="item-sub">Secret-free Custom Agents JSON</span>
                    <button
                      type="button"
                      className="btn-secondary btn-xs"
                      onClick={() => setCaExportJson(null)}
                    >
                      Close
                    </button>
                  </div>
                  <textarea rows={4} readOnly value={caExportJson} />
                </div>
              ) : null}

              <div className="context-list">
                {customAgents.length === 0 ? (
                  <div className="empty-state">No custom agents defined yet.</div>
                ) : (
                  customAgents.map((ca) => (
                    <div key={ca.id} className="context-card">
                      <div className="item-row">
                        <div className="header-actions">
                          <span className="status-pill">v{ca.version}</span>
                          <span className="status-pill">{ca.runtimeId}</span>
                          <span className="status-pill">{ca.policyProfile}</span>
                          <strong>{ca.name}</strong>
                        </div>
                        <div className="header-actions">
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            onClick={() => {
                              if (!props.api) return;
                              void props.api
                                .cloneCustomAgent(ca.id)
                                .then((cloned) => setCustomAgents((prev) => [cloned, ...prev]))
                                .catch((err: unknown) =>
                                  props.onError(err instanceof Error ? err.message : String(err)),
                                );
                            }}
                          >
                            Clone
                          </button>
                          <button
                            type="button"
                            className="btn-danger btn-xs"
                            onClick={() => {
                              if (!props.api) return;
                              void props.api
                                .archiveCustomAgent(ca.id)
                                .then(() =>
                                  setCustomAgents((prev) => prev.filter((item) => item.id !== ca.id)),
                                )
                                .catch((err: unknown) =>
                                  props.onError(err instanceof Error ? err.message : String(err)),
                                );
                            }}
                          >
                            Archive
                          </button>
                        </div>
                      </div>
                      <div className="item-sub">Role: {ca.role} · Max turns: {ca.maxTurns}</div>
                      <div className="event-body">{ca.instructions}</div>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : agentsSubView === 'runs' ? (
            <>
              <form
                className="context-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!props.api || !props.project || !runTitle.trim()) return;
                  void props.api
                    .startOrchestration(props.project.id, {
                      title: runTitle.trim(),
                      parentPolicyProfile: 'balanced',
                      maxConcurrency: 2,
                      tasks: [
                        {
                          taskKey: 'worker_1',
                          title: 'Worker A',
                          prompt: taskAPrompt.trim() || 'Inspect module A',
                          useIsolatedWorktree: useWorktrees,
                        },
                        {
                          taskKey: 'worker_2',
                          title: 'Worker B',
                          prompt: taskBPrompt.trim() || 'Inspect module B',
                          useIsolatedWorktree: useWorktrees,
                        },
                        {
                          taskKey: 'synthesizer',
                          title: 'Synthesize Results',
                          prompt: 'Summarize both parallel workers.',
                          dependsOn: ['worker_1', 'worker_2'],
                        },
                      ],
                    })
                    .then((created) => setRuns((prev) => [created, ...prev]))
                    .catch((err: unknown) =>
                      props.onError(err instanceof Error ? err.message : String(err)),
                    );
                }}
              >
                <div className="header-actions">
                  <input
                    aria-label="Orchestration run title"
                    value={runTitle}
                    onChange={(e) => setRunTitle(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={useWorktrees}
                      onChange={(e) => setUseWorktrees(e.target.checked)}
                    />
                    Isolated Worktrees
                  </label>
                  <button
                    type="submit"
                    className="btn-primary btn-xs"
                    disabled={!props.api || !props.project}
                  >
                    Launch 3-Task DAG
                  </button>
                </div>
                <input
                  aria-label="Worker A prompt"
                  value={taskAPrompt}
                  onChange={(e) => setTaskAPrompt(e.target.value)}
                />
                <input
                  aria-label="Worker B prompt"
                  value={taskBPrompt}
                  onChange={(e) => setTaskBPrompt(e.target.value)}
                />
              </form>

              <div className="context-list">
                {runs.length === 0 ? (
                  <div className="empty-state">No multi-agent orchestration runs yet.</div>
                ) : (
                  runs.map((r) => (
                    <div key={r.id} className="context-card">
                      <div className="item-row">
                        <div className="header-actions">
                          <span className={`status-pill status-${r.status}`}>{r.status}</span>
                          <strong>{r.title}</strong>
                        </div>
                        {r.status === 'running' || r.status === 'queued' ? (
                          <button
                            type="button"
                            className="btn-danger btn-xs"
                            onClick={() => {
                              if (!props.api) return;
                              void props.api
                                .cancelOrchestration(r.id)
                                .then((updated) =>
                                  setRuns((prev) =>
                                    prev.map((item) => (item.id === updated.id ? updated : item)),
                                  ),
                                );
                            }}
                          >
                            Cancel Run
                          </button>
                        ) : null}
                      </div>
                      <div className="item-sub">
                        Policy ceiling: {r.parentPolicyProfile} · Concurrency: {r.maxConcurrency}
                      </div>
                      {r.tasks.map((t) => (
                        <div key={t.id} className="item-sub">
                          [{t.status}] {t.taskKey} ({t.runtimeId}/{t.policyProfile})
                          {t.worktreePath ? ` · wt: ${t.worktreePath}` : ''}
                        </div>
                      ))}
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <>
              <form
                className="context-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!props.api || !props.project || !wfName.trim()) return;
                  try {
                    const parsedSteps = JSON.parse(wfStepsJson) as WorkflowStepSpec[];
                    const cronVal = wfCron.trim();
                    const triggers =
                      cronVal.length > 0
                        ? [
                            { kind: 'manual' as const },
                            { kind: 'schedule' as const, cron: cronVal },
                          ]
                        : [{ kind: 'manual' as const }];
                    void props.api
                      .createWorkflow(props.project.id, {
                        name: wfName.trim(),
                        description: '',
                        enabled: true,
                        triggers,
                        steps: parsedSteps,
                      })
                      .then((created) => {
                        setWorkflows((prev) => [created, ...prev]);
                        setWfCron('');
                      })
                      .catch((err: unknown) =>
                        props.onError(err instanceof Error ? err.message : String(err)),
                      );
                  } catch (err) {
                    props.onError(
                      err instanceof Error ? `Invalid workflow steps JSON: ${err.message}` : 'Invalid JSON',
                    );
                  }
                }}
              >
                <div className="header-actions">
                  <input
                    aria-label="Workflow name"
                    placeholder="Workflow Name"
                    value={wfName}
                    onChange={(e) => setWfName(e.target.value)}
                    style={{ width: '150px' }}
                  />
                  <input
                    aria-label="Cron schedule"
                    placeholder="Optional cron (e.g. 0 9 * * *)"
                    value={wfCron}
                    onChange={(e) => setWfCron(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  <button
                    type="submit"
                    className="btn-primary btn-xs"
                    disabled={!props.api || !props.project}
                  >
                    Create Workflow
                  </button>
                </div>
                <textarea
                  aria-label="Workflow steps JSON"
                  rows={5}
                  value={wfStepsJson}
                  onChange={(e) => setWfStepsJson(e.target.value)}
                />
              </form>

              <div className="context-list">
                {workflows.length === 0 ? (
                  <div className="empty-state">No deterministic workflows defined yet.</div>
                ) : (
                  workflows.map((wf) => (
                    <div key={wf.id} className="context-card">
                      <div className="item-row">
                        <div className="header-actions">
                          <span className="status-pill">v{wf.version}</span>
                          <strong>{wf.name}</strong>
                          <span className="item-sub">({wf.steps.length} steps)</span>
                        </div>
                        <div className="header-actions">
                          <button
                            type="button"
                            className="btn-primary btn-xs"
                            onClick={() => {
                              if (!props.api) return;
                              void props.api
                                .triggerWorkflowRun(wf.id, { triggerKind: 'manual' })
                                .then((res) =>
                                  setWorkflowRuns((prev) => [
                                    res.run,
                                    ...prev.filter((r) => r.id !== res.run.id),
                                  ]),
                                )
                                .catch((err: unknown) =>
                                  props.onError(err instanceof Error ? err.message : String(err)),
                                );
                            }}
                          >
                            Run Now
                          </button>
                          <button
                            type="button"
                            className="btn-danger btn-xs"
                            onClick={() => {
                              if (!props.api) return;
                              void props.api
                                .deleteWorkflow(wf.id)
                                .then(() =>
                                  setWorkflows((prev) => prev.filter((item) => item.id !== wf.id)),
                                )
                                .catch((err: unknown) =>
                                  props.onError(err instanceof Error ? err.message : String(err)),
                                );
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                      <div className="item-sub">
                        Triggers:{' '}
                        {wf.triggers.map((t) => (t.cron ? `${t.kind}(${t.cron})` : t.kind)).join(', ')}
                      </div>
                    </div>
                  ))
                )}

                {workflowRuns.map((wfr) => (
                  <div key={wfr.id} className="context-card">
                    <div className="item-row">
                      <div className="header-actions">
                        <span className={`status-pill status-${wfr.status}`}>{wfr.status}</span>
                        <strong>{wfr.id.slice(0, 12)}</strong>
                        <span className="item-sub">
                          trigger:{wfr.triggerKind} · v{wfr.workflowVersion}
                        </span>
                      </div>
                      {wfr.status === 'queued' ||
                      wfr.status === 'running' ||
                      wfr.status === 'awaiting_approval' ? (
                        <button
                          type="button"
                          className="btn-danger btn-xs"
                          onClick={() => {
                            if (!props.api) return;
                            void props.api
                              .cancelWorkflowRun(wfr.id)
                              .then((updated) =>
                                setWorkflowRuns((prev) =>
                                  prev.map((item) => (item.id === updated.id ? updated : item)),
                                ),
                              );
                          }}
                        >
                          Cancel
                        </button>
                      ) : null}
                    </div>
                    {wfr.steps.map((st) => (
                      <div key={st.id} className="item-row" style={{ marginTop: '4px' }}>
                        <span className="item-sub">
                          [{st.status}] {st.stepKey} ({st.kind}) · attempt {st.attempt}
                          {st.exitCode !== null ? ` · exit=${st.exitCode}` : ''}
                          {st.artifacts.length > 0 ? ` · artifacts=${st.artifacts.length}` : ''}
                        </span>
                        {st.status === 'awaiting_approval' ? (
                          <div className="header-actions">
                            <button
                              type="button"
                              className="btn-primary btn-xs"
                              onClick={() => {
                                if (!props.api) return;
                                void props.api
                                  .resolveWorkflowApproval(wfr.id, st.stepKey, 'approve')
                                  .then((updated) =>
                                    setWorkflowRuns((prev) =>
                                      prev.map((item) => (item.id === updated.id ? updated : item)),
                                    ),
                                  );
                              }}
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              className="btn-danger btn-xs"
                              onClick={() => {
                                if (!props.api) return;
                                void props.api
                                  .resolveWorkflowApproval(wfr.id, st.stepKey, 'reject', 'Rejected from UI')
                                  .then((updated) =>
                                    setWorkflowRuns((prev) =>
                                      prev.map((item) => (item.id === updated.id ? updated : item)),
                                    ),
                                  );
                              }}
                            >
                              Reject
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      ) : null}

      {activeTab === 'extensions' ? (
        <div className="context-workspace">
          <div className="editor-toolbar">
            <div className="header-actions">
              <button
                type="button"
                className={`tab-btn btn-xs ${extSubView === 'mcp' ? 'active' : ''}`}
                onClick={() => setExtSubView('mcp')}
              >
                MCP Servers ({mcpServers.length})
              </button>
              <button
                type="button"
                className={`tab-btn btn-xs ${extSubView === 'skills' ? 'active' : ''}`}
                onClick={() => setExtSubView('skills')}
              >
                Skills ({skills.length})
              </button>
              <button
                type="button"
                className={`tab-btn btn-xs ${extSubView === 'nodes' ? 'active' : ''}`}
                onClick={() => setExtSubView('nodes')}
              >
                Nodes ({nodes.filter((n) => n.status === 'active').length})
              </button>
              <button
                type="button"
                className={`tab-btn btn-xs ${extSubView === 'system' ? 'active' : ''}`}
                onClick={() => setExtSubView('system')}
              >
                System
              </button>
            </div>
            <span
              className={`status-pill ${sandboxCaps?.supported ? 'status-running' : 'status-awaiting_approval'}`}
              title={sandboxCaps?.diagnostic ?? ''}
            >
              OS Sandbox: {sandboxCaps ? sandboxCaps.engine : '...'}
            </span>
          </div>

          {extSubView === 'mcp' ? (
            <>
              <form
                className="context-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!props.api || !props.project || !mcpName.trim() || !mcpCmd.trim()) return;
                  const args = mcpArgsText
                    .split(/\s+/u)
                    .map((s) => s.trim())
                    .filter((s) => s.length > 0);
                  const allowedTools = mcpAllowedText
                    .split(',')
                    .map((s) => s.trim())
                    .filter((s) => s.length > 0);
                  void props.api
                    .createMcpServer(props.project.id, {
                      name: mcpName.trim(),
                      transport: 'stdio',
                      command: mcpCmd.trim(),
                      args,
                      allowedTools,
                    })
                    .then((created) => {
                      setMcpServers((prev) => [created, ...prev]);
                      setMcpName('');
                      setMcpCmd('');
                      setMcpArgsText('');
                      setMcpAllowedText('');
                    })
                    .catch((err: unknown) =>
                      props.onError(err instanceof Error ? err.message : String(err)),
                    );
                }}
              >
                <div className="header-actions">
                  <input
                    aria-label="MCP server name"
                    placeholder="MCP Name"
                    value={mcpName}
                    onChange={(e) => setMcpName(e.target.value)}
                    style={{ width: '120px' }}
                  />
                  <input
                    aria-label="MCP command"
                    placeholder="stdio command (e.g. npx)"
                    value={mcpCmd}
                    onChange={(e) => setMcpCmd(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  <button
                    type="submit"
                    className="btn-primary btn-xs"
                    disabled={!props.api || !props.project || !mcpName.trim() || !mcpCmd.trim()}
                  >
                    Add MCP
                  </button>
                </div>
                <div className="header-actions">
                  <input
                    aria-label="MCP args"
                    placeholder="Args (space-separated)"
                    value={mcpArgsText}
                    onChange={(e) => setMcpArgsText(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  <input
                    aria-label="MCP allowed tools"
                    placeholder="Allowed tools (comma-separated, empty=all)"
                    value={mcpAllowedText}
                    onChange={(e) => setMcpAllowedText(e.target.value)}
                    style={{ flex: 1 }}
                  />
                </div>
              </form>

              <div className="context-list">
                {mcpServers.length === 0 ? (
                  <div className="empty-state">No MCP servers configured for this project.</div>
                ) : (
                  mcpServers.map((srv) => {
                    const probe = mcpProbeMap[srv.id];
                    return (
                      <div key={srv.id} className="context-card">
                        <div className="item-row">
                          <div className="header-actions">
                            <span className={`status-pill ${srv.enabled ? 'status-running' : 'status-failed'}`}>
                              {srv.enabled ? 'enabled' : 'disabled'}
                            </span>
                            <span className="status-pill">{srv.scope}</span>
                            <strong>{srv.name}</strong>
                          </div>
                          <div className="header-actions">
                            <button
                              type="button"
                              className="btn-secondary btn-xs"
                              onClick={() => {
                                if (!props.api) return;
                                void props.api
                                  .probeMcpServer(srv.id)
                                  .then((res) =>
                                    setMcpProbeMap((prev) => ({ ...prev, [srv.id]: res })),
                                  )
                                  .catch((err: unknown) =>
                                    props.onError(err instanceof Error ? err.message : String(err)),
                                  );
                              }}
                            >
                              Probe
                            </button>
                            <button
                              type="button"
                              className="btn-secondary btn-xs"
                              onClick={() => {
                                if (!props.api) return;
                                void props.api
                                  .updateMcpServer(srv.id, { enabled: !srv.enabled })
                                  .then((updated) =>
                                    setMcpServers((prev) =>
                                      prev.map((item) => (item.id === updated.id ? updated : item)),
                                    ),
                                  );
                              }}
                            >
                              {srv.enabled ? 'Disable' : 'Enable'}
                            </button>
                            <button
                              type="button"
                              className="btn-danger btn-xs"
                              onClick={() => {
                                if (!props.api) return;
                                void props.api
                                  .deleteMcpServer(srv.id)
                                  .then(() =>
                                    setMcpServers((prev) => prev.filter((item) => item.id !== srv.id)),
                                  );
                              }}
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                        <div className="item-sub">
                          {srv.transport}: {srv.command ?? srv.url ?? ''} {srv.args.join(' ')}
                        </div>
                        {srv.allowedTools.length > 0 ? (
                          <div className="item-sub">Allowed tools: {srv.allowedTools.join(', ')}</div>
                        ) : null}
                        {probe ? (
                          <div className="item-sub">
                            Probe: {probe.status} ({probe.latencyMs}ms) · scoped tools:{' '}
                            {probe.scopedTools.join(', ') || probe.diagnostic || 'none'}
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            </>
          ) : extSubView === 'skills' ? (
            <>
              <div className="context-form">
                <div className="item-row">
                  <span className="item-sub">Discovers .sapcode/skills/*/SKILL.md &amp; .agents/skills/*/SKILL.md</span>
                  <button
                    type="button"
                    className="btn-primary btn-xs"
                    disabled={!props.api || !props.project}
                    onClick={() => {
                      if (!props.api || !props.project) return;
                      void props.api
                        .discoverSkills(props.project.id)
                        .then(() => props.api?.listSkills(props.project!.id).then(setSkills))
                        .catch((err: unknown) =>
                          props.onError(err instanceof Error ? err.message : String(err)),
                        );
                    }}
                  >
                    Scan Project Skills
                  </button>
                </div>
              </div>

              <div className="context-list">
                {skills.length === 0 ? (
                  <div className="empty-state">No SKILL.md entries discovered yet.</div>
                ) : (
                  skills.map((sk) => (
                    <div key={sk.id} className="context-card">
                      <div className="item-row">
                        <div className="header-actions">
                          <span className={`status-pill ${sk.enabled ? 'status-running' : 'status-failed'}`}>
                            {sk.enabled ? 'enabled' : 'disabled'}
                          </span>
                          <span className="status-pill">{sk.selectionMode}</span>
                          <strong>{sk.name}</strong>
                        </div>
                        <div className="header-actions">
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            onClick={() => {
                              if (!props.api) return;
                              const nextMode = sk.selectionMode === 'auto' ? 'manual' : 'auto';
                              void props.api
                                .updateSkill(sk.id, { selectionMode: nextMode })
                                .then((updated) =>
                                  setSkills((prev) =>
                                    prev.map((item) => (item.id === updated.id ? updated : item)),
                                  ),
                                );
                            }}
                          >
                            {sk.selectionMode === 'auto' ? 'Set Manual' : 'Set Auto'}
                          </button>
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            onClick={() => {
                              if (!props.api) return;
                              void props.api
                                .updateSkill(sk.id, { enabled: !sk.enabled })
                                .then((updated) =>
                                  setSkills((prev) =>
                                    prev.map((item) => (item.id === updated.id ? updated : item)),
                                  ),
                                );
                            }}
                          >
                            {sk.enabled ? 'Disable' : 'Enable'}
                          </button>
                        </div>
                      </div>
                      <div className="item-sub">
                        {sk.sourcePath} · sha256:{sk.contentSha256.slice(0, 12)}
                      </div>
                      {sk.description ? <div className="event-body">{sk.description}</div> : null}
                    </div>
                  ))
                )}
              </div>
            </>
          ) : extSubView === 'nodes' ? (
            <>
              <div className="context-form">
                <div className="header-actions">
                  <input
                    aria-label="Pairing label"
                    placeholder="Node label (optional)"
                    value={pairingLabel}
                    onChange={(e) => setPairingLabel(e.target.value)}
                    style={{ width: '160px' }}
                  />
                  <button
                    type="button"
                    className="btn-primary btn-xs"
                    disabled={!props.api}
                    onClick={() => {
                      if (!props.api) return;
                      const label = pairingLabel.trim();
                      void props.api
                        .createPairingToken(300, label.length > 0 ? label : undefined)
                        .then((issued) => {
                          setPairingToken(issued);
                          setPairingLabel('');
                        })
                        .catch((err: unknown) =>
                          props.onError(err instanceof Error ? err.message : String(err)),
                        );
                    }}
                  >
                    Generate Pairing Code
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    disabled={!props.api}
                    onClick={() => {
                      if (!props.api) return;
                      void props.api
                        .listPairedNodes()
                        .then(setNodes)
                        .catch((err: unknown) =>
                          props.onError(err instanceof Error ? err.message : String(err)),
                        );
                    }}
                  >
                    Refresh
                  </button>
                </div>
                {pairingToken ? (
                  <div className="item-sub" style={{ marginTop: '8px' }}>
                    <strong>Single-use pairing token:</strong>{' '}
                    <code>{pairingToken.pairingToken}</code> · Expires: {pairingToken.expiresAt}
                  </div>
                ) : null}
              </div>

              <div className="context-list">
                {nodes.length === 0 ? (
                  <div className="empty-state">
                    No remote companion or worker nodes paired yet.
                  </div>
                ) : (
                  nodes.map((node) => (
                    <div key={node.id} className="context-card">
                      <div className="item-row">
                        <div className="header-actions">
                          <span
                            className={`status-pill ${
                              node.status === 'active' ? 'status-running' : 'status-failed'
                            }`}
                          >
                            {node.status}
                          </span>
                          <strong>{node.name}</strong>
                          <span className="status-pill">{node.role}</span>
                        </div>
                        {node.status === 'active' ? (
                          <button
                            type="button"
                            className="btn-danger btn-xs"
                            disabled={!props.api}
                            onClick={() => {
                              if (!props.api) return;
                              void props.api
                                .revokePairedNode(node.id)
                                .then((revoked) =>
                                  setNodes((prev) =>
                                    prev.map((item) => (item.id === revoked.id ? revoked : item)),
                                  ),
                                )
                                .catch((err: unknown) =>
                                  props.onError(err instanceof Error ? err.message : String(err)),
                                );
                            }}
                          >
                            Revoke
                          </button>
                        ) : null}
                      </div>
                      <div className="item-sub">
                        {node.platform} · Last seen: {node.lastSeenAt}
                        {node.capabilities.length > 0
                          ? ` · Caps: ${node.capabilities.join(', ')}`
                          : ''}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <>
              <div className="context-card">
                <div className="item-row">
                  <div className="header-actions">
                    <span
                      className={`status-pill ${
                        telemetry?.enabled ? 'status-running' : 'status-failed'
                      }`}
                    >
                      {telemetry?.enabled ? 'OPTED IN' : 'OFF (DEFAULT)'}
                    </span>
                    <strong>Opt-In Telemetry</strong>
                  </div>
                  <div className="header-actions">
                    <button
                      type="button"
                      className="btn-secondary btn-xs"
                      disabled={!props.api}
                      onClick={() => {
                        if (!props.api) return;
                        const nextEnabled = !(telemetry?.enabled ?? false);
                        void props.api
                          .updateTelemetryPreferences({ enabled: nextEnabled })
                          .then(setTelemetry)
                          .catch((err: unknown) =>
                            props.onError(err instanceof Error ? err.message : String(err)),
                          );
                      }}
                    >
                      {telemetry?.enabled ? 'Disable Telemetry' : 'Enable Opt-In Telemetry'}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary btn-xs"
                      disabled={!props.api || !telemetry?.enabled}
                      onClick={() => {
                        if (!props.api || !telemetry) return;
                        void props.api
                          .updateTelemetryPreferences({
                            crashReports: !telemetry.crashReports,
                          })
                          .then(setTelemetry)
                          .catch((err: unknown) =>
                            props.onError(err instanceof Error ? err.message : String(err)),
                          );
                      }}
                    >
                      Crash Reports: {telemetry?.crashReports ? 'ON' : 'OFF'}
                    </button>
                  </div>
                </div>
                <div className="item-sub">
                  Zero-default local-first privacy. Telemetry stays disabled unless explicitly opted in.
                  {telemetry?.updatedAt ? ` · Updated: ${telemetry.updatedAt}` : ''}
                </div>
              </div>

              <div className="context-card" style={{ marginTop: '8px' }}>
                <div className="item-row">
                  <strong>Redacted Diagnostics Bundle</strong>
                  <button
                    type="button"
                    className="btn-primary btn-xs"
                    disabled={!props.api}
                    onClick={() => {
                      if (!props.api) return;
                      void props.api
                        .getDiagnosticsBundle()
                        .then(setDiagBundle)
                        .catch((err: unknown) =>
                          props.onError(err instanceof Error ? err.message : String(err)),
                        );
                    }}
                  >
                    Export Redacted Diagnostics
                  </button>
                </div>
                {diagBundle ? (
                  <pre className="event-body" style={{ marginTop: '8px', whiteSpace: 'pre-wrap' }}>
                    {JSON.stringify(diagBundle, null, 2)}
                  </pre>
                ) : (
                  <div className="item-sub">
                    Captures schema version, migration history, OS sandbox capabilities, runtime health, and redacted audit events.
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      ) : null}

      {activeTab === 'terminal' ? (
        <TerminalPanel
          api={props.api}
          ptyId={props.ptyId}
          projectId={props.project?.id ?? ''}
          onPtyCreated={props.onPtyCreated}
          onPtyClosed={props.onPtyClosed}
        />
      ) : null}
    </section>
  );
}
