import React, { useEffect, useRef, useState } from 'react';
import { EditorView, basicSetup } from 'codemirror';
import { javascript } from '@codemirror/lang-javascript';
import type {
  ContextEntry,
  ContextEntryKind,
  FileEntry,
  GitDiffResult,
  GitStatus,
  MemoryEntryView,
  MemoryScope,
  Project,
  ReadFileResponse,
} from '@sapcode/contracts';
import type { CoreApiClient, ExternalIdeKind } from '../api.js';
import { TerminalPanel } from './TerminalPanel.js';

interface WorkspaceDrawerProps {
  readonly api: CoreApiClient | null;
  readonly project: Project | null;
  readonly ptyId: string | null;
  readonly onPtyCreated: (ptyId: string) => void;
  readonly onPtyClosed: () => void;
  readonly onError: (msg: string) => void;
}

type DrawerTab = 'files' | 'git' | 'context' | 'terminal';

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
