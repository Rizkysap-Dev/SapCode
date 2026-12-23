import React, { useState } from 'react';
import type { Project, ProjectScript } from '@sapcode/contracts';
import { IconGlobe, IconPlay, IconRefresh, IconShield } from './Icons.js';

interface WebPreviewPanelProps {
  readonly project: Project | null;
  readonly scripts?: readonly ProjectScript[];
  readonly onRunProjectScript?: (script: ProjectScript) => Promise<void>;
  readonly onError: (msg: string) => void;
}

type ViewportPreset = 'full' | 'desktop' | 'tablet' | 'mobile';

const QUICK_PORTS: readonly number[] = [3000, 5173, 4173, 8080];

function validateLocalPreviewUrl(raw: string): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly reason: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, reason: 'Enter a local dev server URL (for example http://127.0.0.1:5173).' };
  }
  const normalized = /^https?:\/\//iu.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'http:') {
      return { ok: false, reason: 'Only local HTTP preview servers (http://127.0.0.1 or http://localhost) are permitted.' };
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost') {
      return {
        ok: false,
        reason: `Blocked external host "${parsed.hostname}". Local-first CSP permits 127.0.0.1 and localhost only.`,
      };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, reason: 'Invalid URL format. Example: http://127.0.0.1:5173' };
  }
}

export function WebPreviewPanel(props: WebPreviewPanelProps): React.ReactElement {
  const [urlInput, setUrlInput] = useState('http://127.0.0.1:5173');
  const [activeUrl, setActiveUrl] = useState('http://127.0.0.1:5173/');
  const [blockedReason, setBlockedReason] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [viewport, setViewport] = useState<ViewportPreset>('full');

  function applyUrl(candidate: string): void {
    const check = validateLocalPreviewUrl(candidate);
    if (!check.ok) {
      setBlockedReason(check.reason);
      props.onError(check.reason);
      return;
    }
    setBlockedReason(null);
    setUrlInput(check.url);
    setActiveUrl(check.url);
    setReloadNonce((prev) => prev + 1);
  }

  const widthStyle: React.CSSProperties =
    viewport === 'mobile'
      ? { width: '390px', maxWidth: '100%' }
      : viewport === 'tablet'
        ? { width: '768px', maxWidth: '100%' }
        : viewport === 'desktop'
          ? { width: '1280px', maxWidth: '100%' }
          : { width: '100%' };

  return (
    <div className="preview-panel">
      <div className="preview-toolbar">
        <form
          className="preview-url-form"
          onSubmit={(e) => {
            e.preventDefault();
            applyUrl(urlInput);
          }}
        >
          <IconGlobe size={13} className="muted" />
          <input
            aria-label="Localhost preview URL"
            className="mono"
            placeholder="http://127.0.0.1:5173"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
          />
          <button type="submit" className="btn-cta btn-xs">
            Go
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Reload local preview"
            aria-label="Reload preview"
            onClick={() => setReloadNonce((prev) => prev + 1)}
          >
            <IconRefresh size={12} />
          </button>
        </form>

        <div className="preview-controls-row">
          <div className="preview-port-strip" aria-label="Quick local ports">
            {QUICK_PORTS.map((port) => {
              const target = `http://127.0.0.1:${port}/`;
              return (
                <button
                  key={port}
                  type="button"
                  className={`btn-ghost btn-xs mono ${activeUrl.startsWith(`http://127.0.0.1:${port}`) ? 'active' : ''}`}
                  onClick={() => applyUrl(target)}
                >
                  :{port}
                </button>
              );
            })}
          </div>

          {props.scripts && props.scripts.length > 0 && props.onRunProjectScript ? (
            <div className="preview-port-strip" aria-label="Launch project scripts">
              {props.scripts.slice(0, 3).map((sc) => (
                <button
                  key={`${sc.name}:${sc.command}`}
                  type="button"
                  className="btn-secondary btn-xs"
                  title={`Run ${sc.name}: ${sc.command}`}
                  onClick={() => void props.onRunProjectScript?.(sc)}
                >
                  <IconPlay size={10} />
                  <span>{sc.name}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="segmented-mini" role="tablist" aria-label="Viewport preset">
            {(['full', 'desktop', 'tablet', 'mobile'] as const).map((preset) => (
              <button
                key={preset}
                type="button"
                role="tab"
                aria-selected={viewport === preset}
                className={viewport === preset ? 'active' : ''}
                onClick={() => setViewport(preset)}
              >
                {preset === 'full'
                  ? 'Full'
                  : preset === 'desktop'
                    ? '1280'
                    : preset === 'tablet'
                      ? '768'
                      : '390'}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="preview-stage">
        {blockedReason ? (
          <div className="preview-blocked" role="alert">
            <IconShield size={18} />
            <div>
              <strong>External Origin Blocked</strong>
              <p className="muted">{blockedReason}</p>
            </div>
            <button
              type="button"
              className="btn-secondary btn-xs"
              onClick={() => applyUrl('http://127.0.0.1:5173/')}
            >
              Reset to :5173
            </button>
          </div>
        ) : (
          <div className="preview-frame-wrap" style={widthStyle}>
            <div className="preview-frame-meta mono">
              <span>{props.project ? `${props.project.name} · ` : ''}Localhost Sandbox</span>
              <span className="muted">{activeUrl}</span>
            </div>
            <iframe
              key={`${activeUrl}:${reloadNonce}`}
              src={activeUrl}
              title="Local workspace web preview"
              className="preview-iframe"
              style={{ background: 'var(--bg-canvas)' }}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            />
          </div>
        )}
      </div>
    </div>
  );
}
