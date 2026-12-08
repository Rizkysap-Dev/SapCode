import React, { useMemo, useState } from 'react';
import type { AgentDescriptor, EventEnvelopeV1, Session } from '@sapcode/contracts';

interface ChatPanelProps {
  readonly session: Session | null;
  readonly events: readonly EventEnvelopeV1[];
  readonly agents: readonly AgentDescriptor[];
  readonly onSendTurn: (prompt: string) => Promise<void>;
  readonly onRespondApproval: (approvalId: string, actionDigest: string, decision: 'allow' | 'deny') => Promise<void>;
  readonly onCancelSession: () => Promise<void>;
  readonly onRecoverSession: () => Promise<void>;
  readonly onHandoffSession: (targetRuntimeId: string) => Promise<void>;
}

interface PendingApprovalView {
  readonly approvalId: string;
  readonly actionDigest: string;
  readonly target?: string;
}

export function ChatPanel(props: ChatPanelProps): React.ReactElement {
  const [prompt, setPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [handoffRuntime, setHandoffRuntime] = useState('claude');

  const effectiveHandoffTarget =
    props.agents.some((a) => a.runtimeId === handoffRuntime)
      ? handoffRuntime
      : (props.agents[0]?.runtimeId ?? handoffRuntime);

  const pendingApprovals = useMemo<PendingApprovalView[]>(() => {
    const resolvedIds = new Set<string>();
    for (const ev of props.events) {
      if (ev.type === 'approval.resolved' && typeof ev.payload.approvalId === 'string') {
        resolvedIds.add(ev.payload.approvalId);
      }
    }
    const pending: PendingApprovalView[] = [];
    for (const ev of props.events) {
      if (ev.type === 'approval.requested') {
        const approvalId = typeof ev.payload.approvalId === 'string' ? ev.payload.approvalId : '';
        const actionDigest = typeof ev.payload.actionDigest === 'string' ? ev.payload.actionDigest : '';
        const target = typeof ev.payload.target === 'string' ? ev.payload.target : undefined;
        if (approvalId && actionDigest && !resolvedIds.has(approvalId)) {
          pending.push({
            approvalId,
            actionDigest,
            ...(target !== undefined ? { target } : {}),
          });
        }
      }
    }
    return pending;
  }, [props.events]);

  const isRunning =
    props.session?.status === 'running' || props.session?.status === 'awaiting_approval';

  async function handleSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed || !props.session || sending) return;
    setSending(true);
    try {
      await props.onSendTurn(trimmed);
      setPrompt('');
    } finally {
      setSending(false);
    }
  }

  return (
    <main className="panel chat-panel" aria-label="Agent session chat">
      <div className="panel-header">
        <div>
          <h2 className="panel-title">
            {props.session ? props.session.title : 'Select or create a session'}
          </h2>
          {props.session ? (
            <div className="item-sub">
              Runtime: {props.session.runtimeId} · Policy: {props.session.policyProfile} ·{' '}
              {props.session.isolationTier}
            </div>
          ) : null}
        </div>
        <div className="header-actions">
          {props.session ? (
            <span className={`status-pill status-${props.session.status}`}>
              {props.session.status}
            </span>
          ) : null}
          {props.session ? (
            <>
              <select
                aria-label="Handoff target agent"
                value={effectiveHandoffTarget}
                onChange={(e) => setHandoffRuntime(e.target.value)}
              >
                {props.agents.length === 0 ? (
                  <option value="claude">claude</option>
                ) : (
                  props.agents.map((a) => (
                    <option key={a.runtimeId} value={a.runtimeId}>
                      {a.runtimeId}
                    </option>
                  ))
                )}
              </select>
              <button
                type="button"
                className="btn-secondary btn-xs"
                onClick={() => void props.onHandoffSession(effectiveHandoffTarget)}
              >
                Handoff
              </button>
            </>
          ) : null}
          {isRunning ? (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => void props.onCancelSession()}
            >
              Cancel Turn
            </button>
          ) : null}
        </div>
      </div>

      <div className="event-stream">
        {props.events.length === 0 ? (
          <div className="empty-state">
            {props.session
              ? 'No events yet. Send a prompt below to start a turn.'
              : 'Pick a project and session on the left to begin.'}
          </div>
        ) : null}

        {props.events.map((ev) => {
          const isUserMsg = ev.type === 'message.completed' && ev.payload.role === 'user';
          const text =
            typeof ev.payload.text === 'string'
              ? ev.payload.text
              : typeof ev.payload.delta === 'string'
                ? ev.payload.delta
                : JSON.stringify(ev.payload);

          return (
            <div key={ev.eventId} className={`event-card event-${ev.type.replace('.', '-')} ${isUserMsg ? 'event-user' : ''}`}>
              <div className="event-meta">
                <span>{isUserMsg ? 'you' : ev.type}</span>
                <span>#{ev.seq}</span>
              </div>
              <div className="event-body">{text}</div>
            </div>
          );
        })}

        {props.session?.status === 'interrupted_unknown' ? (
          <div className="approval-card" role="alert">
            <div className="approval-title">Session Interrupted by Daemon Restart</div>
            <div className="item-sub">
              This session was active when the Core daemon stopped unexpectedly. Review recent events, mark it paused, or send a new prompt to continue.
            </div>
            <div className="approval-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void props.onRecoverSession()}
              >
                Mark Paused
              </button>
            </div>
          </div>
        ) : null}

        {pendingApprovals.map((apr) => (
          <div key={apr.approvalId} className="approval-card" role="alert">
            <div className="approval-title">Action Approval Required</div>
            <div className="item-sub">
              {apr.target ? `Target: ${apr.target} · ` : ''}ID: {apr.approvalId}
            </div>
            <code className="digest-box" title={apr.actionDigest}>
              Digest: {apr.actionDigest}
            </code>
            <div className="approval-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={() => void props.onRespondApproval(apr.approvalId, apr.actionDigest, 'allow')}
              >
                Allow
              </button>
              <button
                type="button"
                className="btn-danger"
                onClick={() => void props.onRespondApproval(apr.approvalId, apr.actionDigest, 'deny')}
              >
                Deny
              </button>
            </div>
          </div>
        ))}
      </div>

      <form className="composer" onSubmit={(e) => void handleSubmit(e)}>
        <textarea
          aria-label="Agent prompt"
          rows={3}
          placeholder={
            props.session
              ? 'Ask the agent to inspect, edit, or run commands... (Ctrl/Cmd+Enter to send)'
              : 'Select a session first'
          }
          disabled={!props.session || sending}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleSubmit(e);
            }
          }}
        />
        <button type="submit" className="btn-primary" disabled={!props.session || sending || !prompt.trim()}>
          {sending ? 'Sending...' : 'Send'}
        </button>
      </form>
    </main>
  );
}
