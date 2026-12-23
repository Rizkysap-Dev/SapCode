import React, { useEffect, useRef, useState } from 'react';
import { EditorView, basicSetup } from 'codemirror';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import type { FileEntry, Project } from '@sapcode/contracts';
import type { CoreApiClient, FileSearchMatch } from '../api.js';
import { getLanguageExtension } from '../editor-languages.js';
import {
  IconChevronDown,
  IconChevronRight,
  IconFileCode,
  IconFolder,
  IconPanelLeft,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconTrash,
  IconX,
} from './Icons.js';

interface OpenEditorTab {
  readonly relativePath: string;
  readonly name: string;
  readonly savedContent: string;
  readonly draftContent: string;
  readonly size: number;
  readonly truncated: boolean;
  readonly isBinary: boolean;
}

const obsidianHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: '#c4b5fd' },
  { tag: [tags.string, tags.special(tags.string)], color: '#86efac' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#eab308' },
  { tag: [tags.propertyName, tags.attributeName], color: '#93c5fd' },
  { tag: [tags.function(tags.variableName), tags.definition(tags.variableName)], color: '#93c5fd' },
  { tag: [tags.typeName, tags.className], color: '#7dd3fc' },
  { tag: tags.comment, color: '#63636b', fontStyle: 'italic' },
  { tag: [tags.punctuation, tags.bracket], color: '#9a9aa2' },
]);

const porcelainHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: '#6d28d9' },
  { tag: [tags.string, tags.special(tags.string)], color: '#15803d' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#c27803' },
  { tag: [tags.propertyName, tags.attributeName], color: '#1d4ed8' },
  { tag: [tags.function(tags.variableName), tags.definition(tags.variableName)], color: '#1d4ed8' },
  { tag: [tags.typeName, tags.className], color: '#0369a1' },
  { tag: tags.comment, color: '#8a8d96', fontStyle: 'italic' },
  { tag: [tags.punctuation, tags.bracket], color: '#585a62' },
]);

interface FileExplorerEditorProps {
  readonly api: CoreApiClient | null;
  readonly project: Project | null;
  readonly externalOpenRequest: { readonly path: string; readonly nonce: number } | null;
  readonly searchFocusNonce?: number;
  readonly onError: (msg: string) => void;
  readonly onFileSaved?: () => void;
  readonly theme?: 'dark' | 'light';
}

function FileTypeIcon({ name }: { readonly name: string }): React.ReactElement {
  const lower = name.toLowerCase();
  const color =
    lower.endsWith('.ts') || lower.endsWith('.tsx')
      ? '#60a5fa'
      : lower.endsWith('.rs')
        ? '#f59e0b'
        : lower.endsWith('.json') || lower.endsWith('.toml')
          ? '#eab308'
          : lower.endsWith('.css') || lower.endsWith('.scss')
            ? '#38bdf8'
            : lower.endsWith('.md')
              ? '#9a9aa2'
              : 'currentColor';
  return (
    <span style={{ display: 'inline-flex', color, flexShrink: 0 }} aria-hidden="true">
      <IconFileCode size={13} />
    </span>
  );
}

