import React, { useEffect, useState } from 'react';
import type {
  AgentDescriptor,
  AgentUsageWindow,
  DiagnosticsBundle,
  GlobalUsageSummaryResponse,
  OsSandboxCapabilities,
  PairedNode,
  PairingTokenResponse,
  Project,
  ProjectConfigResponse,
  ProjectScript,
  TelemetryPreferences,
  VaultStatus,
} from '@sapcode/contracts';
import type { CoreApiClient, ExternalIdeKind } from '../api.js';
import {
  IconActivity,
  IconCopy,
  IconExternalLink,
  IconFileCode,
  IconMoon,
  IconPlay,
  IconPlus,
  IconRefresh,
  IconServer,
  IconShield,
  IconSliders,
  IconStop,
  IconSun,
  IconTrash,
} from './Icons.js';

interface SystemSettingsViewProps {
  readonly api: CoreApiClient | null;
  readonly project: Project | null;
  readonly agents?: readonly AgentDescriptor[];
  readonly projectConfig?: ProjectConfigResponse | null;
  readonly onProjectConfigSaved?: (cfg: ProjectConfigResponse) => void;
  readonly onRunProjectScript?: (script: ProjectScript) => Promise<void>;
  readonly theme: 'dark' | 'light';
  readonly onToggleTheme: () => void;
  readonly onEmergencyStop: () => void;
  readonly onError: (msg: string) => void;
}

type SettingsCategory =
  | 'general'
  | 'repo'
  | 'usage'
  | 'sandbox'
  | 'nodes'
  | 'telemetry'
  | 'diagnostics';

const KEYBOARD_SHORTCUTS: ReadonlyArray<{ readonly keys: string; readonly label: string }> = [
  { keys: '⌘K', label: 'Open 2-Pane Spotlight Command Palette' },
  { keys: '⌘P', label: 'Quick Open Workspace File in CodeMirror 6' },
  { keys: '⌘N', label: 'Create New Agent Thread' },
  { keys: '⌘B', label: 'Collapse or Expand Left Sidebar' },
  { keys: '⌘\\', label: 'Toggle Right Workbench Drawer' },
  { keys: 'Ctrl+`', label: 'Toggle Bottom Multi-Tab Rust PTY Dock' },
];

