import React, { useEffect, useMemo, useRef, useState } from 'react';
import { IconFileCode, IconSearch, IconX } from './Icons.js';

export interface CommandPaletteItem {
  readonly id: string;
  readonly label: string;
  readonly category: string;
  readonly shortcut?: string;
  readonly keywords?: string;
  readonly description?: string;
  readonly action: () => void;
}

interface CommandPaletteProps {
  readonly open: boolean;
  readonly mode: 'commands' | 'files';
  readonly items: readonly CommandPaletteItem[];
  readonly files: readonly string[];
  readonly onSelectFile: (relativePath: string) => void;
  readonly onSwitchMode?: (mode: 'commands' | 'files') => void;
  readonly onOpenImport?: () => void;
  readonly onClose: () => void;
}

export function CommandPalette(props: CommandPaletteProps): React.ReactElement | null {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo<CommandPaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    if (props.mode === 'files') {
      const matched = q
        ? props.files.filter((f) => f.toLowerCase().includes(q))
        : props.files;
      return matched.slice(0, 60).map((f) => {
        const name = f.split('/').pop() ?? f;
        return {
          id: `file:${f}`,
          category: 'File',
          label: name,
          shortcut: '↵ Open',
          keywords: f,
          description: f,
          action: () => props.onSelectFile(f),
        };
      });
    }

    if (!q) return [...props.items];
    return props.items.filter((item) => {
      const hay = `${item.category} ${item.label} ${item.keywords ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [props.mode, props.items, props.files, props.onSelectFile, query]);

  useEffect(() => {
    if (!props.open) {
      setQuery('');
      setSelectedIndex(0);
      return;
    }
    setQuery('');
    setSelectedIndex(0);
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [props.open, props.mode]);

  useEffect(() => {
    if (selectedIndex >= filtered.length) {
      setSelectedIndex(Math.max(0, filtered.length - 1));
    }
  }, [filtered.length, selectedIndex]);

  if (!props.open) return null;

  const selectedItem = filtered[selectedIndex] ?? null;

  function runSelected(index: number): void {
    const item = filtered[index];
    if (!item) return;
    props.onClose();
    item.action();
  }

  return (
    <div
      className="cmd-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={props.mode === 'files' ? 'Quick open file' : 'Command palette'}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div className="cmd-modal cmd-modal-spotlight">
        <div className="cmd-search-row">
          {props.mode === 'files' ? (
            <IconFileCode size={15} className="cmd-search-icon" />
          ) : (
            <IconSearch size={15} className="cmd-search-icon" />
          )}
          <input
            ref={inputRef}
            className="cmd-input"
            placeholder={
              props.mode === 'files'
                ? 'Jump to file by path or name (⌘P)...'
                : 'Type a command, switch workspace, or open view...'
            }
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                props.onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIndex((prev) =>
                  filtered.length === 0 ? 0 : (prev + 1) % filtered.length,
                );
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIndex((prev) =>
                  filtered.length === 0 ? 0 : (prev - 1 + filtered.length) % filtered.length,
                );
              } else if (e.key === 'Enter') {
                e.preventDefault();
                runSelected(selectedIndex);
              }
            }}
          />
          {props.onSwitchMode || props.onOpenImport ? (
            <div className="pal-modes" role="tablist" aria-label="Palette mode">
              {props.onSwitchMode ? (
                <>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={props.mode === 'commands'}
                    className={`pm ${props.mode === 'commands' ? 'on' : ''}`}
                    onClick={() => props.onSwitchMode?.('commands')}
                  >
                    Commands
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={props.mode === 'files'}
                    className={`pm ${props.mode === 'files' ? 'on' : ''}`}
                    onClick={() => props.onSwitchMode?.('files')}
                  >
                    Files
                  </button>
                </>
              ) : null}
              {props.onOpenImport ? (
                <button
                  type="button"
                  className="pm"
                  onClick={() => {
                    props.onClose();
                    props.onOpenImport?.();
                  }}
                >
                  Import CLI
                </button>
              ) : null}
            </div>
          ) : null}
          <kbd className="cmd-esc">ESC</kbd>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close command palette"
            onClick={props.onClose}
          >
            <IconX size={14} />
          </button>
        </div>

        <div className="cmd-spotlight-body">
          <div className="cmd-list" role="listbox">
            {filtered.length === 0 ? (
              <div className="cmd-empty">No matches for &ldquo;{query}&rdquo;</div>
            ) : (
              filtered.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={idx === selectedIndex}
                  className={`cmd-item ${idx === selectedIndex ? 'active' : ''}`}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => runSelected(idx)}
                >
                  <div className="cmd-item-main">
                    {idx === selectedIndex ? <span className="cmd-active-bar" /> : null}
                    <span className="cmd-cat">{item.category}</span>
                    <span className="cmd-label">{item.label}</span>
                  </div>
                  {item.shortcut ? <kbd className="cmd-kbd">{item.shortcut}</kbd> : null}
                </button>
              ))
            )}
          </div>

          <div className="cmd-preview-pane">
            {selectedItem ? (
              <>
                <div className="cmd-preview-kicker">
                  PREVIEW · {selectedItem.category.toUpperCase()}
                </div>
                <div className="cmd-preview-title">{selectedItem.label}</div>
                <div className="cmd-preview-desc">
                  {selectedItem.description ??
                    selectedItem.keywords ??
                    'Execute immediately in the active SapCode workspace.'}
                </div>
                <div className="cmd-preview-hints">
                  <span className="cmd-hint-pill">↵ Execute</span>
                  <span className="cmd-hint-pill">↑↓ Navigate</span>
                  <span className="cmd-hint-pill">ESC Close</span>
                </div>
              </>
            ) : (
              <div className="cmd-preview-desc">Select an item to preview details.</div>
            )}
          </div>
        </div>
        <div className="cmd-footer-v4 mono">
          <span>↑↓ Navigate · ↵ Open · ESC Close</span>
          <span>⌘K Commands · ⌘P Files</span>
        </div>
      </div>
    </div>
  );
}
