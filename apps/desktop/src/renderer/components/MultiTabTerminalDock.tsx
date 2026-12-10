import React, { useEffect, useState } from 'react';
import type { CoreApiClient } from '../api.js';
import { IconPlus, IconTerminal, IconX } from './Icons.js';
import { TerminalPanel } from './TerminalPanel.js';

export interface PtyTabEntry {
  readonly id: string;
  readonly title: string;
}

interface MultiTabTerminalDockProps {
  readonly api: CoreApiClient | null;
  readonly projectId: string;
  readonly tabs: readonly PtyTabEntry[];
  readonly activeTabId: string | null;
  readonly height: number;
  readonly onHeightChange: (nextHeight: number) => void;
  readonly onSelectTab: (ptyId: string) => void;
  readonly onTabCreated: (ptyId: string) => void;
  readonly onTabClosed: (ptyId: string) => void;
  readonly onHideDock: () => void;
  readonly theme?: 'dark' | 'light';
}

export function MultiTabTerminalDock(props: MultiTabTerminalDockProps): React.ReactElement {
  const [spawning, setSpawning] = useState(false);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!dragging) return;
    function onMove(e: MouseEvent): void {
      const next = Math.min(460, Math.max(140, window.innerHeight - e.clientY - 22));
      props.onHeightChange(next);
    }
    function onUp(): void {
      setDragging(false);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [dragging, props.onHeightChange]);

  async function spawnNewShell(): Promise<void> {
    if (!props.api || spawning) return;
    setSpawning(true);
    try {
      const pty = await props.api.spawnPty({
        ...(props.projectId ? { projectId: props.projectId } : {}),
        cols: 96,
        rows: 22,
      });
      props.onTabCreated(pty.ptyId);
    } finally {
      setSpawning(false);
    }
  }

  async function closeTab(ptyId: string): Promise<void> {
    if (props.api) {
      await props.api.killPty(ptyId).catch(() => undefined);
    }
    props.onTabClosed(ptyId);
  }

  return (
    <section
      className="pty-dock"
      style={{ height: `${props.height}px` }}
      aria-label="Rust PTY terminal dock"
    >
      <div
        className={`pty-resize-handle ${dragging ? 'dragging' : ''}`}
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize terminal dock"
        onMouseDown={() => setDragging(true)}
      />

      <div className="pty-dock-hdr">
        <div className="pty-tabs-row" role="tablist">
          {props.tabs.map((tab) => {
            const act = tab.id === props.activeTabId;
            return (
              <div key={tab.id} className={`pty-tab ${act ? 'active' : ''}`}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={act}
                  className="pty-tab-btn"
                  onClick={() => props.onSelectTab(tab.id)}
                >
                  <IconTerminal size={11} />
                  <span>{tab.title}</span>
                </button>
                <button
                  type="button"
                  className="pty-tab-close"
                  aria-label={`Kill ${tab.title}`}
                  onClick={() => void closeTab(tab.id)}
                >
                  <IconX size={11} />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            className="pty-add-btn"
            disabled={!props.api || spawning}
            onClick={() => void spawnNewShell()}
            title="New Rust PTY shell"
          >
            <IconPlus size={12} />
            <span>{spawning ? 'Starting...' : 'New Shell'}</span>
          </button>
        </div>

        <button
          type="button"
          className="icon-btn"
          title="Hide PTY Dock (Ctrl+`)"
          aria-label="Hide terminal dock"
          onClick={props.onHideDock}
        >
          <IconX size={13} />
        </button>
      </div>

      <div className="pty-dock-body">
        {props.activeTabId ? (
          <TerminalPanel
            api={props.api}
            ptyId={props.activeTabId}
            projectId={props.projectId}
            embedded
            {...(props.theme !== undefined ? { theme: props.theme } : {})}
            onPtyCreated={props.onTabCreated}
            onPtyClosed={() => {
              if (props.activeTabId) props.onTabClosed(props.activeTabId);
            }}
          />
        ) : (
          <div className="pty-empty">
            <span>No active Rust PTY session.</span>
            <button
              type="button"
              className="btn-cta btn-xs"
              disabled={!props.api || spawning}
              onClick={() => void spawnNewShell()}
            >
              <IconPlus size={12} />
              <span>Launch Shell</span>
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
