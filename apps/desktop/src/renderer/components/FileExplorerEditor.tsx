import React, { useEffect, useRef, useState } from 'react';
import { EditorView, basicSetup } from 'codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import type { FileEntry, Project } from '@sapcode/contracts';
import type { CoreApiClient } from '../api.js';
import {
  IconChevronDown,
  IconChevronRight,
  IconFileCode,
  IconFolder,
  IconPanelLeft,
  IconRefresh,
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
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: '#60a5fa' },
  { tag: [tags.string, tags.special(tags.string)], color: '#6ee7b7' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#fbbf24' },
  { tag: [tags.propertyName, tags.attributeName], color: '#93c5fd' },
  { tag: [tags.function(tags.variableName), tags.definition(tags.variableName)], color: '#f4f4f5' },
  { tag: [tags.typeName, tags.className], color: '#38bdf8' },
  { tag: tags.comment, color: '#71717a', fontStyle: 'italic' },
  { tag: [tags.punctuation, tags.bracket], color: '#a1a1aa' },
]);

const porcelainHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: '#1d4ed8' },
  { tag: [tags.string, tags.special(tags.string)], color: '#047857' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#b45309' },
  { tag: [tags.propertyName, tags.attributeName], color: '#1e40af' },
  { tag: [tags.function(tags.variableName), tags.definition(tags.variableName)], color: '#09090b' },
  { tag: [tags.typeName, tags.className], color: '#0369a1' },
  { tag: tags.comment, color: '#71717a', fontStyle: 'italic' },
  { tag: [tags.punctuation, tags.bracket], color: '#52525b' },
]);

interface FileExplorerEditorProps {
  readonly api: CoreApiClient | null;
  readonly project: Project | null;
  readonly externalOpenRequest: { readonly path: string; readonly nonce: number } | null;
  readonly onError: (msg: string) => void;
  readonly onFileSaved?: () => void;
  readonly theme?: 'dark' | 'light';
}

export function FileExplorerEditor(props: FileExplorerEditorProps): React.ReactElement {
  const [dirCache, setDirCache] = useState<Record<string, FileEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set(['.']));
  const [tabs, setTabs] = useState<OpenEditorTab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [treeOpen, setTreeOpen] = useState(true);
  const [saving, setSaving] = useState(false);

  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const editorViewRef = useRef<EditorView | null>(null);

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
        javascript({ typescript: true }),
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
          <button
            type="button"
            className={`tree-node-btn ${isSelected ? 'active' : ''}`}
            style={{ paddingLeft: `${10 + depth * 14}px` }}
            title={entry.relativePath}
            onClick={() => (isDir ? toggleDir(entry.relativePath) : void openFile(entry.relativePath))}
          >
            <span className="tree-chevron">
              {isDir ? (
                isExpanded ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />
              ) : null}
            </span>
            {isDir ? <IconFolder size={13} /> : <IconFileCode size={13} />}
            <span className="tree-node-label">{entry.name}</span>
          </button>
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
            <span className="section-label">FILES</span>
            <button
              type="button"
              className="icon-btn"
              title="Refresh workspace tree"
              aria-label="Refresh file tree"
              onClick={() => void loadDir('.')}
            >
              <IconRefresh size={12} />
            </button>
          </div>
          <div className="tree-scroll">
            {props.project ? (
              renderTreeRows('.', 0)
            ) : (
              <div className="tree-empty">Select a workspace</div>
            )}
          </div>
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

        <div ref={editorHostRef} className="codemirror-host" />
      </div>
    </div>
  );
}
