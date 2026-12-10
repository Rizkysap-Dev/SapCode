import React, { useEffect, useMemo, useState } from 'react';
import type { ExternalSessionSource, ExternalSessionSummary } from '@sapcode/contracts';
import type { CoreApiClient } from '../api.js';
import { AgentMarkBadge, IconDownload, IconX } from './Icons.js';

interface ExternalImportModalProps {
  readonly open: boolean;
  readonly api: CoreApiClient | null;
  readonly projectId: string;
  readonly onImported: (sessionId: string) => Promise<void>;
  readonly onClose: () => void;
  readonly onError: (msg: string) => void;
}

export function ExternalImportModal(props: ExternalImportModalProps): React.ReactElement | null {
  const [sourceFilter, setSourceFilter] = useState<'all' | ExternalSessionSource>('all');
  const [items, setItems] = useState<ExternalSessionSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open || !props.api) return;
    setLoading(true);
    void props.api
      .listExternalSessions()
      .then(setItems)
      .catch((err: unknown) => props.onError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [props.open, props.api]);

  const filtered = useMemo(
    () =>
      sourceFilter === 'all' ? items : items.filter((item) => item.source === sourceFilter),
    [items, sourceFilter],
  );

  if (!props.open) return null;

  return (
    <div
      className="palette-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Import external CLI session"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div className="palette-box" style={{ maxWidth: '640px' }}>
        <div className="palette-head">
          <div className="header-actions" style={{ gap: '8px' }}>
            <IconDownload size={14} />
            <strong>Import CLI Transcript (Codex / Claude Code)</strong>
          </div>
          <div className="header-actions" style={{ gap: '6px' }}>
            <div className="segmented-mini" role="tablist">
              {(['all', 'codex', 'claude'] as const).map((tabKey) => (
                <button
                  key={tabKey}
                  type="button"
                  role="tab"
                  aria-selected={sourceFilter === tabKey}
                  className={sourceFilter === tabKey ? 'active' : ''}
                  onClick={() => setSourceFilter(tabKey)}
                >
                  {tabKey === 'all' ? 'All' : tabKey === 'codex' ? 'Codex' : 'Claude'}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="icon-btn"
              aria-label="Close import modal"
              onClick={props.onClose}
            >
              <IconX size={13} />
            </button>
          </div>
        </div>

        <div className="palette-results" style={{ maxHeight: '380px' }}>
          {loading ? (
            <div className="empty-center">Scanning ~/.codex &amp; ~/.claude transcripts…</div>
          ) : filtered.length === 0 ? (
            <div className="empty-center">
              No local Codex or Claude Code JSONL sessions found.
            </div>
          ) : (
            filtered.map((item) => (
              <div key={`${item.source}:${item.externalId}`} className="import-row">
                <div className="header-actions" style={{ gap: '10px', minWidth: 0, flex: 1 }}>
                  <AgentMarkBadge runtimeId={item.source} size={22} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="import-title" title={item.title}>
                      {item.title}
                    </div>
                    <div className="item-sub mono">
                      {item.source} · {item.messageCount} msgs
                      {item.cwd ? ` · ${item.cwd.split('/').pop() ?? item.cwd}` : ''} ·{' '}
                      {new Date(item.updatedAt).toLocaleDateString()}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-cta btn-xs"
                  disabled={!props.api || !props.projectId || importingId === item.externalId}
                  onClick={() => {
                    if (!props.api || !props.projectId) return;
                    setImportingId(item.externalId);
                    void props.api
                      .importExternalSession(props.projectId, {
                        source: item.source,
                        externalId: item.externalId,
                      })
                      .then((res) => props.onImported(res.session.id))
                      .then(() => props.onClose())
                      .catch((err: unknown) =>
                        props.onError(err instanceof Error ? err.message : String(err)),
                      )
                      .finally(() => setImportingId(null));
                  }}
                >
                  {importingId === item.externalId ? 'Importing…' : 'Import'}
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
