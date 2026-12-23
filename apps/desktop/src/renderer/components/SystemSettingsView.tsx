import React, { useEffect, useState } from 'react';
import type {
  AgentDescriptor,
  AgentUsageWindow,
  DiagnosticsBundle,
  FailoverConfig,
  FailoverMode,
  FailoverStatusResponse,
  FailoverStep,
  GlobalUsageSummaryResponse,
  OsSandboxCapabilities,
  PairedNode,
  PairingTokenResponse,
  Project,
  ProjectConfigResponse,
  ProjectScript,
  SubscriptionAccountProfile,
  TelemetryPreferences,
  VaultStatus,
} from '@sapcode/contracts';
import type { CoreApiClient, ExternalIdeKind } from '../api.js';
import {
  AgentMarkBadge,
  IconActivity,
  IconArrowUp,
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
  IconWorkflow,
} from './Icons.js';

interface SystemSettingsViewProps {
  readonly api: CoreApiClient | null;
  readonly project: Project | null;
  readonly agents?: readonly AgentDescriptor[];
  readonly subscriptionAccounts?: readonly SubscriptionAccountProfile[];
  readonly projectConfig?: ProjectConfigResponse | null;
  readonly onProjectConfigSaved?: (cfg: ProjectConfigResponse) => void;
  readonly onRunProjectScript?: (script: ProjectScript) => Promise<void>;
  readonly onFailoverChanged?: (status: FailoverStatusResponse) => void;
  readonly theme: 'dark' | 'light';
  readonly onToggleTheme: () => void;
  readonly onEmergencyStop: () => void;
  readonly onError: (msg: string) => void;
}

