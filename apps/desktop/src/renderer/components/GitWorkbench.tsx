import React, { useEffect, useMemo, useState } from 'react';
import type {
  GitBranchInfo,
  GitCheckpoint,
  GitDiffResult,
  GitLogEntry,
  GitPrStatusResponse,
  GitStatus,
  Project,
  WorktreeInfo,
} from '@sapcode/contracts';
import type { CoreApiClient } from '../api.js';
import {
  IconCheck,
  IconColumns,
  IconExternalLink,
  IconFileCode,
  IconGitBranch,
  IconPlus,
  IconRefresh,
  IconRotateCcw,
  IconSparkles,
} from './Icons.js';

interface GitWorkbenchProps {
  readonly api: CoreApiClient | null;
  readonly project: Project | null;
  readonly worktrees: readonly WorktreeInfo[];
  readonly onOpenFileInEditor: (relativePath: string) => void;
  readonly onStatusUpdated?: (status: GitStatus | null) => void;
  readonly onError: (msg: string) => void;
}

interface ParsedDiffLine {
  readonly kind: 'hunk' | 'add' | 'del' | 'meta' | 'ctx';
  readonly oldNum: string;
  readonly newNum: string;
  readonly text: string;
  readonly hunkPatch?: string;
}

type SplitDiffRow =
  | {
      readonly type: 'banner';
      readonly kind: 'hunk' | 'meta';
      readonly text: string;
      readonly hunkPatch?: string;
    }
  | {
      readonly type: 'pair';
      readonly leftNum: string;
      readonly leftText: string;
      readonly leftKind: 'del' | 'ctx' | 'empty';
      readonly rightNum: string;
      readonly rightText: string;
      readonly rightKind: 'add' | 'ctx' | 'empty';
    };

function buildSplitDiffRows(parsedLines: readonly ParsedDiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let i = 0;
  while (i < parsedLines.length) {
    const cur = parsedLines[i];
    if (!cur) break;
    if (cur.kind === 'hunk' || cur.kind === 'meta') {
      rows.push({
        type: 'banner',
        kind: cur.kind,
        text: cur.text,
        ...(cur.hunkPatch !== undefined ? { hunkPatch: cur.hunkPatch } : {}),
      });
      i += 1;
      continue;
    }
    if (cur.kind === 'ctx') {
      rows.push({
        type: 'pair',
        leftNum: cur.oldNum,
        leftText: cur.text,
        leftKind: 'ctx',
        rightNum: cur.newNum,
        rightText: cur.text,
        rightKind: 'ctx',
      });
      i += 1;
      continue;
    }

    const dels: ParsedDiffLine[] = [];
    while (i < parsedLines.length && parsedLines[i]?.kind === 'del') {
      const line = parsedLines[i];
      if (line) dels.push(line);
      i += 1;
    }
    const adds: ParsedDiffLine[] = [];
    while (i < parsedLines.length && parsedLines[i]?.kind === 'add') {
      const line = parsedLines[i];
      if (line) adds.push(line);
      i += 1;
    }

    const pairCount = Math.max(dels.length, adds.length);
    for (let k = 0; k < pairCount; k += 1) {
      const d = dels[k];
      const a = adds[k];
      rows.push({
        type: 'pair',
        leftNum: d?.oldNum ?? '',
        leftText: d?.text ?? '',
        leftKind: d ? 'del' : 'empty',
        rightNum: a?.newNum ?? '',
        rightText: a?.text ?? '',
        rightKind: a ? 'add' : 'empty',
      });
    }
  }
  return rows;
}

