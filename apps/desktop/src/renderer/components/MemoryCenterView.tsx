import React, { useEffect, useMemo, useState } from 'react';
import type {
  ContextEntry,
  ContextEntryKind,
  GitHubIssuesListResponse,
  HandoffBundle,
  MemoryEntryView,
  MemoryScope,
  Project,
} from '@sapcode/contracts';
import type { CoreApiClient } from '../api.js';
import {
  IconCopy,
  IconDatabase,
  IconDownload,
  IconFileCode,
  IconLock,
  IconPin,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconTrash,
  IconUnlock,
} from './Icons.js';

interface MemoryCenterViewProps {
  readonly api: CoreApiClient | null;
  readonly project: Project | null;
  readonly onOpenFileInEditor?: (relativePath: string) => void;
  readonly onError: (msg: string) => void;
}

const SCOPE_FILTERS: ReadonlyArray<'all' | MemoryScope> = [
  'all',
  'project',
  'workspace',
  'user',
  'agent',
  'session',
  'task',
];

export function MemoryCenterView(props: MemoryCenterViewProps): React.ReactElement {
  const [tab, setTab] = useState<'memory' | 'rules' | 'handoffs'>('memory');
  const [memories, setMemories] = useState<MemoryEntryView[]>([]);
  const [contextEntries, setContextEntries] = useState<ContextEntry[]>([]);
  const [handoffs, setHandoffs] = useState<HandoffBundle[]>([]);

  const [memQuery, setMemQuery] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'all' | MemoryScope>('all');
  const [includeStale, setIncludeStale] = useState(true);
  const [showCreateMem, setShowCreateMem] = useState(false);

  const [memScope, setMemScope] = useState<MemoryScope>('project');
  const [memKind, setMemKind] = useState<ContextEntryKind>('fact');
  const [memTitle, setMemTitle] = useState('');
  const [memSourcePath, setMemSourcePath] = useState('');
  const [memContent, setMemContent] = useState('');
  const [memPinned, setMemPinned] = useState(false);
  const [memLocked, setMemLocked] = useState(false);
  const [selectedMemoryId, setSelectedMemoryId] = useState<string | null>(null);

  const [ctxKind, setCtxKind] = useState<ContextEntryKind>('fact');
  const [ctxTitle, setCtxTitle] = useState('');
  const [ctxContent, setCtxContent] = useState('');
  const [ctxPinned, setCtxPinned] = useState(true);

  const [exportedJson, setExportedJson] = useState<string | null>(null);
  const [ghItemsResp, setGhItemsResp] = useState<GitHubIssuesListResponse | null>(null);
  const [ghLoading, setGhLoading] = useState(false);
  const [importingGhNumber, setImportingGhNumber] = useState<number | null>(null);

  async function refreshAll(): Promise<void> {
    if (!props.api || !props.project) return;
    try {
      const [memList, ctxList, handoffList] = await Promise.all([
        props.api.listMemory(props.project.id),
        props.api.listContextEntries(props.project.id),
        props.api.listHandoffs(props.project.id).catch(() => []),
      ]);
      setMemories(memList);
      setContextEntries(ctxList);
      setHandoffs(handoffList);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    setMemories([]);
    setContextEntries([]);
    setHandoffs([]);
    setExportedJson(null);
    setGhItemsResp(null);
    if (props.api && props.project) {
      void refreshAll();
    }
  }, [props.api, props.project?.id]);

  async function handleSearchMemory(e?: React.FormEvent): Promise<void> {
    e?.preventDefault();
    if (!props.api || !props.project) return;
    const q = memQuery.trim();
    try {
      if (!q) {
        const all = await props.api.listMemory(props.project.id);
        setMemories(all);
        return;
      }
      const hits = await props.api.searchMemory(props.project.id, q, includeStale);
      setMemories(hits.map((h) => h.entry));
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  const visibleMemories = useMemo(
    () =>
      memories.filter((m) => {
        if (!includeStale && m.stale) return false;
        if (scopeFilter !== 'all' && m.scope !== scopeFilter) return false;
        return true;
      }),
    [memories, scopeFilter, includeStale],
  );

  const approxTokens = useMemo(
    () =>
      visibleMemories.reduce(
        (acc, m) => acc + Math.max(1, Math.ceil((m.title.length + m.content.length) / 4)),
        0,
      ),
    [visibleMemories],
  );
  const budgetLimit = 4000;
  const budgetPct = Math.min(100, Math.round((approxTokens / budgetLimit) * 100));
  const activeMemory =
    visibleMemories.find((m) => m.id === selectedMemoryId) ?? visibleMemories[0] ?? null;

  if (!props.project) {
    return (
      <div className="empty-center">
        <IconDatabase size={22} />
        <span>Select a workspace repository to inspect Scoped Memory, Project Rules &amp; Handoffs.</span>
      </div>
    );
  }

  return (
    <div className="studio-view">
      <div className="studio-view-hdr">
        <div className="segmented-tabs" role="tablist" aria-label="Memory center tabs">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'memory'}
            className={`seg-btn ${tab === 'memory' ? 'active' : ''}`}
            onClick={() => setTab('memory')}
          >
            Scoped Memory ({memories.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'rules'}
            className={`seg-btn ${tab === 'rules' ? 'active' : ''}`}
            onClick={() => setTab('rules')}
          >
            Project Rules ({contextEntries.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'handoffs'}
            className={`seg-btn ${tab === 'handoffs' ? 'active' : ''}`}
            onClick={() => setTab('handoffs')}
          >
            Handoffs ({handoffs.length})
          </button>
        </div>

        <div className="header-actions">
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
          <button
            type="button"
            className="icon-btn"
            title="Refresh memory center"
            aria-label="Refresh memory center"
            onClick={() => void refreshAll()}
          >
            <IconRefresh size={12} />
          </button>
        </div>
      </div>

      <div className="studio-view-body">
        {exportedJson ? (
          <div className="studio-card">
            <div className="item-row">
              <span className="section-label">EXPORTED MEMORY JSON BUNDLE</span>
              <div className="header-actions">
                <button
                  type="button"
                  className="btn-ghost btn-xs"
                  onClick={() => void navigator.clipboard?.writeText(exportedJson)}
                >
                  <IconCopy size={11} />
                  Copy
                </button>
                <button
                  type="button"
                  className="btn-ghost btn-xs"
                  onClick={() => setExportedJson(null)}
                >
                  Close
                </button>
              </div>
            </div>
            <textarea className="mono" rows={5} readOnly value={exportedJson} />
          </div>
        ) : null}

        {tab === 'memory' ? (
          <>
            <div className="mem-toolbar">
              <form className="mem-search-row" onSubmit={(e) => void handleSearchMemory(e)}>
                <div className="mem-search-box">
                  <IconSearch size={13} className="muted" />
                  <input
                    aria-label="Search memory FTS5"
                    placeholder="FTS5 search indexed memory..."
                    value={memQuery}
                    onChange={(e) => setMemQuery(e.target.value)}
                  />
                </div>
                <button type="submit" className="btn-secondary btn-xs">
                  Search
                </button>
                <button
                  type="button"
                  className="btn-cta btn-xs"
                  onClick={() => setShowCreateMem((prev) => !prev)}
                >
                  <IconPlus size={11} />
                  New Memory
                </button>
              </form>

              <div className="item-row">
                <div className="scope-pills" role="group" aria-label="Filter by scope">
                  {SCOPE_FILTERS.map((sc) => (
                    <button
                      key={sc}
                      type="button"
                      className={`scope-pill ${scopeFilter === sc ? 'active' : ''}`}
                      onClick={() => setScopeFilter(sc)}
                    >
                      {sc}
                    </button>
                  ))}
                </div>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={includeStale}
                    onChange={(e) => setIncludeStale(e.target.checked)}
                  />
                  Include stale
                </label>
                <div className="mem-budget-v4" aria-label="Context token budget">
                  <span className="mono muted" style={{ fontSize: '10.5px', whiteSpace: 'nowrap' }}>
                    Context {approxTokens.toLocaleString()} / {budgetLimit.toLocaleString()} tok
                  </span>
                  <div className="usage-bar-track" style={{ width: '96px', marginTop: 0 }}>
                    <div
                      className={`usage-bar-fill ${budgetPct >= 80 ? 'warn' : 'brand'}`}
                      style={{ width: `${Math.max(budgetPct > 0 ? 4 : 0, budgetPct)}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {showCreateMem ? (
              <form
                className="studio-card"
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
                      setShowCreateMem(false);
                    })
                    .catch((err: unknown) =>
                      props.onError(err instanceof Error ? err.message : String(err)),
                    );
                }}
              >
                <div className="swarm-config-row">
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
                    placeholder="Memory title"
                    value={memTitle}
                    onChange={(e) => setMemTitle(e.target.value)}
                    style={{ flex: 2 }}
                  />
                </div>
                <div className="swarm-config-row">
                  <input
                    aria-label="Memory source path"
                    className="mono"
                    placeholder="Optional linked file (e.g. packages/core/src/server.ts)"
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
                </div>
                <textarea
                  aria-label="Memory content"
                  rows={3}
                  placeholder="Indexed architectural fact, convention, or summary..."
                  value={memContent}
                  onChange={(e) => setMemContent(e.target.value)}
                />
                <div className="item-row">
                  <span className="item-sub">Entries with sourcePath detect file drift as stale.</span>
                  <button
                    type="submit"
                    className="btn-cta btn-xs"
                    disabled={!memTitle.trim() || !memContent.trim()}
                  >
                    Store Memory
                  </button>
                </div>
              </form>
            ) : null}

            <div className="mem-split-v4">
              <div className="mem-feed-v4">
                {visibleMemories.length === 0 ? (
                  <div className="empty-state" style={{ padding: '24px' }}>
                    No scoped memory entries match your current filter.
                  </div>
                ) : (
                  visibleMemories.map((mem) => {
                    const isSelected = activeMemory?.id === mem.id;
                    const estTok = Math.max(1, Math.ceil((mem.title.length + mem.content.length) / 4));
                    return (
                      <div
                        key={mem.id}
                        role="button"
                        tabIndex={0}
                        className={`mem-row-v4 ${isSelected ? 'selected' : ''}`}
                        onClick={() => setSelectedMemoryId(mem.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedMemoryId(mem.id);
                          }
                        }}
                      >
                        <div className="item-row">
                          <div className="header-actions" style={{ gap: '6px', minWidth: 0 }}>
                            <strong style={{ fontSize: '12.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {mem.title}
                            </strong>
                          </div>
                          <div className="mono muted" style={{ fontSize: '10.5px', whiteSpace: 'nowrap', flexShrink: 0 }}>
                            {mem.scope} · {estTok} tok
                            {mem.pinned ? <span style={{ color: 'var(--ok)', marginLeft: '6px' }}>pinned</span> : null}
                            {mem.stale ? <span style={{ color: 'var(--danger)', marginLeft: '6px' }}>stale</span> : null}
                          </div>
                        </div>
                        <div className="mem-row-preview">{mem.content}</div>
                      </div>
                    );
                  })
                )}
              </div>

              <aside className="mem-detail-v4" aria-label="Selected memory inspector">
                {activeMemory ? (
                  <>
                    <div className="item-row">
                      <div className="header-actions" style={{ gap: '6px', flexWrap: 'wrap' }}>
                        <span className="status-pill">{activeMemory.scope}</span>
                        <span className="status-pill">{activeMemory.kind}</span>
                        {activeMemory.pinned ? <span className="status-pill status-ok">pinned</span> : null}
                        {activeMemory.locked ? (
                          <span className="status-pill status-awaiting_approval">locked</span>
                        ) : null}
                        {activeMemory.stale ? <span className="status-pill status-failed">stale</span> : null}
                      </div>
                      <div className="header-actions">
                        <button
                          type="button"
                          className={`icon-btn ${activeMemory.pinned ? 'active' : ''}`}
                          title={activeMemory.pinned ? 'Unpin memory' : 'Pin memory'}
                          aria-label={activeMemory.pinned ? 'Unpin memory' : 'Pin memory'}
                          onClick={() => {
                            if (!props.api) return;
                            void props.api
                              .updateMemory(activeMemory.id, { pinned: !activeMemory.pinned })
                              .then((updated) =>
                                setMemories((prev) =>
                                  prev.map((item) => (item.id === updated.id ? updated : item)),
                                ),
                              )
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              );
                          }}
                        >
                          <IconPin size={12} />
                        </button>
                        <button
                          type="button"
                          className={`icon-btn ${activeMemory.locked ? 'active' : ''}`}
                          title={activeMemory.locked ? 'Unlock memory' : 'Lock memory'}
                          aria-label={activeMemory.locked ? 'Unlock memory' : 'Lock memory'}
                          onClick={() => {
                            if (!props.api) return;
                            void props.api
                              .updateMemory(activeMemory.id, { locked: !activeMemory.locked })
                              .then((updated) =>
                                setMemories((prev) =>
                                  prev.map((item) => (item.id === updated.id ? updated : item)),
                                ),
                              )
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              );
                          }}
                        >
                          {activeMemory.locked ? <IconLock size={12} /> : <IconUnlock size={12} />}
                        </button>
                        <button
                          type="button"
                          className="icon-btn danger"
                          title="Delete memory"
                          aria-label={`Delete ${activeMemory.title}`}
                          disabled={activeMemory.locked}
                          onClick={() => {
                            if (!props.api) return;
                            void props.api
                              .deleteMemory(activeMemory.id)
                              .then(() => {
                                setMemories((prev) => prev.filter((item) => item.id !== activeMemory.id));
                                setSelectedMemoryId(null);
                              })
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              );
                          }}
                        >
                          <IconTrash size={12} />
                        </button>
                      </div>
                    </div>

                    <strong style={{ fontSize: '14px', letterSpacing: '-0.015em' }}>
                      {activeMemory.title}
                    </strong>

                    {activeMemory.sourcePath ? (
                      <div>
                        <button
                          type="button"
                          className="btn-link-quiet mono"
                          disabled={!props.onOpenFileInEditor}
                          onClick={() => {
                            if (activeMemory.sourcePath && props.onOpenFileInEditor) {
                              props.onOpenFileInEditor(activeMemory.sourcePath);
                            }
                          }}
                        >
                          <IconFileCode size={11} />
                          <span>{activeMemory.sourcePath}</span>
                        </button>
                      </div>
                    ) : null}

                    <div className="event-body" style={{ fontSize: '12.5px', lineHeight: 1.6 }}>
                      {activeMemory.content}
                    </div>
                  </>
                ) : (
                  <div className="item-sub">Select a memory entry to inspect details.</div>
                )}
              </aside>
            </div>
          </>
        ) : tab === 'rules' ? (
          <>
            <form
              className="studio-card"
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
              <div className="swarm-config-row">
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
                  placeholder="Rule / decision title"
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
                  Pin to sessions
                </label>
                <button
                  type="submit"
                  className="btn-cta btn-xs"
                  disabled={!ctxTitle.trim() || !ctxContent.trim()}
                >
                  Save Rule
                </button>
              </div>
              <textarea
                aria-label="Context content"
                rows={2}
                placeholder="Durable architectural rule or project convention..."
                value={ctxContent}
                onChange={(e) => setCtxContent(e.target.value)}
              />
            </form>

            <div className="studio-card stack-form">
              <div className="item-row">
                <div>
                  <strong>GitHub Issues &amp; PRs (gh)</strong>
                  <div className="item-sub">
                    Import issue descriptions and discussion directly as pinned project context.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  disabled={!props.api || !props.project || ghLoading}
                  onClick={() => {
                    if (!props.api || !props.project) return;
                    setGhLoading(true);
                    void props.api
                      .listGitHubItems(props.project.id, 12)
                      .then(setGhItemsResp)
                      .catch((err: unknown) =>
                        props.onError(err instanceof Error ? err.message : String(err)),
                      )
                      .finally(() => setGhLoading(false));
                  }}
                >
                  <IconRefresh size={11} />
                  <span>{ghLoading ? 'Loading…' : 'Load from GitHub'}</span>
                </button>
              </div>
              {ghItemsResp ? (
                ghItemsResp.items.length === 0 ? (
                  <div className="item-sub">
                    {ghItemsResp.diagnostic ?? 'No open GitHub issues or PRs found for this repository.'}
                  </div>
                ) : (
                  <div className="studio-stack-list">
                    {ghItemsResp.items.map((item) => (
                      <div key={`${item.kind}:${item.number}`} className="item-row">
                        <div className="header-actions" style={{ minWidth: 0, flex: 1 }}>
                          <span className="tool-chip mono">
                            {item.kind === 'pr' ? `PR #${item.number}` : `#${item.number}`}
                          </span>
                          <span className="sb-thread-title" title={item.title}>
                            {item.title}
                          </span>
                          <span className="item-sub mono">@{item.author}</span>
                        </div>
                        <button
                          type="button"
                          className="btn-secondary btn-xs"
                          disabled={importingGhNumber === item.number}
                          onClick={() => {
                            if (!props.api || !props.project) return;
                            setImportingGhNumber(item.number);
                            void props.api
                              .importGitHubContext(props.project.id, {
                                number: item.number,
                                kind: item.kind,
                                pinned: true,
                              })
                              .then((res) => {
                                setContextEntries((prev) => [res.entry, ...prev]);
                              })
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              )
                              .finally(() => setImportingGhNumber(null));
                          }}
                        >
                          <IconDownload size={11} />
                          <span>
                            {importingGhNumber === item.number ? 'Importing…' : 'Import as Context'}
                          </span>
                        </button>
                      </div>
                    ))}
                  </div>
                )
              ) : null}
            </div>

            <div className="studio-stack-list">
              {contextEntries.length === 0 ? (
                <div className="empty-state">No project rules saved yet.</div>
              ) : (
                contextEntries.map((entry) => (
                  <div key={entry.id} className="studio-card">
                    <div className="item-row">
                      <div className="header-actions">
                        <span className="status-pill">{entry.kind}</span>
                        {entry.pinned ? <span className="status-pill status-ok">pinned</span> : null}
                        <strong>{entry.title}</strong>
                      </div>
                      <div className="header-actions">
                        <button
                          type="button"
                          className={`icon-btn ${entry.pinned ? 'active' : ''}`}
                          title={entry.pinned ? 'Unpin rule' : 'Pin rule'}
                          onClick={() => {
                            if (!props.api) return;
                            void props.api
                              .updateContextEntry(entry.id, { pinned: !entry.pinned })
                              .then((updated) =>
                                setContextEntries((prev) =>
                                  prev.map((item) => (item.id === updated.id ? updated : item)),
                                ),
                              )
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              );
                          }}
                        >
                          <IconPin size={12} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn danger"
                          title="Delete rule"
                          onClick={() => {
                            if (!props.api) return;
                            void props.api
                              .deleteContextEntry(entry.id)
                              .then(() =>
                                setContextEntries((prev) =>
                                  prev.filter((item) => item.id !== entry.id),
                                ),
                              )
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              );
                          }}
                        >
                          <IconTrash size={12} />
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
          <div className="studio-stack-list">
            {handoffs.length === 0 ? (
              <div className="empty-state">
                No session handoffs recorded yet. Use the &ldquo;Handoff -&gt;&rdquo; selector in a thread header to transfer context across agent runtimes.
              </div>
            ) : (
              handoffs.map((h) => (
                <div key={h.handoffId} className="studio-card handoff-card">
                  <div className="item-row">
                    <div className="header-actions">
                      <span className="status-pill">{h.fromRuntimeId}</span>
                      <span className="muted">-&gt;</span>
                      <span className="status-pill status-ok">{h.toRuntimeId}</span>
                      <span className="mono muted">{h.handoffId}</span>
                    </div>
                    <span className="mono muted">{h.createdAt}</span>
                  </div>
                  <div className="event-body">{h.summary}</div>
                  {h.referencedFiles.length > 0 ? (
                    <div className="mcp-tool-chips">
                      {h.referencedFiles.map((fp) => (
                        <button
                          key={fp}
                          type="button"
                          className="tool-chip mono"
                          onClick={() => props.onOpenFileInEditor?.(fp)}
                        >
                          {fp}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <div className="item-sub">{h.provenanceNote}</div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