export function FileExplorerEditor(props: FileExplorerEditorProps): React.ReactElement {
  const [dirCache, setDirCache] = useState<Record<string, FileEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set(['.']));
  const [tabs, setTabs] = useState<OpenEditorTab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [treeOpen, setTreeOpen] = useState(true);
  const [saving, setSaving] = useState(false);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [searchMode, setSearchMode] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatches, setSearchMatches] = useState<FileSearchMatch[]>([]);
  const [searching, setSearching] = useState(false);

  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const editorViewRef = useRef<EditorView | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const activeTab = tabs.find((t) => t.relativePath === activePath) ?? null;

  async function loadDir(dirPath: string): Promise<void> {
    if (!props.api || !props.project) return;
    try {
      const list = await props.api.listFiles(props.project.id, dirPath);
      setDirCache((prev) => ({ ...prev, [dirPath]: list }));
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    setDirCache({});
    setExpandedDirs(new Set(['.']));
    setTabs([]);
    setActivePath(null);
    if (props.api && props.project) {
      void props.api
        .listFiles(props.project.id, '.')
        .then((list) => setDirCache({ '.': list }))
        .catch((err: unknown) => props.onError(err instanceof Error ? err.message : String(err)));
    }
  }, [props.api, props.project?.id]);

  async function openFile(relativePath: string): Promise<void> {
    if (!props.api || !props.project) return;
    const normalized = relativePath.replace(/\\/gu, '/').replace(/^\/+/u, '');
    const alreadyOpen = tabs.find((t) => t.relativePath === normalized);
    if (alreadyOpen) {
      setActivePath(normalized);
      return;
    }
    try {
      const loaded = await props.api.readFile(props.project.id, normalized);
      const name = loaded.relativePath.split('/').pop() ?? loaded.relativePath;
      const newTab: OpenEditorTab = {
        relativePath: loaded.relativePath,
        name,
        savedContent: loaded.content,
        draftContent: loaded.content,
        size: loaded.size,
        truncated: loaded.truncated,
        isBinary: loaded.isBinary,
      };
      setTabs((prev) =>
        prev.some((t) => t.relativePath === loaded.relativePath) ? prev : [...prev, newTab],
      );
      setActivePath(loaded.relativePath);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    if (props.externalOpenRequest && props.project && props.api) {
      void openFile(props.externalOpenRequest.path);
    }
  }, [props.externalOpenRequest?.nonce]);

  useEffect(() => {
    if ((props.searchFocusNonce ?? 0) > 0) {
      setTreeOpen(true);
      setSearchMode(true);
      setTimeout(() => searchInputRef.current?.focus(), 0);
    }
  }, [props.searchFocusNonce]);

  async function refreshTree(): Promise<void> {
    const dirs = Array.from(expandedDirs);
    if (!dirs.includes('.')) dirs.unshift('.');
    await Promise.all(dirs.map((d) => loadDir(d)));
  }

  async function handleCreateFile(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!props.api || !props.project) return;
    const cleanPath = newFileName.trim().replace(/\\/gu, '/').replace(/^\/+/u, '');
    if (!cleanPath) return;
    try {
      await props.api.writeFile(props.project.id, cleanPath, '');
      setNewFileName('');
      setNewFileOpen(false);
      await refreshTree();
      await openFile(cleanPath);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRenameSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!props.api || !props.project || !renamingPath) return;
    const nextPath = renameValue.trim().replace(/\\/gu, '/').replace(/^\/+/u, '');
    if (!nextPath || nextPath === renamingPath) {
      setRenamingPath(null);
      return;
    }
    try {
      const res = await props.api.renameFile(props.project.id, renamingPath, nextPath);
      const nextName = res.toPath.split('/').pop() ?? res.toPath;
      setTabs((prev) =>
        prev.map((t) =>
          t.relativePath === res.fromPath
            ? { ...t, relativePath: res.toPath, name: nextName }
            : t,
        ),
      );
      if (activePath === res.fromPath) {
        setActivePath(res.toPath);
      }
      setRenamingPath(null);
      await refreshTree();
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDeleteEntry(entry: FileEntry): Promise<void> {
    if (!props.api || !props.project) return;
    if (!window.confirm(`Delete "${entry.relativePath}" from workspace?`)) return;
    try {
      await props.api.deleteFile(props.project.id, entry.relativePath);
      const prefix = `${entry.relativePath}/`;
      setTabs((prev) => {
        const remaining = prev.filter(
          (t) => t.relativePath !== entry.relativePath && !t.relativePath.startsWith(prefix),
        );
        if (
          activePath &&
          (activePath === entry.relativePath || activePath.startsWith(prefix))
        ) {
          setActivePath(remaining[0]?.relativePath ?? null);
        }
        return remaining;
      });
      await refreshTree();
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRunSearch(e?: React.FormEvent): Promise<void> {
    e?.preventDefault();
    if (!props.api || !props.project) return;
    const q = searchQuery.trim();
    if (!q) {
      setSearchMatches([]);
      return;
    }
    setSearching(true);
    try {
      const res = await props.api.searchFiles(props.project.id, q);
      setSearchMatches(res.matches);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  }

  function toggleDir(dirPath: string): void {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) {
        next.delete(dirPath);
      } else {
        next.add(dirPath);
        if (!dirCache[dirPath]) {
          void loadDir(dirPath);
        }
      }
      return next;
    });
  }

  async function saveActiveTab(): Promise<void> {
    if (!props.api || !props.project || !activeTab) return;
    if (activeTab.isBinary || activeTab.truncated) return;
    const currentDoc = editorViewRef.current
      ? editorViewRef.current.state.doc.toString()
      : activeTab.draftContent;
    setSaving(true);
    try {
      await props.api.writeFile(props.project.id, activeTab.relativePath, currentDoc);
      setTabs((prev) =>
        prev.map((t) =>
          t.relativePath === activeTab.relativePath
            ? { ...t, savedContent: currentDoc, draftContent: currentDoc }
            : t,
        ),
      );
      props.onFileSaved?.();
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  function revertActiveTab(): void {
    if (!activeTab) return;
    const saved = activeTab.savedContent;
    setTabs((prev) =>
      prev.map((t) =>
        t.relativePath === activeTab.relativePath ? { ...t, draftContent: saved } : t,
      ),
    );
    const view = editorViewRef.current;
    if (view && view.state.doc.toString() !== saved) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: saved },
      });
    }
  }

  function closeTab(relPath: string): void {
    const closing = tabs.find((t) => t.relativePath === relPath);
    if (
      closing &&
      closing.draftContent !== closing.savedContent &&
      !window.confirm(`Close "${closing.name}" with unsaved changes?`)
    ) {
      return;
    }
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.relativePath === relPath);
      const next = prev.filter((t) => t.relativePath !== relPath);
      if (activePath === relPath) {
        const fallback = next[Math.min(idx, next.length - 1)]?.relativePath ?? null;
        setActivePath(fallback);
      }
      return next;
    });
  }

  useEffect(() => {
    const host = editorHostRef.current;
    if (!host) return;

    const currentTab = tabs.find((t) => t.relativePath === activePath) ?? null;
    const initialDoc = currentTab
      ? currentTab.isBinary
        ? `// Binary file (${currentTab.size} bytes) — preview disabled`
        : currentTab.draftContent
      : '// Select a file in the tree or press ⌘P to quick-open\n';
    const isReadOnly = !currentTab || currentTab.isBinary || currentTab.truncated;
    const isDark = props.theme !== 'light';

    const view = new EditorView({
      doc: initialDoc,
      extensions: [
        basicSetup,
        getLanguageExtension(currentTab?.relativePath ?? ''),
        EditorView.theme({}, { dark: isDark }),
        syntaxHighlighting(isDark ? obsidianHighlightStyle : porcelainHighlightStyle),
        EditorView.editable.of(!isReadOnly),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && currentTab && !isReadOnly) {
            const nextDoc = update.state.doc.toString();
            setTabs((prev) =>
              prev.map((t) =>
                t.relativePath === currentTab.relativePath ? { ...t, draftContent: nextDoc } : t,
              ),
            );
          }
        }),
      ],
      parent: host,
    });
    editorViewRef.current = view;

    return () => {
      editorViewRef.current = null;
      view.destroy();
    };
  }, [activeTab?.relativePath, activeTab?.isBinary, activeTab?.truncated, props.theme]);

  function renderTreeRows(dirPath: string, depth: number): React.ReactNode {
    const list = dirCache[dirPath] ?? [];
    if (list.length === 0) {
      return depth === 0 ? (
        <div className="tree-empty">Empty workspace</div>
      ) : (
        <div className="tree-empty" style={{ paddingLeft: `${12 + depth * 14}px` }}>
          Empty directory
        </div>
      );
    }

    return list.map((entry) => {
      const isDir = entry.kind === 'directory';
      const isExpanded = isDir && expandedDirs.has(entry.relativePath);
      const isSelected = !isDir && activePath === entry.relativePath;

      return (
        <React.Fragment key={entry.relativePath}>
          {renamingPath === entry.relativePath ? (
            <form
              className="tree-inline-form"
              style={{ paddingLeft: `${10 + depth * 14}px` }}
              onSubmit={(e) => void handleRenameSubmit(e)}
            >
              <input
                type="text"
                className="tree-inline-input mono"
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setRenamingPath(null);
                }}
                autoFocus
                aria-label="Rename path"
              />
            </form>
          ) : (
            <div className={`tree-row-wrap ${isSelected ? 'active' : ''}`}>
              <button
                type="button"
                className={`tree-node-btn ${isSelected ? 'active' : ''}`}
                style={{ paddingLeft: `${10 + depth * 14}px` }}
                title={entry.relativePath}
                onClick={() =>
                  isDir ? toggleDir(entry.relativePath) : void openFile(entry.relativePath)
                }
              >
                <span className="tree-chevron">
                  {isDir ? (
                    isExpanded ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />
                  ) : null}
                </span>
                {isDir ? <IconFolder size={13} /> : <FileTypeIcon name={entry.name} />}
                <span className="tree-node-label">{entry.name}</span>
              </button>
              <span className="tree-row-actions">
                <button
                  type="button"
                  className="icon-btn"
                  title="Rename"
                  aria-label={`Rename ${entry.name}`}
                  onClick={() => {
                    setRenamingPath(entry.relativePath);
                    setRenameValue(entry.relativePath);
                  }}
                >
                  <IconPencil size={11} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="Delete"
                  aria-label={`Delete ${entry.name}`}
                  onClick={() => void handleDeleteEntry(entry)}
                >
                  <IconTrash size={11} />
                </button>
              </span>
            </div>
          )}
          {isDir && isExpanded ? renderTreeRows(entry.relativePath, depth + 1) : null}
        </React.Fragment>
      );
    });
  }

  const isDirty = activeTab ? activeTab.draftContent !== activeTab.savedContent : false;

  return (
    <div
      className={`explorer-editor-split ${treeOpen ? '' : 'tree-collapsed'}`}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          void saveActiveTab();
        }
      }}
    >
      {treeOpen ? (
        <div className="recursive-tree">
          <div className="tree-toolbar">
            <span className="section-label">{searchMode ? 'SEARCH' : 'FILES'}</span>
            <div className="header-actions" style={{ gap: '4px' }}>
              <button
                type="button"
                className={`icon-btn ${searchMode ? 'active' : ''}`}
                title="Search workspace files (⌘⇧F)"
                aria-label="Search workspace files"
                onClick={() => {
                  setSearchMode((prev) => !prev);
                  setTimeout(() => searchInputRef.current?.focus(), 0);
                }}
              >
                <IconSearch size={12} />
              </button>
              <button
                type="button"
                className={`icon-btn ${newFileOpen ? 'active' : ''}`}
                title="New file"
                aria-label="New file"
                onClick={() => {
                  setSearchMode(false);
                  setNewFileOpen((prev) => !prev);
                }}
              >
                <IconPlus size={12} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Refresh workspace tree"
                aria-label="Refresh file tree"
                onClick={() => void refreshTree()}
              >
                <IconRefresh size={12} />
              </button>
            </div>
          </div>

          {newFileOpen ? (
            <form className="tree-inline-form" onSubmit={(e) => void handleCreateFile(e)}>
              <input
                type="text"
                className="tree-inline-input mono"
                placeholder="path/to/file.ts"
                value={newFileName}
                onChange={(e) => setNewFileName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setNewFileOpen(false);
                }}
                autoFocus
                aria-label="New file relative path"
              />
            </form>
          ) : null}

          {searchMode ? (
            <div className="tree-search-pane">
              <form className="tree-inline-form" onSubmit={(e) => void handleRunSearch(e)}>
                <input
                  ref={searchInputRef}
                  type="text"
                  className="tree-inline-input mono"
                  placeholder="Search text… (Enter)"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  aria-label="Workspace search query"
                />
              </form>
              <div className="tree-scroll">
                {searching ? (
                  <div className="tree-empty">Searching…</div>
                ) : searchMatches.length === 0 ? (
                  <div className="tree-empty">
                    {searchQuery.trim() ? 'No matches' : 'Type query & press Enter'}
                  </div>
                ) : (
                  searchMatches.map((m, idx) => (
                    <button
                      key={`${m.relativePath}:${m.line}:${idx}`}
                      type="button"
                      className="tree-search-hit"
                      onClick={() => void openFile(m.relativePath)}
                      title={`${m.relativePath}:${m.line}`}
                    >
                      <span className="mono tree-search-path">
                        {m.relativePath}:{m.line}
                      </span>
                      <span className="mono tree-search-snippet">{m.text}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="tree-scroll">
              {props.project ? (
                renderTreeRows('.', 0)
              ) : (
                <div className="tree-empty">Select a workspace</div>
              )}
            </div>
          )}
        </div>
      ) : null}

      <div className="editor-pane">
        <div className="underline-tabs-bar" role="tablist" aria-label="Open files">
          <button
            type="button"
            className={`icon-btn ${treeOpen ? 'active' : ''}`}
            title={treeOpen ? 'Collapse file tree' : 'Expand file tree'}
            aria-label={treeOpen ? 'Collapse file tree' : 'Expand file tree'}
            onClick={() => setTreeOpen((prev) => !prev)}
          >
            <IconPanelLeft size={12} />
          </button>
          <div className="underline-tabs-scroll">
            {tabs.length === 0 ? (
              <span className="underline-tab-empty">No open files · Press ⌘P</span>
            ) : (
              tabs.map((tab) => {
                const tabDirty = tab.draftContent !== tab.savedContent;
                const isAct = tab.relativePath === activePath;
                return (
                  <div key={tab.relativePath} className={`underline-tab ${isAct ? 'active' : ''}`}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isAct}
                      className="underline-tab-btn"
                      title={tab.relativePath}
                      onClick={() => setActivePath(tab.relativePath)}
                    >
                      <FileTypeIcon name={tab.name} />
                      <span>{tab.name}</span>
                      {tabDirty ? <span className="tab-dirty-dot" title="Unsaved changes" /> : null}
                    </button>
                    <button
                      type="button"
                      className="underline-tab-close"
                      aria-label={`Close ${tab.name}`}
                      onClick={() => closeTab(tab.relativePath)}
                    >
                      <IconX size={11} />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {activeTab ? (
            <div className="editor-actions">
              {isDirty ? (
                <>
                  <button
                    type="button"
                    className="btn-ghost btn-xs"
                    onClick={revertActiveTab}
                  >
                    Revert
                  </button>
                  <button
                    type="button"
                    className="btn-cta btn-xs"
                    disabled={saving}
                    onClick={() => void saveActiveTab()}
                  >
                    {saving ? 'Saving...' : 'Save'}
                  </button>
                </>
              ) : (
                <span className="editor-clean-label">Saved</span>
              )}
            </div>
          ) : null}
        </div>

        {activeTab ? (
          <div className="ed-crumb mono">
            <span className="ed-crumb-path">
              {activeTab.relativePath.split('/').join(' › ')}
            </span>
            <span className="ed-crumb-meta">
              UTF-8 · {activeTab.size.toLocaleString()} B · {isDirty ? 'Modified' : 'Clean'}
            </span>
          </div>
        ) : null}

        <div ref={editorHostRef} className="codemirror-host" />
      </div>
    </div>
  );
}