export function SystemSettingsView(props: SystemSettingsViewProps): React.ReactElement {
  const [category, setCategory] = useState<SettingsCategory>('general');
  const [selectedIde, setSelectedIde] = useState<ExternalIdeKind>('code');

  const [sandboxCaps, setSandboxCaps] = useState<OsSandboxCapabilities | null>(null);
  const [nodes, setNodes] = useState<PairedNode[]>([]);
  const [pairingLabel, setPairingLabel] = useState('');
  const [pairingToken, setPairingToken] = useState<PairingTokenResponse | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryPreferences | null>(null);
  const [diagBundle, setDiagBundle] = useState<DiagnosticsBundle | null>(null);
  const [showRawDiag, setShowRawDiag] = useState(false);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);
  const [vaultKeyInput, setVaultKeyInput] = useState('');
  const [vaultSecretInput, setVaultSecretInput] = useState('');
  const [vaultBusy, setVaultBusy] = useState(false);

  const [copyFilesDraft, setCopyFilesDraft] = useState<string[]>([]);
  const [setupCmdsDraft, setSetupCmdsDraft] = useState<string[]>([]);
  const [scriptsDraft, setScriptsDraft] = useState<ProjectScript[]>([]);
  const [newCopyFile, setNewCopyFile] = useState('');
  const [newSetupCmd, setNewSetupCmd] = useState('');
  const [newScriptName, setNewScriptName] = useState('');
  const [newScriptCmd, setNewScriptCmd] = useState('');
  const [newScriptOnWorktree, setNewScriptOnWorktree] = useState(false);
  const [repoCfgExists, setRepoCfgExists] = useState(false);
  const [savingRepoCfg, setSavingRepoCfg] = useState(false);
  const [usageSummary, setUsageSummary] = useState<GlobalUsageSummaryResponse | null>(null);
  const [liveQuotas, setLiveQuotas] = useState<Record<string, AgentUsageWindow[]>>({});
  const [probingQuotas, setProbingQuotas] = useState(false);

  useEffect(() => {
    const cfg = props.projectConfig;
    if (cfg) {
      setRepoCfgExists(cfg.exists);
      setCopyFilesDraft([...cfg.config.copyFiles]);
      setSetupCmdsDraft([...cfg.config.worktreeSetupCommands]);
      setScriptsDraft([...cfg.config.scripts]);
      return;
    }
    if (!props.api || !props.project) {
      setRepoCfgExists(false);
      setCopyFilesDraft([]);
      setSetupCmdsDraft([]);
      setScriptsDraft([]);
      return;
    }
    let active = true;
    void props.api
      .getProjectConfig(props.project.id)
      .then((res) => {
        if (!active) return;
        setRepoCfgExists(res.exists);
        setCopyFilesDraft([...res.config.copyFiles]);
        setSetupCmdsDraft([...res.config.worktreeSetupCommands]);
        setScriptsDraft([...res.config.scripts]);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [props.api, props.project?.id, props.projectConfig]);

  async function handleSaveRepoConfig(): Promise<void> {
    if (!props.api || !props.project) return;
    setSavingRepoCfg(true);
    try {
      const saved = await props.api.saveProjectConfig(props.project.id, {
        copyFiles: copyFilesDraft,
        worktreeSetupCommands: setupCmdsDraft,
        scripts: scriptsDraft,
      });
      setRepoCfgExists(saved.exists);
      props.onProjectConfigSaved?.(saved);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingRepoCfg(false);
    }
  }

  async function refreshSettingsData(): Promise<void> {
    if (!props.api) return;
    try {
      const [caps, nodeList, tel, vault, usage] = await Promise.all([
        props.api.getSandboxCapabilities(),
        props.api.listPairedNodes(),
        props.api.getTelemetryPreferences(),
        props.api.getVaultStatus(),
        props.api.getGlobalUsageSummary().catch(() => null),
      ]);
      setSandboxCaps(caps);
      setNodes(nodeList);
      setTelemetry(tel);
      setVaultStatus(vault);
      setUsageSummary(usage);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRefreshQuotas(): Promise<void> {
    if (!props.api) return;
    setProbingQuotas(true);
    try {
      const subscriptionAgents = (props.agents ?? []).filter(
        (a) => a.subscriptionSupported && a.health.status === 'ready',
      );
      const results = await Promise.all(
        subscriptionAgents.map(async (ag) => {
          const res = await props.api!.getAgentUsage(ag.runtimeId).catch(() => null);
          return res ? ([ag.runtimeId, res.windows] as const) : null;
        }),
      );
      const next: Record<string, AgentUsageWindow[]> = {};
      for (const item of results) {
        if (item) {
          next[item[0]] = item[1];
        }
      }
      setLiveQuotas(next);
    } finally {
      setProbingQuotas(false);
    }
  }

  async function handleStoreVaultSecret(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!props.api || !vaultKeyInput.trim() || !vaultSecretInput) return;
    setVaultBusy(true);
    try {
      await props.api.setVaultSecret({
        key: vaultKeyInput.trim(),
        secret: vaultSecretInput,
      });
      setVaultKeyInput('');
      setVaultSecretInput('');
      const updated = await props.api.getVaultStatus();
      setVaultStatus(updated);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setVaultBusy(false);
    }
  }

  useEffect(() => {
    void refreshSettingsData();
  }, [props.api]);

  return (
    <div className="settings-shell">
      <nav className="settings-nav" aria-label="Settings categories">
        <div className="settings-nav-hdr">
          <span className="section-label">SETTINGS</span>
        </div>
        <button
          type="button"
          className={`settings-nav-btn ${category === 'general' ? 'active' : ''}`}
          onClick={() => setCategory('general')}
        >
          <IconSliders size={13} />
          <span>General</span>
        </button>
        <button
          type="button"
          className={`settings-nav-btn ${category === 'repo' ? 'active' : ''}`}
          onClick={() => setCategory('repo')}
        >
          <IconFileCode size={13} />
          <span>Repo Config</span>
        </button>
        <button
          type="button"
          className={`settings-nav-btn ${category === 'usage' ? 'active' : ''}`}
          onClick={() => setCategory('usage')}
        >
          <IconActivity size={13} />
          <span>Usage &amp; Quota</span>
        </button>
        <button
          type="button"
          className={`settings-nav-btn ${category === 'sandbox' ? 'active' : ''}`}
          onClick={() => setCategory('sandbox')}
        >
          <IconShield size={13} />
          <span>Sandbox &amp; Safety</span>
        </button>
        <button
          type="button"
          className={`settings-nav-btn ${category === 'nodes' ? 'active' : ''}`}
          onClick={() => setCategory('nodes')}
        >
          <IconServer size={13} />
          <span>Remote Nodes ({nodes.filter((n) => n.status === 'active').length})</span>
        </button>
        <button
          type="button"
          className={`settings-nav-btn ${category === 'telemetry' ? 'active' : ''}`}
          onClick={() => setCategory('telemetry')}
        >
          <IconActivity size={13} />
          <span>Privacy &amp; Telemetry</span>
        </button>
        <button
          type="button"
          className={`settings-nav-btn ${category === 'diagnostics' ? 'active' : ''}`}
          onClick={() => setCategory('diagnostics')}
        >
          <IconRefresh size={13} />
          <span>Diagnostics</span>
        </button>
      </nav>

      <div className="settings-content">
        {category === 'general' ? (
          <div className="studio-stack-list">
            <div className="studio-card">
              <div className="item-row">
                <strong>Surface Appearance</strong>
                <span className="item-sub mono">Solid Matte Obsidian × Porcelain</span>
              </div>
              <div className="theme-card-grid">
                <button
                  type="button"
                  className={`theme-card ${props.theme === 'dark' ? 'active' : ''}`}
                  onClick={() => {
                    if (props.theme !== 'dark') props.onToggleTheme();
                  }}
                >
                  <div className="theme-swatch theme-swatch-dark">
                    <span className="theme-swatch-rail" />
                    <span className="theme-swatch-sheet" />
                  </div>
                  <div className="header-actions">
                    <IconMoon size={12} />
                    <strong>Obsidian Dark</strong>
                  </div>
                  <span className="item-sub mono">#080809 · #0E0E10 · #F4F4F5</span>
                </button>
                <button
                  type="button"
                  className={`theme-card ${props.theme === 'light' ? 'active' : ''}`}
                  onClick={() => {
                    if (props.theme !== 'light') props.onToggleTheme();
                  }}
                >
                  <div className="theme-swatch theme-swatch-light">
                    <span className="theme-swatch-rail" />
                    <span className="theme-swatch-sheet" />
                  </div>
                  <div className="header-actions">
                    <IconSun size={12} />
                    <strong>Alabaster Light</strong>
                  </div>
                  <span className="item-sub mono">#F2F2F4 · #FFFFFF · #09090B</span>
                </button>
              </div>
            </div>

            <div className="studio-card">
              <div className="item-row">
                <div>
                  <strong>External Editor Integration</strong>
                  <div className="item-sub">
                    Launch your active repository directly in VS Code, Cursor, Zed, or OS Finder.
                  </div>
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
                    className="btn-cta btn-xs"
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
                    <IconExternalLink size={11} />
                    Open Repository in IDE
                  </button>
                </div>
              </div>
            </div>

            <div className="studio-card">
              <strong>Keyboard Shortcuts</strong>
              <table className="kbd-table">
                <tbody>
                  {KEYBOARD_SHORTCUTS.map((sc) => (
                    <tr key={sc.keys}>
                      <td>
                        <kbd className="quiet-kbd">{sc.keys}</kbd>
                      </td>
                      <td>{sc.label}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : category === 'repo' ? (
          <div className="studio-stack-list">
            {!props.project ? (
              <div className="studio-card">
                <div className="item-sub">
                  Open or select a repository to configure <code className="md-inline-code">sapcode.json</code>{' '}
                  worktree hooks and project scripts.
                </div>
              </div>
            ) : (
              <>
                <div className="studio-card">
                  <div className="item-row">
                    <div>
                      <strong>sapcode.json · {props.project.name}</strong>
                      <div className="item-sub mono">{props.project.rootPath}/sapcode.json</div>
                    </div>
                    <div className="header-actions">
                      <span
                        className={`status-pill ${repoCfgExists ? 'status-running' : 'status-queued'}`}
                      >
                        {repoCfgExists ? 'configured' : 'unsaved'}
                      </span>
                      <button
                        type="button"
                        className="btn-cta btn-xs"
                        disabled={!props.api || savingRepoCfg}
                        onClick={() => void handleSaveRepoConfig()}
                      >
                        {savingRepoCfg ? 'Saving…' : 'Save sapcode.json'}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="studio-card stack-form">
                  <strong>Copy Files on Worktree Create</strong>
                  <div className="item-sub">
                    Relative files safely copied into each newly isolated Git worktree (path traversal blocked).
                  </div>
                  <div className="swarm-config-row">
                    <input
                      aria-label="Copy file path"
                      className="mono"
                      placeholder=".env.local or .npmrc"
                      value={newCopyFile}
                      onChange={(e) => setNewCopyFile(e.target.value)}
                      style={{ flex: 1 }}
                    />
                    <button
                      type="button"
                      className="btn-secondary btn-xs"
                      disabled={!newCopyFile.trim()}
                      onClick={() => {
                        const rel = newCopyFile.trim();
                        if (!rel || copyFilesDraft.includes(rel)) return;
                        setCopyFilesDraft((prev) => [...prev, rel]);
                        setNewCopyFile('');
                      }}
                    >
                      <IconPlus size={11} />
                      <span>Add File</span>
                    </button>
                  </div>
                  {copyFilesDraft.length > 0 ? (
                    <div className="studio-stack-list">
                      {copyFilesDraft.map((file) => (
                        <div key={file} className="item-row">
                          <span className="mono item-sub">{file}</span>
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`Remove copy file ${file}`}
                            onClick={() =>
                              setCopyFilesDraft((prev) => prev.filter((item) => item !== file))
                            }
                          >
                            <IconTrash size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>

                <div className="studio-card stack-form">
                  <strong>Worktree Setup Commands</strong>
                  <div className="item-sub">
                    Shell commands run automatically inside the newly created worktree directory.
                  </div>
                  <div className="swarm-config-row">
                    <input
                      aria-label="Worktree setup command"
                      className="mono"
                      placeholder="pnpm install --frozen-lockfile"
                      value={newSetupCmd}
                      onChange={(e) => setNewSetupCmd(e.target.value)}
                      style={{ flex: 1 }}
                    />
                    <button
                      type="button"
                      className="btn-secondary btn-xs"
                      disabled={!newSetupCmd.trim()}
                      onClick={() => {
                        const cmd = newSetupCmd.trim();
                        if (!cmd) return;
                        setSetupCmdsDraft((prev) => [...prev, cmd]);
                        setNewSetupCmd('');
                      }}
                    >
                      <IconPlus size={11} />
                      <span>Add Command</span>
                    </button>
                  </div>
                  {setupCmdsDraft.length > 0 ? (
                    <div className="studio-stack-list">
                      {setupCmdsDraft.map((cmd, idx) => (
                        <div key={`${cmd}:${idx}`} className="item-row">
                          <span className="mono item-sub">{cmd}</span>
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`Remove setup command ${cmd}`}
                            onClick={() =>
                              setSetupCmdsDraft((prev) => prev.filter((_, i) => i !== idx))
                            }
                          >
                            <IconTrash size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>

                <div className="studio-card stack-form">
                  <strong>Quick Project Scripts</strong>
                  <div className="item-sub">
                    Pinned in the workspace header, Preview drawer, and ⌘K Command Palette for 1-click PTY launch.
                  </div>
                  <div className="swarm-config-row">
                    <input
                      aria-label="Script name"
                      placeholder="Name (e.g. Dev)"
                      value={newScriptName}
                      onChange={(e) => setNewScriptName(e.target.value)}
                      style={{ width: '140px' }}
                    />
                    <input
                      aria-label="Script command"
                      className="mono"
                      placeholder="pnpm dev"
                      value={newScriptCmd}
                      onChange={(e) => setNewScriptCmd(e.target.value)}
                      style={{ flex: 1 }}
                    />
                    <label className="header-actions item-sub" style={{ gap: '6px' }}>
                      <input
                        type="checkbox"
                        checked={newScriptOnWorktree}
                        onChange={(e) => setNewScriptOnWorktree(e.target.checked)}
                      />
                      <span>On worktree</span>
                    </label>
                    <button
                      type="button"
                      className="btn-secondary btn-xs"
                      disabled={!newScriptName.trim() || !newScriptCmd.trim()}
                      onClick={() => {
                        const name = newScriptName.trim();
                        const command = newScriptCmd.trim();
                        if (!name || !command) return;
                        setScriptsDraft((prev) => [
                          ...prev,
                          { name, command, runOnWorktreeCreate: newScriptOnWorktree },
                        ]);
                        setNewScriptName('');
                        setNewScriptCmd('');
                        setNewScriptOnWorktree(false);
                      }}
                    >
                      <IconPlus size={11} />
                      <span>Add Script</span>
                    </button>
                  </div>
                  {scriptsDraft.length > 0 ? (
                    <div className="studio-stack-list">
                      {scriptsDraft.map((sc, idx) => (
                        <div key={`${sc.name}:${idx}`} className="item-row">
                          <div className="header-actions">
                            <strong>{sc.name}</strong>
                            <span className="mono item-sub">{sc.command}</span>
                            {sc.runOnWorktreeCreate ? (
                              <span className="tool-chip mono">auto-worktree</span>
                            ) : null}
                          </div>
                          <div className="header-actions">
                            {props.onRunProjectScript ? (
                              <button
                                type="button"
                                className="btn-secondary btn-xs"
                                onClick={() => void props.onRunProjectScript?.(sc)}
                              >
                                <IconPlay size={10} />
                                <span>Run</span>
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label={`Remove script ${sc.name}`}
                              onClick={() =>
                                setScriptsDraft((prev) => prev.filter((_, i) => i !== idx))
                              }
                            >
                              <IconTrash size={12} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </div>
        ) : category === 'usage' ? (
          <div className="studio-stack-list">
            <div className="kpi-grid-4">
              <div className="kpi-card">
                <span className="item-sub mono">SESSIONS</span>
                <span className="kpi-value mono">{usageSummary?.totalSessions ?? 0}</span>
              </div>
              <div className="kpi-card">
                <span className="item-sub mono">ASSISTANT TURNS</span>
                <span className="kpi-value mono">{usageSummary?.totalTurns ?? 0}</span>
              </div>
              <div className="kpi-card">
                <span className="item-sub mono">INPUT TOKENS</span>
                <span className="kpi-value mono">
                  {(usageSummary?.totalInputTokens ?? 0).toLocaleString()}
                </span>
              </div>
              <div className="kpi-card">
                <span className="item-sub mono">OUTPUT TOKENS</span>
                <span className="kpi-value mono">
                  {(usageSummary?.totalOutputTokens ?? 0).toLocaleString()}
                </span>
              </div>
            </div>

            <div className="studio-card stack-form">
              <div className="item-row">
                <div>
                  <strong>Live Subscription Quotas</strong>
                  <div className="item-sub">
                    Reads live usage windows reported by ready subscription CLIs (AGY, Codex, Claude).
                  </div>
                </div>
                <div className="header-actions">
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    disabled={!props.api || probingQuotas}
                    onClick={() => void handleRefreshQuotas()}
                  >
                    <IconRefresh size={11} />
                    <span>{probingQuotas ? 'Probing…' : 'Refresh Live Quotas'}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Refresh token summary"
                    onClick={() => void refreshSettingsData()}
                  >
                    <IconRefresh size={12} />
                  </button>
                </div>
              </div>
              {Object.keys(liveQuotas).length === 0 ? (
                <div className="item-sub">
                  Click &ldquo;Refresh Live Quotas&rdquo; to query ready subscription CLIs.
                </div>
              ) : (
                <div className="studio-stack-list">
                  {Object.entries(liveQuotas).map(([rtId, windows]) => (
                    <div key={rtId} className="item-row">
                      <strong className="mono">{rtId}</strong>
                      <div className="header-actions">
                        {windows.length === 0 ? (
                          <span className="item-sub mono">no usage window reported</span>
                        ) : (
                          windows.map((w) => (
                            <span key={w.id} className="tool-chip mono">
                              {w.label}: {Math.max(0, Math.round(100 - w.usedPercent))}% left
                              {w.resetsAt ? ` (resets ${w.resetsAt})` : ''}
                            </span>
                          ))
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="studio-card stack-form">
              <strong>Usage by Runtime</strong>
              {!usageSummary || usageSummary.byRuntime.length === 0 ? (
                <div className="item-sub">No runtime turns recorded in SQLite yet.</div>
              ) : (
                <table className="kbd-table">
                  <thead>
                    <tr>
                      <th>Runtime</th>
                      <th>Sessions</th>
                      <th>Turns</th>
                      <th>Input Tokens</th>
                      <th>Output Tokens</th>
                      <th>Avg Latency</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usageSummary.byRuntime.map((rt) => (
                      <tr key={rt.runtimeId}>
                        <td className="mono">{rt.runtimeId}</td>
                        <td className="mono">{rt.sessions}</td>
                        <td className="mono">{rt.turns}</td>
                        <td className="mono">{rt.inputTokens.toLocaleString()}</td>
                        <td className="mono">{rt.outputTokens.toLocaleString()}</td>
                        <td className="mono">{rt.avgLatencyMs}ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="studio-card stack-form">
              <strong>Usage by Project</strong>
              {!usageSummary || usageSummary.byProject.length === 0 ? (
                <div className="item-sub">No project sessions recorded yet.</div>
              ) : (
                <table className="kbd-table">
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th>Sessions</th>
                      <th>Turns</th>
                      <th>Input Tokens</th>
                      <th>Output Tokens</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usageSummary.byProject.map((pr) => (
                      <tr key={pr.projectId}>
                        <td>{pr.projectName}</td>
                        <td className="mono">{pr.sessions}</td>
                        <td className="mono">{pr.turns}</td>
                        <td className="mono">{pr.inputTokens.toLocaleString()}</td>
                        <td className="mono">{pr.outputTokens.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        ) : category === 'sandbox' ? (
          <div className="studio-stack-list">
            <div className="studio-card">
              <div className="item-row">
                <div className="header-actions">
                  <span
                    className={`status-pill ${sandboxCaps?.supported ? 'status-running' : 'status-awaiting_approval'}`}
                  >
                    {sandboxCaps?.supported ? 'ACTIVE' : 'FALLBACK'}
                  </span>
                  <strong>OS Sandbox Capabilities</strong>
                </div>
                <span className="mono muted">{sandboxCaps?.engine ?? 'probing...'}</span>
              </div>
              <div className="item-sub mono">
                platform: {sandboxCaps?.platform ?? 'detecting...'}
              </div>
              <div className="event-body">
                {sandboxCaps?.diagnostic ?? 'Probing OS isolation capabilities...'}
              </div>
            </div>

            <div className="studio-card">
              <div className="item-row">
                <div>
                  <strong>OS Keychain Credential Vault</strong>
                  <div className="item-sub" style={{ whiteSpace: 'normal' }}>
                    Store API keys in the host OS keychain and reference them via{' '}
                    <code className="md-inline-code">vault:&lt;key&gt;</code> in providers or MCP servers.
                    Raw secrets never leave the keychain or appear in logs.
                  </div>
                </div>
                <span
                  className={`status-pill ${vaultStatus?.available ? 'status-running' : 'status-failed'}`}
                >
                  {vaultStatus ? vaultStatus.backendName : 'probing...'}
                </span>
              </div>

              <form
                className="swarm-config-row"
                onSubmit={(e) => void handleStoreVaultSecret(e)}
                style={{ marginTop: '10px' }}
              >
                <input
                  aria-label="Vault secret key"
                  className="mono"
                  placeholder="key (e.g. openai_api_key)"
                  value={vaultKeyInput}
                  onChange={(e) => setVaultKeyInput(e.target.value)}
                  style={{ width: '200px' }}
                />
                <input
                  aria-label="Vault secret value"
                  type="password"
                  autoComplete="off"
                  placeholder="API key / secret (never echoed)"
                  value={vaultSecretInput}
                  onChange={(e) => setVaultSecretInput(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button
                  type="submit"
                  className="btn-cta btn-xs"
                  disabled={
                    !props.api ||
                    !vaultStatus?.available ||
                    vaultBusy ||
                    !vaultKeyInput.trim() ||
                    vaultSecretInput.length === 0
                  }
                >
                  Store in Keychain
                </button>
              </form>

              {vaultStatus?.diagnostic ? (
                <div className="item-sub mono" style={{ marginTop: '8px' }}>
                  {vaultStatus.diagnostic}
                </div>
              ) : null}

              {!vaultStatus?.available && vaultStatus ? (
                <div className="item-sub" style={{ marginTop: '6px' }}>
                  Fail-closed: OS Keychain backend ({vaultStatus.backendName}) is unavailable. Supported backends: macOS Keychain (<code className="md-inline-code">security</code>), Linux Secret Service (<code className="md-inline-code">libsecret-tools</code> + unlocked keyring), Windows Credential Manager (<code className="md-inline-code">powershell</code>).
                </div>
              ) : null}

              <div className="studio-stack-list" style={{ marginTop: '10px' }}>
                {!vaultStatus || vaultStatus.keys.length === 0 ? (
                  <div className="item-sub">No keychain references stored yet.</div>
                ) : (
                  vaultStatus.keys.map((keyName) => (
                    <div key={keyName} className="item-row">
                      <span className="tool-chip mono">vault:{keyName}</span>
                      <div className="header-actions">
                        <button
                          type="button"
                          className="icon-btn"
                          title={`Copy vault:${keyName}`}
                          aria-label={`Copy vault:${keyName}`}
                          onClick={() => {
                            void navigator.clipboard.writeText(`vault:${keyName}`);
                          }}
                        >
                          <IconCopy size={12} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          title={`Delete vault:${keyName}`}
                          aria-label={`Delete vault:${keyName}`}
                          disabled={!props.api || !vaultStatus.available}
                          onClick={() => {
                            if (!props.api) return;
                            void props.api
                              .deleteVaultSecret(keyName)
                              .then(() => props.api?.getVaultStatus())
                              .then((updated) => {
                                if (updated) setVaultStatus(updated);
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
                  ))
                )}
              </div>
            </div>

            <div className="studio-card">
              <div className="item-row">
                <div>
                  <strong>Emergency Stop</strong>
                  <div className="item-sub">
                    Immediately cancels all active agent turns, running workflows, and open Rust PTYs.
                  </div>
                </div>
                <button type="button" className="btn-danger btn-xs" onClick={props.onEmergencyStop}>
                  <IconStop size={11} />
                  Emergency Stop All
                </button>
              </div>
            </div>
          </div>
        ) : category === 'nodes' ? (
          <div className="studio-stack-list">
            <div className="studio-card">
              <div className="item-row">
                <strong>Pair Remote Worker or Companion Node</strong>
                <button
                  type="button"
                  className="icon-btn"
                  title="Refresh paired nodes"
                  onClick={() => void refreshSettingsData()}
                >
                  <IconRefresh size={12} />
                </button>
              </div>
              <div className="swarm-config-row">
                <input
                  aria-label="Pairing label"
                  placeholder="Optional device label (e.g. Build Box)"
                  value={pairingLabel}
                  onChange={(e) => setPairingLabel(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="btn-cta btn-xs"
                  disabled={!props.api}
                  onClick={() => {
                    if (!props.api) return;
                    const label = pairingLabel.trim();
                    void props.api
                      .createPairingToken(300, label.length > 0 ? label : undefined)
                      .then((issued) => {
                        setPairingToken(issued);
                        setPairingLabel('');
                      })
                      .catch((err: unknown) =>
                        props.onError(err instanceof Error ? err.message : String(err)),
                      );
                  }}
                >
                  Generate Pairing Code
                </button>
              </div>
              {pairingToken ? (
                <div className="studio-card" style={{ background: 'var(--bg-canvas)' }}>
                  <div className="item-row">
                    <span className="item-sub">Single-use pairing token (expires {pairingToken.expiresAt}):</span>
                    <button
                      type="button"
                      className="btn-ghost btn-xs"
                      onClick={() => void navigator.clipboard?.writeText(pairingToken.pairingToken)}
                    >
                      <IconCopy size={11} />
                      Copy
                    </button>
                  </div>
                  <code className="mono">{pairingToken.pairingToken}</code>
                </div>
              ) : null}
            </div>

            {nodes.length === 0 ? (
              <div className="empty-state">No remote companion or worker nodes paired yet.</div>
            ) : (
              nodes.map((node) => (
                <div key={node.id} className="studio-card">
                  <div className="item-row">
                    <div className="header-actions">
                      <span
                        className={`status-pill ${
                          node.status === 'active' ? 'status-running' : 'status-failed'
                        }`}
                      >
                        {node.status}
                      </span>
                      <strong>{node.name}</strong>
                      <span className="status-pill">{node.role}</span>
                    </div>
                    {node.status === 'active' ? (
                      <button
                        type="button"
                        className="btn-danger btn-xs"
                        disabled={!props.api}
                        onClick={() => {
                          if (!props.api) return;
                          void props.api
                            .revokePairedNode(node.id)
                            .then((revoked) =>
                              setNodes((prev) =>
                                prev.map((item) => (item.id === revoked.id ? revoked : item)),
                              ),
                            )
                            .catch((err: unknown) =>
                              props.onError(err instanceof Error ? err.message : String(err)),
                            );
                        }}
                      >
                        Revoke
                      </button>
                    ) : null}
                  </div>
                  <div className="item-sub mono">
                    {node.platform} · lastSeen: {node.lastSeenAt}
                  </div>
                  {node.capabilities.length > 0 ? (
                    <div className="mcp-tool-chips">
                      {node.capabilities.map((cap) => (
                        <span key={cap} className="tool-chip mono">
                          {cap}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </div>
        ) : category === 'telemetry' ? (
          <div className="studio-stack-list">
            <div className="studio-card">
              <div className="item-row">
                <div className="header-actions">
                  <span
                    className={`status-pill ${
                      telemetry?.enabled ? 'status-running' : 'status-ok'
                    }`}
                  >
                    {telemetry?.enabled ? 'OPTED IN' : 'OFF (DEFAULT)'}
                  </span>
                  <strong>Local-First Privacy &amp; Telemetry</strong>
                </div>
                <div className="header-actions">
                  <button
                    type="button"
                    className="btn-cta btn-xs"
                    disabled={!props.api}
                    onClick={() => {
                      if (!props.api) return;
                      const nextEnabled = !(telemetry?.enabled ?? false);
                      void props.api
                        .updateTelemetryPreferences({ enabled: nextEnabled })
                        .then(setTelemetry)
                        .catch((err: unknown) =>
                          props.onError(err instanceof Error ? err.message : String(err)),
                        );
                    }}
                  >
                    {telemetry?.enabled ? 'Disable Telemetry' : 'Enable Opt-In Telemetry'}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    disabled={!props.api || !telemetry?.enabled}
                    onClick={() => {
                      if (!props.api || !telemetry) return;
                      void props.api
                        .updateTelemetryPreferences({
                          crashReports: !telemetry.crashReports,
                        })
                        .then(setTelemetry)
                        .catch((err: unknown) =>
                          props.onError(err instanceof Error ? err.message : String(err)),
                        );
                    }}
                  >
                    Crash Reports: {telemetry?.crashReports ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
              <div className="event-body">
                Zero telemetry by default. Network telemetry stays completely off unless you explicitly opt in.
              </div>
              {telemetry?.updatedAt ? (
                <div className="item-sub mono">Updated: {telemetry.updatedAt}</div>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="studio-stack-list">
            <div className="studio-card">
              <div className="item-row">
                <div>
                  <strong>Redacted Diagnostics Bundle</strong>
                  <div className="item-sub">
                    Captures schema version, migration history, OS sandbox status, agent health, and redacted audit events.
                  </div>
                </div>
                <div className="header-actions">
                  {diagBundle ? (
                    <button
                      type="button"
                      className="btn-ghost btn-xs"
                      onClick={() => setShowRawDiag((prev) => !prev)}
                    >
                      {showRawDiag ? 'Hide JSON' : 'Show JSON'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn-cta btn-xs"
                    disabled={!props.api}
                    onClick={() => {
                      if (!props.api) return;
                      void props.api
                        .getDiagnosticsBundle()
                        .then(setDiagBundle)
                        .catch((err: unknown) =>
                          props.onError(err instanceof Error ? err.message : String(err)),
                        );
                    }}
                  >
                    Generate Redacted Diagnostics
                  </button>
                </div>
              </div>
            </div>

            {diagBundle ? (
              <>
                <div className="kpi-grid">
                  <div className="kpi-card">
                    <span className="section-label">APP VERSION</span>
                    <strong className="mono">{diagBundle.appVersion}</strong>
                    <span className="item-sub mono">pid {diagBundle.runtime.pid}</span>
                  </div>
                  <div className="kpi-card">
                    <span className="section-label">RUNTIME</span>
                    <strong className="mono">{diagBundle.runtime.nodeVersion}</strong>
                    <span className="item-sub mono">
                      {diagBundle.runtime.platform}/{diagBundle.runtime.arch}
                    </span>
                  </div>
                  <div className="kpi-card">
                    <span className="section-label">SQLITE SCHEMA</span>
                    <strong className="mono">v{diagBundle.storage.schemaVersion}</strong>
                    <span className="item-sub mono">
                      {diagBundle.storage.counts.projects} proj · {diagBundle.storage.counts.sessions} sess
                    </span>
                  </div>
                  <div className="kpi-card">
                    <span className="section-label">SANDBOX</span>
                    <strong className="mono">{diagBundle.sandbox.engine}</strong>
                    <span className="item-sub mono">redacted={String(diagBundle.redacted)}</span>
                  </div>
                </div>

                {showRawDiag ? (
                  <div className="studio-card">
                    <div className="item-row">
                      <span className="section-label">RAW DIAGNOSTICS BUNDLE</span>
                      <button
                        type="button"
                        className="btn-ghost btn-xs"
                        onClick={() =>
                          void navigator.clipboard?.writeText(JSON.stringify(diagBundle, null, 2))
                        }
                      >
                        <IconCopy size={11} />
                        Copy JSON
                      </button>
                    </div>
                    <pre className="tool-payload-pre">{JSON.stringify(diagBundle, null, 2)}</pre>
                  </div>
                ) : null}

                <div className="studio-card">
                  <strong>Recent Redacted Audit Entries ({diagBundle.recentAuditEntries.length})</strong>
                  {diagBundle.recentAuditEntries.length === 0 ? (
                    <div className="item-sub">No recent audit entries recorded.</div>
                  ) : (
                    <div className="audit-table-wrap">
                      <table className="audit-table">
                        <thead>
                          <tr>
                            <th>Action</th>
                            <th>Actor</th>
                            <th>Target</th>
                            <th>Decision</th>
                          </tr>
                        </thead>
                        <tbody>
                          {diagBundle.recentAuditEntries.slice(0, 15).map((entry) => (
                            <tr key={entry.id}>
                              <td className="mono">{entry.action}</td>
                              <td className="mono">{entry.actor}</td>
                              <td className="mono">{entry.target}</td>
                              <td className="mono">{entry.decision}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
