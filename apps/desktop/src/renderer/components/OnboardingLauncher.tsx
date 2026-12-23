import React, { useState } from 'react';
import type { AgentDescriptor, Project } from '@sapcode/contracts';
import {
  AgentMarkBadge,
  IconArrowRight,
  IconArrowUp,
  IconBlocks,
  IconFileCode,
  IconFolder,
  IconGitBranch,
  IconPlus,
  IconTerminal,
  IconWorkflow,
  SapCodeMark,
} from './Icons.js';

interface OnboardingLauncherProps {
  readonly project: Project | null;
  readonly projects: readonly Project[];
  readonly agents: readonly AgentDescriptor[];
  readonly branchName: string | null;
  readonly onPickProjectFolder: () => Promise<void>;
  readonly onSelectProject: (projectId: string) => void;
  readonly onQuickStartPrompt: (runtimeId: string, prompt?: string) => Promise<void>;
  readonly onOpenExtensions: () => void;
}

export function OnboardingLauncher(props: OnboardingLauncherProps): React.ReactElement {
  const readyRuntime =
    props.agents.find((a) => a.health.status === 'ready')?.runtimeId ??
    props.agents[0]?.runtimeId ??
    'codex';

  const [prompt, setPrompt] = useState('');
  const [selectedRuntime, setSelectedRuntime] = useState(readyRuntime);
  const [launching, setLaunching] = useState(false);

  const effectiveRuntime = props.agents.some((a) => a.runtimeId === selectedRuntime)
    ? selectedRuntime
    : readyRuntime;

  async function handleSubmitPrompt(e?: React.FormEvent): Promise<void> {
    if (e) e.preventDefault();
    const trimmed = prompt.trim();
    if (!props.project) {
      await props.onPickProjectFolder();
      return;
    }
    if (launching) return;
    setLaunching(true);
    try {
      await props.onQuickStartPrompt(effectiveRuntime, trimmed || undefined);
      setPrompt('');
    } finally {
      setLaunching(false);
    }
  }

  return (
    <div className="zen-launchpad">
      <div className="zen-hero">
        <div className="zen-mark-tile">
          <SapCodeMark size={28} />
        </div>
        <h1 className="zen-headline">
          {props.project
            ? `Ready in ${props.project.name}.`
            : 'Your agents. Your code. Your workspace.'}
        </h1>
        <p className="zen-subtitle">
          Local-first multi-agent engineering workbench · Seatbelt confined · Zero telemetry
        </p>
      </div>

      <div className="zen-stack">
        <form className="zen-composer" onSubmit={(e) => void handleSubmitPrompt(e)}>
          <textarea
            aria-label="Start task prompt"
            rows={2}
            value={prompt}
            placeholder={
              props.project
                ? `Describe a task for ${effectiveRuntime} in ${props.project.name}... (Enter to launch session)`
                : 'Open a local repository first, or click Send to pick a project folder...'
            }
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSubmitPrompt();
              }
            }}
          />
          <div className="zen-composer-bar">
            <div className="zen-composer-icons">
              <IconFileCode size={14} />
              <IconWorkflow size={14} />
              <IconTerminal size={14} />
            </div>

            <div className="zen-composer-controls">
              <span className="zen-mode-label">Build</span>
              <span className="zen-mode-label zen-mode-branch">
                <IconGitBranch size={12} />
                <span>{props.branchName ?? 'worktree'}</span>
              </span>
              <select
                aria-label="Select initial agent runtime"
                className="zen-select-ghost"
                value={effectiveRuntime}
                onChange={(e) => setSelectedRuntime(e.target.value)}
              >
                {props.agents.length === 0 ? (
                  <option value="codex">codex</option>
                ) : (
                  props.agents.map((a) => (
                    <option key={a.runtimeId} value={a.runtimeId}>
                      {a.displayName}
                    </option>
                  ))
                )}
              </select>
              <button
                type="submit"
                className="zen-send-circle"
                disabled={launching}
                title={props.project ? 'Start Agent Thread' : 'Open Local Repository'}
                aria-label="Start session or open folder"
              >
                <IconArrowUp size={14} />
              </button>
            </div>
          </div>
        </form>

        <div className="zen-repo-strip zen-repo-strip-v4">
          <div className="zen-meta-inline">
            <span className="zen-meta-item">
              <IconFolder size={12} />
              <span>{props.project?.name ?? 'No workspace'}</span>
            </span>
            <span className="comp-sep" />
            <span className="zen-meta-item mono">
              <IconGitBranch size={12} />
              <span>{props.branchName ?? 'main'}</span>
            </span>
          </div>

          <div className="zen-strip-right">
            <button type="button" className="btn-ghost btn-xs" onClick={props.onOpenExtensions}>
              <IconBlocks size={12} />
              <span>MCP &amp; Runtimes</span>
            </button>
            <span className="comp-sep" />
            <span className="zen-seatbelt-ok">
              <span className="dot ok" />
              <span>Seatbelt ready · 0B telemetry</span>
            </span>
          </div>
        </div>

        <div className="zen-quick-grid zen-quick-grid-3">
          <button
            type="button"
            className="zen-launch-card"
            onClick={() => void props.onPickProjectFolder()}
          >
            <span className="zen-card-left">
              <IconPlus size={15} />
              <span className="zen-card-copy">
                <span className="zen-card-title">Open Local Repository</span>
                <span className="zen-card-sub">Browse folder or register workspace</span>
              </span>
            </span>
            <IconArrowRight size={13} className="zen-card-arrow" />
          </button>

          {props.project ? (
            <button
              type="button"
              className="zen-launch-card active"
              onClick={() => void props.onQuickStartPrompt(effectiveRuntime)}
            >
              <span className="zen-card-left">
                <AgentMarkBadge runtimeId={effectiveRuntime} size={20} />
                <span className="zen-card-copy">
                  <span className="zen-card-title">New {effectiveRuntime} Thread</span>
                  <span className="zen-card-sub">{props.project.rootPath}</span>
                </span>
              </span>
              <IconArrowRight size={13} className="zen-card-arrow" />
            </button>
          ) : props.projects[0] ? (
            <button
              type="button"
              className="zen-launch-card active"
              onClick={() => props.onSelectProject(props.projects[0]!.id)}
            >
              <span className="zen-card-left">
                <IconFolder size={15} />
                <span className="zen-card-copy">
                  <span className="zen-card-title">{props.projects[0].name}</span>
                  <span className="zen-card-sub">{props.projects[0].rootPath}</span>
                </span>
              </span>
              <IconArrowRight size={13} className="zen-card-arrow" />
            </button>
          ) : (
            <button
              type="button"
              className="zen-launch-card"
              onClick={props.onOpenExtensions}
            >
              <span className="zen-card-left">
                <IconTerminal size={15} />
                <span className="zen-card-copy">
                  <span className="zen-card-title">Quick Start CLI Agent</span>
                  <span className="zen-card-sub">Launch Antigravity, Codex, or Claude</span>
                </span>
              </span>
              <IconArrowRight size={13} className="zen-card-arrow" />
            </button>
          )}

          <button
            type="button"
            className="zen-launch-card"
            onClick={props.onOpenExtensions}
          >
            <span className="zen-card-left">
              <IconBlocks size={15} />
              <span className="zen-card-copy">
                <span className="zen-card-title">Configure MCP &amp; Tools</span>
                <span className="zen-card-sub">Connect local servers &amp; AI skills</span>
              </span>
            </span>
            <IconArrowRight size={13} className="zen-card-arrow" />
          </button>
        </div>
      </div>

      <div className="zen-footer">
        {props.agents.length > 0 ? (
          props.agents.map((a) => (
            <span key={a.runtimeId} className="zen-runtime-whisper" title={a.health.diagnostic ?? ''}>
              <AgentMarkBadge runtimeId={a.runtimeId} size={18} />
              <span className={`dot ${a.health.status === 'ready' ? 'ok' : ''}`} />
              <span>
                {a.displayName} ({a.health.status})
              </span>
            </span>
          ))
        ) : (
          <span className="zen-runtime-whisper">Probing local agent adapters...</span>
        )}
      </div>
    </div>
  );
}