type SettingsCategory =
  | 'general'
  | 'repo'
  | 'usage'
  | 'failover'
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

  const [failoverStatus, setFailoverStatus] = useState<FailoverStatusResponse | null>(null);
  const [failoverDraft, setFailoverDraft] = useState<FailoverConfig>({
    enabled: false,
    mode: 'auto_continue',
    maxHopsPerTurn: 3,
    cooldownMinutes: 15,
    persistRuntimeOnSwitch: true,
    triggers: {
      onRateLimit: true,
      onOverloaded: true,
      onAuthError: false,
      preEmptiveQuotaPercent: 0,
    },
    chain: [],
  });
  const [newFoRuntime, setNewFoRuntime] = useState('codex');
  const [newFoModel, setNewFoModel] = useState('');
  const [newFoAccountId, setNewFoAccountId] = useState('');
  const [savingFailover, setSavingFailover] = useState(false);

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
      const [caps, nodeList, tel, vault, usage, foStatus] = await Promise.all([
        props.api.getSandboxCapabilities(),
        props.api.listPairedNodes(),
        props.api.getTelemetryPreferences(),
        props.api.getVaultStatus(),
        props.api.getGlobalUsageSummary().catch(() => null),
        props.api.getFailoverStatus().catch(() => null),
      ]);
      setSandboxCaps(caps);
      setNodes(nodeList);
      setTelemetry(tel);
      setVaultStatus(vault);
      setUsageSummary(usage);
      if (foStatus) {
        setFailoverStatus(foStatus);
        setFailoverDraft(foStatus.config);
        props.onFailoverChanged?.(foStatus);
      }
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSaveFailover(overrideDraft?: FailoverConfig): Promise<void> {
    if (!props.api) return;
    setSavingFailover(true);
    try {
      const updated = await props.api.saveFailoverConfig(overrideDraft ?? failoverDraft);
      setFailoverStatus(updated);
      setFailoverDraft(updated.config);
      props.onFailoverChanged?.(updated);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingFailover(false);
    }
  }

  function handleAutoFillFailoverChain(): void {
    const readyRuntimes = (props.agents ?? [])
      .filter((a) => a.health.status === 'ready')
      .map((a) => a.runtimeId);
    const source = readyRuntimes.length > 0 ? readyRuntimes : ['antigravity', 'codex', 'claude'];
    const steps: FailoverStep[] = source.map((rt) => ({
      runtimeId: rt,
      enabled: true,
    }));
    setFailoverDraft((prev) => ({ ...prev, chain: steps }));
  }

  function moveFailoverStep(index: number, delta: -1 | 1): void {
    setFailoverDraft((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.chain.length) return prev;
      const next = [...prev.chain];
      const [moved] = next.splice(index, 1);
      if (!moved) return prev;
      next.splice(target, 0, moved);
      return { ...prev, chain: next };
    });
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
          className={`settings-nav-btn ${category === 'failover' ? 'active' : ''}`}
          onClick={() => setCategory('failover')}
        >
          <IconWorkflow size={13} />
          <span>Auto-Failover</span>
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
                        className={`status-pill ${repoCfgExists ? 'status-ok' : 'status-queued'}`}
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

            <div className="usage-mid-split">
              <div className="studio-card stack-form">
                <div className="item-row" style={{ alignItems: 'flex-start', gap: '8px' }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <strong>Subscription &amp; Runtime Quotas</strong>
                    <div className="item-sub" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      Live usage windows (AGY, Codex, Claude).
                    </div>
                  </div>
                  <div className="header-actions" style={{ flexShrink: 0, gap: '4px' }}>
                    <button
                      type="button"
                      className="btn-ghost btn-xs"
                      style={{ whiteSpace: 'nowrap' }}
                      disabled={!props.api || probingQuotas}
                      onClick={() => void handleRefreshQuotas()}
                    >
                      <IconRefresh size={11} />
                      <span>{probingQuotas ? 'Probing…' : 'Refresh'}</span>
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
                  <div className="usage-quota-empty">
                    {(usageSummary?.byRuntime ?? []).slice(0, 4).map((rt) => {
                      const totalTok = rt.inputTokens + rt.outputTokens;
                      const grandTok = Math.max(
                        1,
                        (usageSummary?.totalInputTokens ?? 0) + (usageSummary?.totalOutputTokens ?? 0),
                      );
                      const pct = Math.min(100, Math.round((totalTok / grandTok) * 100));
                      return (
                        <div key={rt.runtimeId} className="q-row-v4">
                          <div className="item-row">
                            <span className="agent-mark-inline">
                              <AgentMarkBadge runtimeId={rt.runtimeId} size={18} />
                              <span className="mono" style={{ fontSize: '12px', fontWeight: 500 }}>
                                {rt.runtimeId}
                              </span>
                            </span>
                            <span className="mono muted" style={{ fontSize: '11px' }}>
                              {pct}% share · {totalTok.toLocaleString()} tok
                            </span>
                          </div>
                          <div className="usage-bar-track">
                            <div
                              className={`usage-bar-fill ${pct >= 60 ? 'brand' : ''}`}
                              style={{ width: `${Math.max(4, pct)}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                    {(usageSummary?.byRuntime.length ?? 0) === 0 ? (
                      <div className="item-sub">
                        Click &ldquo;Refresh Live Quotas&rdquo; to query ready subscription CLIs.
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="studio-stack-list">
                    {Object.entries(liveQuotas).map(([rtId, windows]) => (
                      <div key={rtId} className="q-row-v4">
                        <div className="item-row">
                          <span className="agent-mark-inline">
                            <AgentMarkBadge runtimeId={rtId} size={18} />
                            <strong className="mono" style={{ fontSize: '12px' }}>{rtId}</strong>
                          </span>
                          <div className="header-actions">
                            {windows.length === 0 ? (
                              <span className="item-sub mono">no usage window reported</span>
                            ) : (
                              windows.map((w) => (
                                <span key={w.id} className="mono muted" style={{ fontSize: '11px' }}>
                                  {w.label}: {Math.max(0, Math.round(100 - w.usedPercent))}% left
                                  {w.resetsAt ? ` (${w.resetsAt})` : ''}
                                </span>
                              ))
                            )}
                          </div>
                        </div>
                        {windows[0] ? (
                          <div className="usage-bar-track">
                            <div
                              className={`usage-bar-fill ${windows[0].usedPercent >= 80 ? 'warn' : 'brand'}`}
                              style={{ width: `${Math.max(2, Math.min(100, windows[0].usedPercent))}%` }}
                            />
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="studio-card stack-form">
                <div className="item-row">
                  <strong>Token Distribution Sparkline</strong>
                  <span className="item-sub mono">Local SQLite</span>
                </div>
                {(() => {
                  const rows = usageSummary?.byRuntime ?? [];
                  const maxVal = Math.max(
                    1,
                    ...rows.map((r) => r.inputTokens + r.outputTokens),
                  );
                  const pts =
                    rows.length === 0
                      ? [0, 0, 0, 0, 0, 0]
                      : rows.length === 1
                        ? [0, rows[0]!.inputTokens, rows[0]!.outputTokens, rows[0]!.inputTokens + rows[0]!.outputTokens]
                        : rows.flatMap((r) => [r.inputTokens, r.inputTokens + r.outputTokens]);
                  const localMax = Math.max(1, ...pts);
                  const w = 320;
                  const h = 110;
                  const step = pts.length > 1 ? w / (pts.length - 1) : w;
                  const pathD = pts
                    .map((v, i) => {
                      const x = Math.round(i * step);
                      const y = Math.round(h - 10 - (v / localMax) * (h - 24));
                      return `${i === 0 ? 'M' : 'L'}${x},${y}`;
                    })
                    .join(' ');
                  const areaD = `${pathD} L${w},${h} L0,${h} Z`;
                  return (
                    <div className="usage-spark-wrap">
                      <svg
                        viewBox={`0 0 ${w} ${h}`}
                        className="usage-spark-svg"
                        preserveAspectRatio="none"
                        aria-label="Token usage sparkline"
                      >
                        <line x1="0" y1={h - 10} x2={w} y2={h - 10} stroke="var(--line-hairline)" strokeWidth="1" />
                        <line x1="0" y1={Math.round(h / 2)} x2={w} y2={Math.round(h / 2)} stroke="var(--line-hairline)" strokeDasharray="3 3" strokeWidth="1" />
                        <path d={areaD} fill="var(--brand)" opacity="0.08" />
                        <path d={pathD} fill="none" stroke="var(--brand)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                      <div className="item-row mono muted" style={{ fontSize: '10.5px', paddingTop: '6px', borderTop: '1px solid var(--line-hairline)' }}>
                        <span>{rows.length} active runtime{rows.length === 1 ? '' : 's'}</span>
                        <span>peak {maxVal.toLocaleString()} tok</span>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>

            <div className="studio-card stack-form">
              <div className="item-row">
                <strong>Usage by Runtime</strong>
                <span className="item-sub mono">SQLite ledger · tabular metrics</span>
              </div>
              {!usageSummary || usageSummary.byRuntime.length === 0 ? (
                <div className="item-sub">No runtime turns recorded in SQLite yet.</div>
              ) : (
                <table className="kbd-table">
                  <thead>
                    <tr>
                      <th>Runtime</th>
                      <th style={{ textAlign: 'right' }}>Sessions</th>
                      <th style={{ textAlign: 'right' }}>Turns</th>
                      <th style={{ textAlign: 'right' }}>Input Tokens</th>
                      <th style={{ textAlign: 'right' }}>Output Tokens</th>
                      <th style={{ textAlign: 'right' }}>Avg Latency</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usageSummary.byRuntime.map((rt) => {
                      const totalTok = rt.inputTokens + rt.outputTokens;
                      const grandTok = Math.max(
                        1,
                        (usageSummary.totalInputTokens ?? 0) + (usageSummary.totalOutputTokens ?? 0),
                      );
                      const pct = Math.min(100, Math.round((totalTok / grandTok) * 100));
                      return (
                        <tr key={rt.runtimeId}>
                          <td>
                            <div className="header-actions" style={{ gap: '8px', flexWrap: 'nowrap' }}>
                              <AgentMarkBadge runtimeId={rt.runtimeId} size={18} />
                              <div style={{ minWidth: '100px', flex: 1 }}>
                                <div className="mono" style={{ whiteSpace: 'nowrap' }}>
                                  {rt.runtimeId}
                                </div>
                                <div className="usage-bar-track">
                                  <div
                                    className={`usage-bar-fill ${pct >= 60 ? 'brand' : ''}`}
                                    style={{ width: `${Math.max(2, pct)}%` }}
                                  />
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="mono" style={{ textAlign: 'right' }}>{rt.sessions}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>{rt.turns}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>{rt.inputTokens.toLocaleString()}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>{rt.outputTokens.toLocaleString()}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>{rt.avgLatencyMs}ms</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div className="studio-card stack-form">
              <div className="item-row">
                <strong>Usage by Project</strong>
                <span className="item-sub mono">Workspace totals</span>
              </div>
              {!usageSummary || usageSummary.byProject.length === 0 ? (
                <div className="item-sub">No project sessions recorded yet.</div>
              ) : (
                <table className="kbd-table">
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th style={{ textAlign: 'right' }}>Sessions</th>
                      <th style={{ textAlign: 'right' }}>Turns</th>
                      <th style={{ textAlign: 'right' }}>Input Tokens</th>
                      <th style={{ textAlign: 'right' }}>Output Tokens</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usageSummary.byProject.map((pr) => (
                      <tr key={pr.projectId}>
                        <td style={{ fontWeight: 500 }}>{pr.projectName}</td>
                        <td className="mono" style={{ textAlign: 'right' }}>{pr.sessions}</td>
                        <td className="mono" style={{ textAlign: 'right' }}>{pr.turns}</td>
                        <td className="mono" style={{ textAlign: 'right' }}>{pr.inputTokens.toLocaleString()}</td>
                        <td className="mono" style={{ textAlign: 'right' }}>{pr.outputTokens.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        ) : category === 'failover' ? (
          <div className="studio-stack-list">
            <div className="studio-card stack-form">
              <div className="item-row">
                <div>
                  <strong>Smart AI Auto-Failover Chain</strong>
                  <div className="item-sub">
                    Automatically switch to fallback models, providers, or subscription accounts when rate-limited or quota-exhausted.
                  </div>
                </div>
                <div className="header-actions">
                  <span
                    className={`status-pill ${failoverDraft.enabled ? 'status-ok' : 'status-queued'}`}
                  >
                    {failoverDraft.enabled ? 'ACTIVE' : 'OFF'}
                  </span>
                  <button
                    type="button"
                    className="btn-cta btn-xs"
                    disabled={!props.api || savingFailover}
                    onClick={() => void handleSaveFailover()}
                  >
                    {savingFailover ? 'Saving…' : 'Save Failover Rules'}
                  </button>
                </div>
              </div>

              <div className="swarm-config-row">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={failoverDraft.enabled}
                    onChange={(e) =>
                      setFailoverDraft((prev) => ({ ...prev, enabled: e.target.checked }))
                    }
                  />
                  <span>Enable Auto-Failover</span>
                </label>

                <label className="wf-field">
                  <span>Switch Mode</span>
                  <select
                    aria-label="Failover switch mode"
                    value={failoverDraft.mode}
                    onChange={(e) =>
                      setFailoverDraft((prev) => ({
                        ...prev,
                        mode: e.target.value as FailoverMode,
                      }))
                    }
                  >
                    <option value="auto_continue">Auto-Continue (Seamless)</option>
                    <option value="confirm_first">Confirm First (1-Click)</option>
                  </select>
                </label>

                <label className="wf-field">
                  <span>Max Hops / Turn</span>
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={failoverDraft.maxHopsPerTurn}
                    onChange={(e) =>
                      setFailoverDraft((prev) => ({
                        ...prev,
                        maxHopsPerTurn: Math.min(5, Math.max(1, Number(e.target.value) || 3)),
                      }))
                    }
                  />
                </label>

                <label className="wf-field">
                  <span>Cooldown (min)</span>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    value={failoverDraft.cooldownMinutes}
                    onChange={(e) =>
                      setFailoverDraft((prev) => ({
                        ...prev,
                        cooldownMinutes: Math.min(120, Math.max(1, Number(e.target.value) || 15)),
                      }))
                    }
                  />
                </label>
              </div>

              <div className="swarm-config-row">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={failoverDraft.triggers.onRateLimit}
                    onChange={(e) =>
                      setFailoverDraft((prev) => ({
                        ...prev,
                        triggers: { ...prev.triggers, onRateLimit: e.target.checked },
                      }))
                    }
                  />
                  <span>429 / Quota Exhausted</span>
                </label>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={failoverDraft.triggers.onOverloaded}
                    onChange={(e) =>
                      setFailoverDraft((prev) => ({
                        ...prev,
                        triggers: { ...prev.triggers, onOverloaded: e.target.checked },
                      }))
                    }
                  />
                  <span>503 / 529 Overloaded</span>
                </label>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={failoverDraft.triggers.onAuthError}
                    onChange={(e) =>
                      setFailoverDraft((prev) => ({
                        ...prev,
                        triggers: { ...prev.triggers, onAuthError: e.target.checked },
                      }))
                    }
                  />
                  <span>Auth Expired</span>
                </label>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={failoverDraft.persistRuntimeOnSwitch}
                    onChange={(e) =>
                      setFailoverDraft((prev) => ({
                        ...prev,
                        persistRuntimeOnSwitch: e.target.checked,
                      }))
                    }
                  />
                  <span>Persist New Runtime on Thread</span>
                </label>
                <label className="wf-field" style={{ maxWidth: '170px' }}>
                  <span>Pre-emptive Quota % (0=off)</span>
                  <input
                    type="number"
                    min={0}
                    max={50}
                    value={failoverDraft.triggers.preEmptiveQuotaPercent}
                    onChange={(e) =>
                      setFailoverDraft((prev) => ({
                        ...prev,
                        triggers: {
                          ...prev.triggers,
                          preEmptiveQuotaPercent: Math.min(
                            50,
                            Math.max(0, Number(e.target.value) || 0),
                          ),
                        },
                      }))
                    }
                  />
                </label>
              </div>
            </div>

            <div className="studio-card stack-form">
              <div className="item-row">
                <div>
                  <strong>Ordered Fallback Chain ({failoverDraft.chain.length})</strong>
                  <div className="item-sub">
                    SapCode tries candidates top-to-bottom whenever the active AI hits a trigger or cooldown.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  onClick={handleAutoFillFailoverChain}
                >
                  Auto-Fill Ready Runtimes
                </button>
              </div>

              <div className="swarm-config-row">
                <select
                  aria-label="Fallback runtime"
                  value={newFoRuntime}
                  onChange={(e) => {
                    setNewFoRuntime(e.target.value);
                    setNewFoAccountId('');
                  }}
                >
                  {(props.agents ?? []).length === 0 ? (
                    <>
                      <option value="antigravity">antigravity</option>
                      <option value="codex">codex</option>
                      <option value="claude">claude</option>
                    </>
                  ) : (
                    (props.agents ?? []).map((ag) => (
                      <option key={ag.runtimeId} value={ag.runtimeId}>
                        {ag.runtimeId} ({ag.health.status})
                      </option>
                    ))
                  )}
                </select>
                <input
                  aria-label="Fallback model override"
                  className="mono"
                  placeholder="Optional model (blank = default)"
                  value={newFoModel}
                  onChange={(e) => setNewFoModel(e.target.value)}
                  style={{ flex: 1 }}
                />
                {(props.subscriptionAccounts ?? []).some((a) => a.provider === newFoRuntime) ? (
                  <select
                    aria-label="Fallback account profile"
                    value={newFoAccountId}
                    onChange={(e) => setNewFoAccountId(e.target.value)}
                  >
                    <option value="">Account: Host / Active</option>
                    {(props.subscriptionAccounts ?? [])
                      .filter((a) => a.provider === newFoRuntime)
                      .map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          Account: {acc.label}
                        </option>
                      ))}
                  </select>
                ) : null}
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  onClick={() => {
                    const step: FailoverStep = {
                      runtimeId: newFoRuntime,
                      ...(newFoModel.trim() ? { model: newFoModel.trim() } : {}),
                      ...(newFoAccountId ? { accountId: newFoAccountId } : {}),
                      enabled: true,
                    };
                    setFailoverDraft((prev) => ({ ...prev, chain: [...prev.chain, step] }));
                    setNewFoModel('');
                    setNewFoAccountId('');
                  }}
                >
                  <IconPlus size={11} />
                  <span>Add Step</span>
                </button>
              </div>

              {failoverDraft.chain.length === 0 ? (
                <div className="item-sub">
                  No fallback steps configured yet. Add steps above or click &ldquo;Auto-Fill Ready Runtimes&rdquo;.
                </div>
              ) : (
                <div className="studio-stack-list">
                  {failoverDraft.chain.map((step, idx) => {
                    const key = step.accountId
                      ? `${step.runtimeId}::${step.accountId}`
                      : step.runtimeId;
                    const cooldown = failoverStatus?.cooldowns.find((c) => c.key === key);
                    const accLabel = step.accountId
                      ? props.subscriptionAccounts?.find((a) => a.id === step.accountId)?.label ??
                        step.accountId
                      : undefined;
                    return (
                      <div key={`${key}:${idx}`} className="failover-step-row">
                        <div className="header-actions">
                          <span className="tool-chip mono">#{idx + 1}</span>
                          <AgentMarkBadge runtimeId={step.runtimeId} size={18} />
                          <strong>{step.runtimeId}</strong>
                          {step.model ? <span className="tool-chip mono">{step.model}</span> : null}
                          {accLabel ? <span className="tool-chip mono">{accLabel}</span> : null}
                          <span
                            className={`status-pill ${cooldown ? 'status-failed' : step.enabled ? 'status-ok' : 'status-queued'}`}
                          >
                            {cooldown
                              ? `COOLDOWN ${Math.ceil(cooldown.remainingSeconds / 60)}m`
                              : step.enabled
                                ? 'READY'
                                : 'PAUSED'}
                          </span>
                        </div>
                        <div className="header-actions">
                          <button
                            type="button"
                            className="icon-btn"
                            title="Move up"
                            disabled={idx === 0}
                            onClick={() => moveFailoverStep(idx, -1)}
                          >
                            <IconArrowUp size={11} />
                          </button>
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            onClick={() =>
                              setFailoverDraft((prev) => ({
                                ...prev,
                                chain: prev.chain.map((it, i) =>
                                  i === idx ? { ...it, enabled: !it.enabled } : it,
                                ),
                              }))
                            }
                          >
                            {step.enabled ? 'Pause' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            title="Remove step"
                            onClick={() =>
                              setFailoverDraft((prev) => ({
                                ...prev,
                                chain: prev.chain.filter((_, i) => i !== idx),
                              }))
                            }
                          >
                            <IconTrash size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="studio-card stack-form">
              <div className="item-row">
                <strong>Active Cooldowns ({failoverStatus?.cooldowns.length ?? 0})</strong>
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  disabled={!props.api || (failoverStatus?.cooldowns.length ?? 0) === 0}
                  onClick={() => {
                    if (!props.api) return;
                    void props.api
                      .resetFailoverCooldowns()
                      .then((updated) => {
                        setFailoverStatus(updated);
                        props.onFailoverChanged?.(updated);
                      })
                      .catch((err: unknown) =>
                        props.onError(err instanceof Error ? err.message : String(err)),
                      );
                  }}
                >
                  <IconRefresh size={11} />
                  <span>Reset All Cooldowns</span>
                </button>
              </div>
              {!failoverStatus || failoverStatus.cooldowns.length === 0 ? (
                <div className="item-sub">No providers are currently cooling down.</div>
              ) : (
                <div className="studio-stack-list">
                  {failoverStatus.cooldowns.map((cd) => (
                    <div key={cd.key} className="item-row">
                      <span className="mono item-sub">
                        {cd.key} · {cd.reason} · {cd.remainingSeconds}s left
                      </span>
                      <button
                        type="button"
                        className="btn-secondary btn-xs"
                        onClick={() => {
                          if (!props.api) return;
                          void props.api
                            .resetFailoverCooldowns(cd.key)
                            .then((updated) => {
                              setFailoverStatus(updated);
                              props.onFailoverChanged?.(updated);
                            })
                            .catch((err: unknown) =>
                              props.onError(err instanceof Error ? err.message : String(err)),
                            );
                        }}
                      >
                        Clear
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="studio-card stack-form">
              <strong>Recent Failover History ({failoverStatus?.history.length ?? 0})</strong>
              {!failoverStatus || failoverStatus.history.length === 0 ? (
                <div className="item-sub">No automatic model switches triggered yet.</div>
              ) : (
                <div className="studio-stack-list">
                  {failoverStatus.history.slice(0, 10).map((h) => (
                    <div key={h.id} className="item-row">
                      <span className="mono item-sub">
                        {h.fromRuntimeId}
                        {h.fromAccountId ? ` (${h.fromAccountId})` : ''} → {h.toRuntimeId}
                        {h.toModel ? `/${h.toModel}` : ''}
                        {h.toAccountId ? ` (${h.toAccountId})` : ''} · {h.reason}
                      </span>
                      <span className="tool-chip mono">{h.mode}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : category === 'sandbox' ? (
          <div className="studio-stack-list">
            <div className="studio-card">
              <div className="item-row">
                <div className="header-actions">
                  <span
                    className={`status-pill ${sandboxCaps?.supported ? 'status-ok' : 'status-awaiting_approval'}`}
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
                  className={`status-pill ${vaultStatus?.available ? 'status-ok' : 'status-failed'}`}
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
                          node.status === 'active' ? 'status-ok' : 'status-failed'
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