function parseUnifiedDiffLines(raw: string): ParsedDiffLine[] {
  if (!raw.trim()) return [];
  const lines = raw.split(/\r?\n/);
  const out: ParsedDiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let fileHeader: string[] = [];
  let inHeader = false;
  let isNewFile = false;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx] ?? '';
    if (line.startsWith('@@')) {
      inHeader = false;
      const m = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      oldLine = m ? Number(m[1] ?? '0') : 0;
      newLine = m ? Number(m[2] ?? '0') : 0;

      const bodyLines: string[] = [];
      for (let j = idx + 1; j < lines.length; j += 1) {
        const nextLine = lines[j] ?? '';
        if (nextLine.startsWith('@@') || nextLine.startsWith('diff --git ')) break;
        bodyLines.push(nextLine);
      }
      const hunkPatch =
        !isNewFile && fileHeader.length > 0 && bodyLines.length > 0
          ? `${[...fileHeader, line, ...bodyLines].join('\n')}\n`
          : undefined;

      out.push({
        kind: 'hunk',
        oldNum: '',
        newNum: '',
        text: line,
        ...(hunkPatch !== undefined ? { hunkPatch } : {}),
      });
    } else if (
      line.startsWith('diff --git ') ||
      line.startsWith('new file mode ') ||
      line.startsWith('deleted file mode ') ||
      line.startsWith('Binary files ') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ')
    ) {
      if (line.startsWith('diff --git ')) {
        fileHeader = [line];
        inHeader = true;
        isNewFile = false;
      } else if (inHeader) {
        fileHeader.push(line);
        if (line.startsWith('new file mode ') || line === '--- /dev/null') {
          isNewFile = true;
        }
      }
      out.push({ kind: 'meta', oldNum: '', newNum: '', text: line });
    } else if (line.startsWith('+')) {
      out.push({ kind: 'add', oldNum: '', newNum: String(newLine), text: line });
      newLine += 1;
    } else if (line.startsWith('-')) {
      out.push({ kind: 'del', oldNum: String(oldLine), newNum: '', text: line });
      oldLine += 1;
    } else {
      out.push({
        kind: 'ctx',
        oldNum: oldLine > 0 ? String(oldLine) : '',
        newNum: newLine > 0 ? String(newLine) : '',
        text: line,
      });
      if (oldLine > 0) oldLine += 1;
      if (newLine > 0) newLine += 1;
    }
  }
  return out;
}

