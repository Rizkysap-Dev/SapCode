import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { CoreApiClient } from '../api.js';

interface TerminalPanelProps {
  readonly api: CoreApiClient | null;
  readonly ptyId: string | null;
  readonly projectId: string;
  readonly onPtyCreated: (ptyId: string) => void;
  readonly onPtyClosed: () => void;
  readonly embedded?: boolean;
  readonly theme?: 'dark' | 'light';
}

export function TerminalPanel(props: TerminalPanelProps): React.ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<string>('idle');

  useEffect(() => {
    const api = props.api;
    const ptyId = props.ptyId;
    const el = containerRef.current;
    if (!api || !ptyId || !el) return;

    let disposed = false;
    let ws: WebSocket | null = null;
    const term = new Terminal({
      convertEol: true,
      fontSize: 12,
      fontFamily: "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
      theme:
        props.theme === 'light'
          ? { background: '#f6f6f3', foreground: '#141416', cursor: '#455ce9' }
          : { background: '#0d0d0f', foreground: '#b4b4bc', cursor: '#4f67ff' },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);
    fitAddon.fit();

    const dataDisposable = term.onData((data) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const resizeObserver = new ResizeObserver(() => {
      if (disposed) return;
      fitAddon.fit();
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    });
    resizeObserver.observe(el);

    async function attach(): Promise<void> {
      if (!api || !ptyId) return;
      setStatus('rehydrating...');
      // Cold-parking rehydrate: pull bounded snapshot from Rust PTY ring buffer
      const snap = await api.getPtySnapshot(ptyId);
      if (disposed) return;
      if (snap.data) {
        term.write(snap.data);
      }
      const ticket = await api.issueWsTicket();
      if (disposed) return;

      ws = new WebSocket(`${api.wsBaseUrl}/v1/pty/${encodeURIComponent(ptyId)}/ws?ticket=${ticket.ticket}`);
      ws.onopen = () => {
        if (!disposed) {
          setStatus('connected');
          ws?.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      };
      ws.onmessage = (ev) => {
        if (disposed) return;
        try {
          const msg = JSON.parse(String(ev.data)) as { type?: unknown; data?: unknown };
          if (msg.type === 'data' && typeof msg.data === 'string') {
            term.write(msg.data);
          } else if (msg.type === 'exit') {
            setStatus('exited');
          }
        } catch {
          // Ignore malformed WS message
        }
      };
      ws.onclose = () => {
        if (!disposed) setStatus('disconnected');
      };
    }

    void attach().catch((err: unknown) => {
      if (!disposed) {
        setStatus(err instanceof Error ? err.message : String(err));
      }
    });

    return () => {
      // Cold-parking unmount: disposes xterm/DOM while leaving Rust PTY alive in Core
      disposed = true;
      resizeObserver.disconnect();
      dataDisposable.dispose();
      ws?.close();
      term.dispose();
    };
  }, [props.api, props.ptyId, props.theme]);

  return (
    <div className={`terminal-panel ${props.embedded ? 'embedded' : ''}`}>
      {!props.embedded ? (
        <div className="terminal-toolbar">
          <span className="item-sub">
            PTY: {props.ptyId ?? 'none'} ({status})
          </span>
          <div className="header-actions">
            <button
              type="button"
              className="btn-secondary btn-xs"
              disabled={!props.api}
              onClick={() => {
                if (!props.api) return;
                void props.api
                  .spawnPty({
                    ...(props.projectId ? { projectId: props.projectId } : {}),
                    cols: 90,
                    rows: 24,
                  })
                  .then((pty) => props.onPtyCreated(pty.ptyId));
              }}
            >
              New Shell
            </button>
            {props.ptyId && props.api ? (
              <button
                type="button"
                className="btn-danger btn-xs"
                onClick={() => {
                  if (!props.api || !props.ptyId) return;
                  void props.api.killPty(props.ptyId).then(() => props.onPtyClosed());
                }}
              >
                Kill Shell
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      <div ref={containerRef} className="xterm-host" />
    </div>
  );
}
