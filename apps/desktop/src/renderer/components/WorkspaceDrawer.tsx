import React, { useEffect, useRef, useState } from 'react';
import { EditorView, basicSetup } from 'codemirror';
import { javascript } from '@codemirror/lang-javascript';
import type {
  FileEntry,
  GitDiffResult,
  GitStatus,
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

type DrawerTab = 'files' | 'git' | 'terminal';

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