export function GitWorkbench(props: GitWorkbenchProps): React.ReactElement {
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [diffResult, setDiffResult] = useState<GitDiffResult | null>(null);
  const [checkpoints, setCheckpoints] = useState<GitCheckpoint[]>([]);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [commitLog, setCommitLog] = useState<GitLogEntry[]>([]);
  const [newBranchOpen, setNewBranchOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [viewStaged, setViewStaged] = useState(false);
  const [diffLayout, setDiffLayout] = useState<'unified' | 'split'>('unified');
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [commitMsg, setCommitMsg] = useState('');
  const [committing, setCommitting] = useState(false);
  const [discardConfirmPath, setDiscardConfirmPath] = useState<string | null>(null);
  const [checkpointInput, setCheckpointInput] = useState('');
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [generatingMsg, setGeneratingMsg] = useState(false);
  const [prStatus, setPrStatus] = useState<GitPrStatusResponse | null>(null);
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [prDraft, setPrDraft] = useState(false);
  const [creatingPr, setCreatingPr] = useState(false);
  const [generatingPr, setGeneratingPr] = useState(false);

  async function refreshAll(overrideStaged = viewStaged, overrideFile = selectedFile): Promise<void> {
    if (!props.api || !props.project) return;
    try {
      const [st, df, cps, brs, log] = await Promise.all([
        props.api.getGitStatus(props.project.id),
        props.api.getGitDiff(props.project.id, overrideStaged, overrideFile ?? undefined),
        props.api.listCheckpoints(props.project.id).catch(() => []),
        props.api.listGitBranches(props.project.id).catch(() => []),
        props.api.getGitLog(props.project.id, 25).catch(() => []),
      ]);
      setStatus(st);
      setDiffResult(df);
      setCheckpoints(cps);
      setBranches(brs);
      setCommitLog(log);
      props.onStatusUpdated?.(st);
      void props.api
        .getGitPrStatus(props.project.id)
        .then(setPrStatus)
        .catch(() => setPrStatus(null));
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    setStatus(null);
    setDiffResult(null);
    setCheckpoints([]);
    setPrStatus(null);
    setSelectedFile(null);
    if (props.api && props.project) {
      void refreshAll(viewStaged, null);
    }
  }, [props.api, props.project?.id]);

  useEffect(() => {
    if (props.api && props.project) {
      void refreshAll(viewStaged, selectedFile);
    }
  }, [viewStaged, selectedFile]);

  const stagedFiles = useMemo(
    () => (status?.files ?? []).filter((f) => f.indexStatus !== '.' && f.indexStatus !== '?'),
    [status],
  );
  const unstagedFiles = useMemo(
    () => (status?.files ?? []).filter((f) => f.worktreeStatus !== '.' || f.indexStatus === '?'),
    [status],
  );

  const parsedLines = useMemo(
    () => parseUnifiedDiffLines(diffResult?.diff ?? ''),
    [diffResult?.diff],
  );
  const splitRows = useMemo(
    () => (diffLayout === 'split' ? buildSplitDiffRows(parsedLines) : []),
    [diffLayout, parsedLines],
  );

  async function handleStage(paths: readonly string[]): Promise<void> {
    if (!props.api || !props.project || paths.length === 0) return;
    setBusyPath(paths[0] ?? 'all');
    try {
      const next = await props.api.stageGitFiles(props.project.id, paths);
      setStatus(next);
      props.onStatusUpdated?.(next);
      await refreshAll(viewStaged, selectedFile);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPath(null);
    }
  }

  async function handleUnstage(paths: readonly string[]): Promise<void> {
    if (!props.api || !props.project || paths.length === 0) return;
    setBusyPath(paths[0] ?? 'all');
    try {
      const next = await props.api.unstageGitFiles(props.project.id, paths);
      setStatus(next);
      props.onStatusUpdated?.(next);
      await refreshAll(viewStaged, selectedFile);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPath(null);
    }
  }

  async function handleDiscard(filePath: string): Promise<void> {
    if (!props.api || !props.project) return;
    setBusyPath(filePath);
    try {
      const next = await props.api.discardGitFiles(props.project.id, [filePath]);
      setDiscardConfirmPath(null);
      setStatus(next);
      props.onStatusUpdated?.(next);
      await refreshAll(viewStaged, selectedFile === filePath ? null : selectedFile);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPath(null);
    }
  }

  async function handleCommit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!props.api || !props.project || !commitMsg.trim() || stagedFiles.length === 0) return;
    setCommitting(true);
    try {
      await props.api.commitGitChanges(props.project.id, { message: commitMsg.trim() });
      setCommitMsg('');
      setSelectedFile(null);
      await refreshAll(false, null);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setCommitting(false);
    }
  }

  async function handleGenerateCommitMessage(): Promise<void> {
    if (!props.api || !props.project) return;
    setGeneratingMsg(true);
    try {
      const res = await props.api.generateCommitMessage(
        props.project.id,
        stagedFiles.length > 0,
      );
      setCommitMsg(res.message);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setGeneratingMsg(false);
    }
  }

  async function handleAutoFillPr(): Promise<void> {
    if (!props.api || !props.project) return;
    setGeneratingPr(true);
    try {
      const draft = await props.api.generatePrDraft(props.project.id);
      setPrTitle(draft.title);
      setPrBody(draft.body);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setGeneratingPr(false);
    }
  }

  async function handleCreatePr(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!props.api || !props.project || !prTitle.trim()) return;
    setCreatingPr(true);
    try {
      await props.api.createGitPr(props.project.id, {
        title: prTitle.trim(),
        body: prBody.trim(),
        draft: prDraft,
      });
      setPrTitle('');
      setPrBody('');
      setPrDraft(false);
      const nextPr = await props.api.getGitPrStatus(props.project.id);
      setPrStatus(nextPr);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingPr(false);
    }
  }

  async function handleCreateCheckpoint(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!props.api || !props.project) return;
    const id = checkpointInput.trim() || `chk-${Date.now().toString(36)}`;
    try {
      await props.api.createCheckpoint(props.project.id, id);
      setCheckpointInput('');
      await refreshAll(viewStaged, selectedFile);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRestoreCheckpoint(checkpointId: string): Promise<void> {
    if (!props.api || !props.project) return;
    if (
      !window.confirm(
        `Restore checkpoint "${checkpointId}" into the working tree? Working-tree changes tracked by that checkpoint will be overwritten.`,
      )
    ) {
      return;
    }
    setBusyPath(checkpointId);
    try {
      await props.api.restoreGitCheckpoint(props.project.id, checkpointId);
      setSelectedFile(null);
      await refreshAll(viewStaged, null);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPath(null);
    }
  }

  async function handleSwitchBranch(branch: string, create = false): Promise<void> {
    if (!props.api || !props.project || !branch.trim()) return;
    setBusyPath('branch');
    try {
      const res = await props.api.switchGitBranch(props.project.id, {
        branch: branch.trim(),
        ...(create ? { create: true } : {}),
      });
      setBranches(res.branches);
      setStatus(res.status);
      props.onStatusUpdated?.(res.status);
      if (create) {
        setNewBranchName('');
        setNewBranchOpen(false);
      }
      await refreshAll(viewStaged, selectedFile);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPath(null);
    }
  }

  async function handleHunkAction(
    patch: string,
    action: 'stage' | 'unstage' | 'discard',
  ): Promise<void> {
    if (!props.api || !props.project) return;
    if (
      action === 'discard' &&
      !window.confirm('Discard this hunk from the working tree? This cannot be undone.')
    ) {
      return;
    }
    setBusyPath('hunk');
    try {
      await props.api.applyGitHunk(props.project.id, patch, action);
      await refreshAll(viewStaged, selectedFile);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPath(null);
    }
  }

  if (!props.project) {
    return <div className="empty-center">Select a repository to inspect Git diff &amp; changes.</div>;
  }

  return (
    <div className="git-workbench">
      <div className="git-topbar">
        <div className="git-branch-summary">
          <IconGitBranch size={13} />
          {branches.length > 0 ? (
            <select
              aria-label="Active Git branch"
              className="branch-select mono"
              value={status?.branch ?? branches.find((b) => b.current)?.name ?? ''}
              disabled={busyPath === 'branch'}
              onChange={(e) => {
                if (e.target.value) void handleSwitchBranch(e.target.value, false);
              }}
            >
              {branches.map((br) => (
                <option key={br.name} value={br.name}>
                  {br.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="mono">{status?.branch ?? 'detached'}</span>
          )}
          <button
            type="button"
            className={`icon-btn ${newBranchOpen ? 'active' : ''}`}
            title="Create & switch branch"
            aria-label="Create new branch"
            onClick={() => setNewBranchOpen((prev) => !prev)}
          >
            <IconPlus size={11} />
          </button>
          {status ? (
            <span className="git-ahead-behind mono">
              ↑{status.ahead} ↓{status.behind}
            </span>
          ) : null}
          {props.worktrees.length > 1 ? (
            <span className="git-wt-count mono">{props.worktrees.length} worktrees</span>
          ) : null}
        </div>

        <div className="git-topbar-actions">
          <button
            type="button"
            className={`btn-ghost btn-xs ${diffLayout === 'split' ? 'active' : ''}`}
            title={diffLayout === 'split' ? 'Switch to Unified Diff' : 'Switch to Side-by-Side Split Diff'}
            onClick={() => setDiffLayout((prev) => (prev === 'unified' ? 'split' : 'unified'))}
          >
            <IconColumns size={12} />
            <span>{diffLayout === 'split' ? 'Split' : 'Unified'}</span>
          </button>
          <div className="segmented-mini" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={!viewStaged}
              className={!viewStaged ? 'active' : ''}
              onClick={() => setViewStaged(false)}
            >
              Unstaged
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewStaged}
              className={viewStaged ? 'active' : ''}
              onClick={() => setViewStaged(true)}
            >
              Staged ({stagedFiles.length})
            </button>
          </div>
          <button
            type="button"
            className="icon-btn"
            title="Refresh git status"
            aria-label="Refresh git status"
            onClick={() => void refreshAll()}
          >
            <IconRefresh size={12} />
          </button>
        </div>
      </div>

      {newBranchOpen ? (
        <form
          className="branch-create-form"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSwitchBranch(newBranchName, true);
          }}
        >
          <input
            type="text"
            className="mono"
            placeholder="feat/new-branch"
            aria-label="New branch name"
            value={newBranchName}
            onChange={(e) => setNewBranchName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setNewBranchOpen(false);
                setNewBranchName('');
              }
            }}
            autoFocus
          />
          <button
            type="submit"
            className="btn-cta btn-xs"
            disabled={!newBranchName.trim() || busyPath === 'branch'}
          >
            Create
          </button>
          <button
            type="button"
            className="btn-ghost btn-xs"
            onClick={() => {
              setNewBranchOpen(false);
              setNewBranchName('');
            }}
          >
            Cancel
          </button>
        </form>
      ) : null}

      {props.worktrees.length > 0 ? (
        <div className="git-wt-strip" aria-label="Active git worktrees">
          {props.worktrees.map((wt) => (
            <span key={wt.path} className="git-wt-pill mono" title={wt.path}>
              <IconGitBranch size={11} />
              <span>{wt.branch ?? 'detached'}</span>
              <span className="muted">
                {wt.path.split(/[\\/]/).filter(Boolean).slice(-1)[0] ?? wt.path}
              </span>
            </span>
          ))}
        </div>
      ) : null}

      <div className="git-files-section">
        <div className="git-group-hdr">
          <span className="section-label">STAGED ({stagedFiles.length})</span>
          {stagedFiles.length > 0 ? (
            <button
              type="button"
              className="btn-link-quiet"
              onClick={() => void handleUnstage(stagedFiles.map((f) => f.path))}
            >
              Unstage all
            </button>
          ) : null}
        </div>
        {stagedFiles.map((f) => (
          <div
            key={`s:${f.path}`}
            className={`git-file-row ${selectedFile === f.path && viewStaged ? 'active' : ''}`}
          >
            <button
              type="button"
              className="git-file-select"
              onClick={() => {
                setViewStaged(true);
                setSelectedFile(selectedFile === f.path ? null : f.path);
              }}
            >
              <span className="git-status-badge ok mono">{f.indexStatus}</span>
              <span className="git-file-name mono">{f.path}</span>
            </button>
            <div className="git-row-btns">
              <button
                type="button"
                className="icon-btn"
                title="Open in Editor"
                aria-label={`Open ${f.path}`}
                onClick={() => props.onOpenFileInEditor(f.path)}
              >
                <IconFileCode size={12} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Unstage file"
                disabled={busyPath === f.path}
                onClick={() => void handleUnstage([f.path])}
              >
                −
              </button>
            </div>
          </div>
        ))}

        <div className="git-group-hdr" style={{ marginTop: '6px' }}>
          <span className="section-label">CHANGES ({unstagedFiles.length})</span>
          {unstagedFiles.length > 0 ? (
            <button
              type="button"
              className="btn-link-quiet"
              onClick={() => void handleStage(unstagedFiles.map((f) => f.path))}
            >
              Stage all
            </button>
          ) : null}
        </div>
        {unstagedFiles.length === 0 && stagedFiles.length === 0 ? (
          <div className="git-clean-banner">
            <IconCheck size={13} />
            <span>Working tree clean</span>
          </div>
        ) : null}
        {unstagedFiles.map((f) => (
          <div
            key={`u:${f.path}`}
            className={`git-file-row ${selectedFile === f.path && !viewStaged ? 'active' : ''}`}
          >
            <button
              type="button"
              className="git-file-select"
              onClick={() => {
                setViewStaged(false);
                setSelectedFile(selectedFile === f.path ? null : f.path);
              }}
            >
              <span className="git-status-badge warn mono">
                {f.worktreeStatus !== '.' ? f.worktreeStatus : f.indexStatus}
              </span>
              <span className="git-file-name mono">{f.path}</span>
            </button>
            <div className="git-row-btns">
              {discardConfirmPath === f.path ? (
                <>
                  <button
                    type="button"
                    className="btn-danger btn-xs"
                    onClick={() => void handleDiscard(f.path)}
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-xs"
                    onClick={() => setDiscardConfirmPath(null)}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Open in Editor"
                    aria-label={`Open ${f.path}`}
                    onClick={() => props.onOpenFileInEditor(f.path)}
                  >
                    <IconFileCode size={12} />
                  </button>
                  {f.indexStatus !== '?' ? (
                    <button
                      type="button"
                      className="icon-btn"
                      title="Discard worktree changes"
                      aria-label={`Discard ${f.path}`}
                      onClick={() => setDiscardConfirmPath(f.path)}
                    >
                      <IconRotateCcw size={11} />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="icon-btn"
                    title="Stage file"
                    aria-label={`Stage ${f.path}`}
                    disabled={busyPath === f.path}
                    onClick={() => void handleStage([f.path])}
                  >
                    <IconPlus size={12} />
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="git-diff-viewer">
        <div className="git-diff-hdr">
          <span className="mono">
            {selectedFile ?? (viewStaged ? 'All Staged Changes' : 'All Unstaged Changes')}
          </span>
          {selectedFile ? (
            <button
              type="button"
              className="btn-link-quiet"
              onClick={() => setSelectedFile(null)}
            >
              Show all
            </button>
          ) : null}
        </div>
        <div className="git-diff-scroll">
          {parsedLines.length === 0 ? (
            <div className="tree-empty">No diff lines in this view.</div>
          ) : diffLayout === 'split' ? (
            <div className="diff-split-grid">
              {splitRows.map((row, idx) =>
                row.type === 'banner' ? (
                  row.kind === 'hunk' ? (
                    <div key={idx} className="diff-split-banner diff-hunk diff-hunk-bar">
                      <span className="mono">{row.text}</span>
                      {row.hunkPatch ? (
                        <span className="diff-hunk-actions">
                          {viewStaged ? (
                            <button
                              type="button"
                              className="btn-secondary btn-xs"
                              disabled={busyPath === 'hunk'}
                              onClick={() => void handleHunkAction(row.hunkPatch!, 'unstage')}
                            >
                              Unstage Hunk
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="btn-secondary btn-xs"
                                disabled={busyPath === 'hunk'}
                                onClick={() => void handleHunkAction(row.hunkPatch!, 'stage')}
                              >
                                Stage Hunk
                              </button>
                              <button
                                type="button"
                                className="btn-danger-ghost btn-xs"
                                disabled={busyPath === 'hunk'}
                                onClick={() => void handleHunkAction(row.hunkPatch!, 'discard')}
                              >
                                Discard
                              </button>
                            </>
                          )}
                        </span>
                      ) : null}
                    </div>
                  ) : (
                    <div key={idx} className={`diff-split-banner diff-${row.kind}`}>
                      {row.text}
                    </div>
                  )
                ) : (
                  <div key={idx} className="diff-split-row">
                    <div className={`diff-split-cell diff-${row.leftKind}`}>
                      <span className="diff-ln">{row.leftNum}</span>
                      <span className="diff-code">{row.leftText}</span>
                    </div>
                    <div className={`diff-split-cell diff-${row.rightKind}`}>
                      <span className="diff-ln">{row.rightNum}</span>
                      <span className="diff-code">{row.rightText}</span>
                    </div>
                  </div>
                ),
              )}
            </div>
          ) : (
            parsedLines.map((ln, idx) =>
              ln.kind === 'hunk' ? (
                <div key={idx} className="diff-row diff-hunk diff-hunk-bar">
                  <span className="diff-ln" />
                  <span className="diff-ln" />
                  <span className="diff-code diff-hunk-inline">
                    <span>{ln.text}</span>
                    {ln.hunkPatch ? (
                      <span className="diff-hunk-actions">
                        {viewStaged ? (
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            disabled={busyPath === 'hunk'}
                            onClick={() => void handleHunkAction(ln.hunkPatch!, 'unstage')}
                          >
                            Unstage Hunk
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="btn-secondary btn-xs"
                              disabled={busyPath === 'hunk'}
                              onClick={() => void handleHunkAction(ln.hunkPatch!, 'stage')}
                            >
                              Stage Hunk
                            </button>
                            <button
                              type="button"
                              className="btn-danger-ghost btn-xs"
                              disabled={busyPath === 'hunk'}
                              onClick={() => void handleHunkAction(ln.hunkPatch!, 'discard')}
                            >
                              Discard
                            </button>
                          </>
                        )}
                      </span>
                    ) : null}
                  </span>
                </div>
              ) : (
                <div key={idx} className={`diff-row diff-${ln.kind}`}>
                  <span className="diff-ln">{ln.oldNum}</span>
                  <span className="diff-ln">{ln.newNum}</span>
                  <span className="diff-code">{ln.text}</span>
                </div>
              ),
            )
          )}
        </div>
      </div>

      <form className="git-commit-box" onSubmit={(e) => void handleCommit(e)}>
        <input
          aria-label="Commit message"
          placeholder={
            stagedFiles.length > 0
              ? `Commit ${stagedFiles.length} staged file(s)...`
              : 'Stage files above before committing...'
          }
          value={commitMsg}
          onChange={(e) => setCommitMsg(e.target.value)}
        />
        <button
          type="button"
          className="btn-secondary btn-xs"
          title="Generate commit message from diff"
          aria-label="Generate commit message"
          disabled={generatingMsg || !status || status.files.length === 0}
          onClick={() => void handleGenerateCommitMessage()}
        >
          <IconSparkles size={11} />
          <span>{generatingMsg ? '...' : 'Generate'}</span>
        </button>
        <button
          type="submit"
          className="btn-cta btn-xs"
          disabled={committing || stagedFiles.length === 0 || !commitMsg.trim()}
        >
          {committing ? 'Committing...' : `Commit (${stagedFiles.length})`}
        </button>
      </form>

      <details className="git-checkpoints">
        <summary>Hidden Checkpoints ({checkpoints.length})</summary>
        <form className="checkpoint-form" onSubmit={(e) => void handleCreateCheckpoint(e)}>
          <input
            aria-label="Checkpoint name"
            placeholder="checkpoint-id (optional)"
            value={checkpointInput}
            onChange={(e) => setCheckpointInput(e.target.value)}
          />
          <button type="submit" className="btn-secondary btn-xs">
            Snapshot
          </button>
        </form>
        <div className="checkpoint-list">
          {checkpoints.slice(0, 10).map((cp) => (
            <div key={cp.refName} className="checkpoint-row mono">
              <span>{cp.id}</span>
              <span className="header-actions" style={{ gap: '6px' }}>
                <span className="muted">{cp.commitSha.slice(0, 7)}</span>
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  disabled={busyPath === cp.id}
                  onClick={() => void handleRestoreCheckpoint(cp.id)}
                  title={`Restore ${cp.id} to working tree`}
                >
                  <IconRotateCcw size={11} />
                  <span>Restore</span>
                </button>
              </span>
            </div>
          ))}
        </div>
      </details>

      <details className="git-checkpoints">
        <summary>Commit History ({commitLog.length})</summary>
        <div className="checkpoint-list">
          {commitLog.map((entry) => (
            <div key={entry.sha} className="commit-log-row mono">
              <span className="commit-sha">{entry.shortSha}</span>
              <span className="commit-subject" title={entry.subject}>
                {entry.subject}
              </span>
              <span className="muted commit-author">{entry.author}</span>
            </div>
          ))}
        </div>
      </details>

      <details className="git-checkpoints">
        <summary>
          Pull Request {prStatus?.pr ? `(#${prStatus.pr.number} · ${prStatus.pr.state})` : ''}
        </summary>
        <div className="checkpoint-list">
          {!prStatus ? (
            <div className="item-sub">Checking GitHub CLI (gh) status…</div>
          ) : prStatus.pr ? (
            <div className="pr-card">
              <div className="item-row">
                <strong>
                  #{prStatus.pr.number} {prStatus.pr.title}
                </strong>
                <a
                  href={prStatus.pr.url}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-secondary btn-xs"
                  title="Open PR on GitHub"
                >
                  <IconExternalLink size={11} />
                  <span>Open</span>
                </a>
              </div>
              <div className="item-sub mono">
                {prStatus.pr.headRefName} → {prStatus.pr.baseRefName}
                {prStatus.pr.isDraft ? ' · DRAFT' : ''}
                {prStatus.pr.reviewDecision ? ` · review: ${prStatus.pr.reviewDecision}` : ''}
              </div>
              {prStatus.pr.checks.length > 0 ? (
                <div className="mcp-tool-chips" style={{ marginTop: '4px' }}>
                  {prStatus.pr.checks.slice(0, 8).map((c) => (
                    <span key={c.name} className="tool-chip mono">
                      {c.name}: {c.conclusion || c.status}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ) : prStatus.ghAvailable && prStatus.authenticated ? (
            <form className="stack-form" onSubmit={(e) => void handleCreatePr(e)}>
              <input
                aria-label="Pull Request title"
                placeholder="PR title..."
                value={prTitle}
                onChange={(e) => setPrTitle(e.target.value)}
              />
              <input
                aria-label="Pull Request description"
                placeholder="Summary / body (optional)..."
                value={prBody}
                onChange={(e) => setPrBody(e.target.value)}
              />
              <div className="item-row">
                <label className="header-actions item-sub" style={{ gap: '6px' }}>
                  <input
                    type="checkbox"
                    checked={prDraft}
                    onChange={(e) => setPrDraft(e.target.checked)}
                  />
                  <span>Draft PR</span>
                </label>
                <div className="header-actions">
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    disabled={generatingPr || creatingPr}
                    title="Auto-fill PR title and summary from commits and diff"
                    onClick={() => void handleAutoFillPr()}
                  >
                    <IconSparkles size={11} />
                    <span>{generatingPr ? 'Drafting…' : 'Auto-Fill'}</span>
                  </button>
                  <button
                    type="submit"
                    className="btn-cta btn-xs"
                    disabled={creatingPr || !prTitle.trim()}
                  >
                    {creatingPr ? 'Creating…' : 'Create PR'}
                  </button>
                </div>
              </div>
            </form>
          ) : (
            <div className="item-sub">
              {prStatus.diagnostic ?? 'GitHub PR status unavailable for this repository.'}
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
