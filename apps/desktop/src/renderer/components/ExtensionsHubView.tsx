import React, { useEffect, useState } from 'react';
import type {
  AgentDescriptor,
  AgentModelOption,
  AgentUsageWindow,
  CustomAcpProviderConfig,
  McpHealthResult,
  McpServer,
  McpTransport,
  NativeProviderConfig,
  NativeProviderKind,
  Project,
  SkillEntry,
  SubscriptionAccountProfile,
  SubscriptionProviderKind,
  VaultStatus,
} from '@sapcode/contracts';
import type { CoreApiClient } from '../api.js';
import {
  AgentMarkBadge,
  IconBlocks,
  IconPlus,
  IconPuzzle,
  IconRefresh,
  IconServer,
  IconTrash,
} from './Icons.js';

interface ExtensionsHubViewProps {
  readonly api: CoreApiClient | null;
  readonly project: Project | null;
  readonly agents: readonly AgentDescriptor[];
  readonly onAgentsChanged?: () => void;
  readonly onStartProviderLogin?: (runtimeId: string) => Promise<void>;
  readonly onError: (msg: string) => void;
}

const NATIVE_PROVIDER_PRESETS: ReadonlyArray<{
  readonly label: string;
  readonly id: string;
  readonly displayName: string;
  readonly kind: NativeProviderKind;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly apiKeyRef: string;
}> = [
  {
    label: 'Ollama Local',
    id: 'ollama-local',
    displayName: 'Ollama Local',
    kind: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5-coder:7b',
    apiKeyRef: '',
  },
  {
    label: 'vLLM / LM Studio',
    id: 'local-openai',
    displayName: 'Local OpenAI Server',
    kind: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: 'local-model',
    apiKeyRef: '',
  },
  {
    label: 'OpenAI API',
    id: 'openai',
    displayName: 'OpenAI Direct API',
    kind: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    apiKeyRef: 'vault:openai_api_key',
  },
  {
    label: 'Anthropic API',
    id: 'anthropic',
    displayName: 'Anthropic Direct API',
    kind: 'anthropic-api',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-20250514',
    apiKeyRef: 'vault:anthropic_api_key',
  },
];

const CUSTOM_ACP_PRESETS: ReadonlyArray<{
  readonly label: string;
  readonly id: string;
  readonly displayName: string;
  readonly command: string;
  readonly argsText: string;
  readonly loginText: string;
}> = [
  {
    label: 'Grok ACP',
    id: 'grok-acp',
    displayName: 'xAI Grok CLI (ACP)',
    command: 'grok',
    argsText: 'agent stdio',
    loginText: 'grok auth login',
  },
  {
    label: 'Qwen Code',
    id: 'qwen-acp',
    displayName: 'Qwen Code (ACP)',
    command: 'qwen',
    argsText: '--acp',
    loginText: 'qwen',
  },
  {
    label: 'Goose ACP',
    id: 'goose-acp',
    displayName: 'Goose Agent (ACP)',
    command: 'goose',
    argsText: 'acp',
    loginText: 'goose configure',
  },
  {
    label: 'Cline ACP',
    id: 'cline-acp',
    displayName: 'Cline CLI (ACP)',
    command: 'cline',
    argsText: '--acp',
    loginText: 'cline auth',
  },
];

function parseVaultEnvRefs(raw: string): {
  readonly ok: true;
  readonly refs: Record<string, string>;
} | {
  readonly ok: false;
  readonly error: string;
} {
  const refs: Record<string, string> = {};
  const entries = raw
    .split(/[\n,]/u)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const entry of entries) {
    const eq = entry.indexOf('=');
    if (eq <= 0) {
      return { ok: false, error: `Invalid envRef "${entry}". Use KEY=vault:secret_name format.` };
    }
    const key = entry.slice(0, eq).trim();
    const val = entry.slice(eq + 1).trim();
    if (!/^vault:[a-zA-Z0-9._-]+$/u.test(val)) {
      return {
        ok: false,
        error: `Credential value for "${key}" must use vault:<key> format — raw secrets are never stored in config.`,
      };
    }
    refs[key] = val;
  }
  return { ok: true, refs };
}

export function ExtensionsHubView(props: ExtensionsHubViewProps): React.ReactElement {
  const [tab, setTab] = useState<'mcp' | 'skills' | 'runtimes'>('mcp');
  const [mcpServers, setMcpServers] = useState<McpServer[]>([]);
  const [mcpProbeMap, setMcpProbeMap] = useState<Record<string, McpHealthResult>>({});
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [nativeProviders, setNativeProviders] = useState<NativeProviderConfig[]>([]);
  const [fetchedModels, setFetchedModels] = useState<Record<string, string[]>>({});
  const [fetchingModelsId, setFetchingModelsId] = useState<string | null>(null);
  const [customAcpProviders, setCustomAcpProviders] = useState<CustomAcpProviderConfig[]>([]);
  const [runtimeModels, setRuntimeModels] = useState<Record<string, AgentModelOption[]>>({});
  const [fetchingRuntimeModelsId, setFetchingRuntimeModelsId] = useState<string | null>(null);
  const [runtimeUsage, setRuntimeUsage] = useState<Record<string, AgentUsageWindow[]>>({});
  const [fetchingUsageId, setFetchingUsageId] = useState<string | null>(null);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);
  const [subscriptionAccounts, setSubscriptionAccounts] = useState<SubscriptionAccountProfile[]>([]);

  const [accId, setAccId] = useState('');
  const [accProvider, setAccProvider] = useState<SubscriptionProviderKind>('antigravity');
  const [accLabel, setAccLabel] = useState('');
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);

  const [acpId, setAcpId] = useState('');
  const [acpName, setAcpName] = useState('');
  const [acpCmd, setAcpCmd] = useState('');
  const [acpArgsText, setAcpArgsText] = useState('acp');
  const [acpLoginText, setAcpLoginText] = useState('');

  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<McpTransport>('stdio');
  const [mcpCmd, setMcpCmd] = useState('');
  const [mcpArgsText, setMcpArgsText] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpAllowedText, setMcpAllowedText] = useState('');
  const [mcpEnvRefsText, setMcpEnvRefsText] = useState('');

  const [npId, setNpId] = useState('');
  const [npName, setNpName] = useState('');
  const [npKind, setNpKind] = useState<NativeProviderKind>('openai-compatible');
  const [npBaseUrl, setNpBaseUrl] = useState('');
  const [npModel, setNpModel] = useState('');
  const [npApiKeyRef, setNpApiKeyRef] = useState('');

  async function refreshGlobalProviders(): Promise<void> {
    if (!props.api) return;
    try {
      const [providers, acpList, vault, accounts] = await Promise.all([
        props.api.listNativeProviders(),
        props.api.listCustomAcpProviders(),
        props.api.getVaultStatus(),
        props.api.listSubscriptionAccounts(),
      ]);
      setNativeProviders(providers);
      setCustomAcpProviders(acpList);
      setVaultStatus(vault);
      setSubscriptionAccounts(accounts);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  async function refreshAll(): Promise<void> {
    if (!props.api) return;
    await refreshGlobalProviders();
    props.onAgentsChanged?.();
    if (!props.project) return;
    try {
      const [srvs, skls] = await Promise.all([
        props.api.listMcpServers(props.project.id),
        props.api.listSkills(props.project.id),
      ]);
      setMcpServers(srvs);
      setSkills(skls);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    setMcpServers([]);
    setSkills([]);
    setMcpProbeMap({});
    if (props.api) {
      void refreshGlobalProviders();
      if (props.project) {
        void (async () => {
          try {
            const [srvs, skls] = await Promise.all([
              props.api!.listMcpServers(props.project!.id),
              props.api!.listSkills(props.project!.id),
            ]);
            setMcpServers(srvs);
            setSkills(skls);
          } catch (err) {
            props.onError(err instanceof Error ? err.message : String(err));
          }
        })();
      }
    } else {
      setNativeProviders([]);
      setCustomAcpProviders([]);
      setSubscriptionAccounts([]);
      setVaultStatus(null);
    }
  }, [props.api, props.project?.id]);

  useEffect(() => {
    if (tab !== 'runtimes' || !props.api) return;
    let cancelled = false;
    for (const ag of props.agents) {
      if (!ag.subscriptionSupported || ag.health.status !== 'ready') continue;
      if (runtimeUsage[ag.runtimeId] !== undefined) continue;
      void props.api
        .getAgentUsage(ag.runtimeId)
        .then((res) => {
          if (cancelled) return;
          setRuntimeUsage((prev) => ({ ...prev, [ag.runtimeId]: res.windows }));
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [tab, props.api, props.agents]);

  async function handleAddAccount(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!props.api || !accId.trim() || !accLabel.trim()) return;
    setBusyAccountId(accId.trim());
    try {
      await props.api.createSubscriptionAccount({
        id: accId.trim().toLowerCase(),
        provider: accProvider,
        label: accLabel.trim(),
      });
      setAccId('');
      setAccLabel('');
      await refreshGlobalProviders();
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handleActivateAccount(acc: SubscriptionAccountProfile): Promise<void> {
    if (!props.api) return;
    setBusyAccountId(acc.id);
    try {
      await props.api.activateSubscriptionAccount(acc.id);
      setRuntimeUsage((prev) => {
        const next = { ...prev };
        delete next[acc.provider];
        return next;
      });
      await refreshGlobalProviders();
      props.onAgentsChanged?.();
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handleResetDefaultAccount(provider: SubscriptionProviderKind): Promise<void> {
    if (!props.api) return;
    setBusyAccountId(`default:${provider}`);
    try {
      await props.api.resetSubscriptionAccountDefault(provider);
      setRuntimeUsage((prev) => {
        const next = { ...prev };
        delete next[provider];
        return next;
      });
      await refreshGlobalProviders();
      props.onAgentsChanged?.();
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handleSignInAccount(acc: SubscriptionAccountProfile): Promise<void> {
    if (!props.api) return;
    if (!acc.active) {
      await handleActivateAccount(acc);
    }
    if (props.onStartProviderLogin) {
      await props.onStartProviderLogin(acc.provider);
    }
  }

  async function handleAddCustomAcpProvider(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!props.api || !acpId.trim() || !acpName.trim() || !acpCmd.trim()) {
      return;
    }
    const args = acpArgsText
      .split(/\s+/u)
      .map((s) => s.trim())
      .filter(Boolean);
    const loginCommand = acpLoginText
      .split(/\s+/u)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await props.api.createCustomAcpProvider({
        id: acpId.trim(),
        displayName: acpName.trim(),
        command: acpCmd.trim(),
        args: args.length > 0 ? args : ['acp'],
        ...(loginCommand.length > 0 ? { loginCommand } : {}),
      });
      setAcpId('');
      setAcpName('');
      setAcpCmd('');
      setAcpArgsText('acp');
      setAcpLoginText('');
      await refreshGlobalProviders();
      props.onAgentsChanged?.();
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleAddNativeProvider(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!props.api || !npId.trim() || !npName.trim() || !npBaseUrl.trim() || !npModel.trim()) {
      return;
    }
    const keyRef = npApiKeyRef.trim();
    if (keyRef.length > 0 && !/^vault:[a-zA-Z0-9._-]+$/u.test(keyRef)) {
      props.onError('API key reference must use vault:<key> format.');
      return;
    }
    try {
      await props.api.createNativeProvider({
        id: npId.trim(),
        displayName: npName.trim(),
        kind: npKind,
        baseUrl: npBaseUrl.trim(),
        defaultModel: npModel.trim(),
        ...(keyRef.length > 0 ? { apiKeyRef: keyRef } : {}),
      });
      setNpId('');
      setNpName('');
      setNpBaseUrl('');
      setNpModel('');
      setNpApiKeyRef('');
      await refreshGlobalProviders();
      props.onAgentsChanged?.();
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleAddMcpServer(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!props.api || !props.project || !mcpName.trim()) return;
    if (mcpTransport === 'stdio' && !mcpCmd.trim()) return;
    if (mcpTransport === 'http' && !mcpUrl.trim()) return;

    const envParsed = parseVaultEnvRefs(mcpEnvRefsText);
    if (!envParsed.ok) {
      props.onError(envParsed.error);
      return;
    }

    const args = mcpArgsText
      .split(/\s+/u)
      .map((s) => s.trim())
      .filter(Boolean);
    const allowedTools = mcpAllowedText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      const created = await props.api.createMcpServer(props.project.id, {
        name: mcpName.trim(),
        transport: mcpTransport,
        args,
        allowedTools,
        envRefs: envParsed.refs,
        ...(mcpTransport === 'stdio'
          ? { command: mcpCmd.trim() }
          : { url: mcpUrl.trim() }),
      });
      setMcpServers((prev) => [created, ...prev]);
      setMcpName('');
      setMcpCmd('');
      setMcpArgsText('');
      setMcpUrl('');
      setMcpAllowedText('');
      setMcpEnvRefsText('');
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="studio-view">
      <div className="studio-view-hdr">
        <div className="segmented-tabs" role="tablist" aria-label="Extensions hub tabs">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'mcp'}
            className={`seg-btn ${tab === 'mcp' ? 'active' : ''}`}
            onClick={() => setTab('mcp')}
          >
            MCP Servers ({mcpServers.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'skills'}
            className={`seg-btn ${tab === 'skills' ? 'active' : ''}`}
            onClick={() => setTab('skills')}
          >
            Skills ({skills.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'runtimes'}
            className={`seg-btn ${tab === 'runtimes' ? 'active' : ''}`}
            onClick={() => setTab('runtimes')}
          >
            Runtimes &amp; Models ({props.agents.length})
          </button>
        </div>

        <button
          type="button"
          className="icon-btn"
          title="Refresh MCP servers & skills"
          aria-label="Refresh extensions"
          onClick={() => void refreshAll()}
        >
          <IconRefresh size={12} />
        </button>
      </div>

      <div className="studio-view-body">
        {tab === 'mcp' ? (
          !props.project ? (
            <div className="empty-center">
              <IconServer size={22} />
              <span>Select a workspace repository to configure MCP servers.</span>
            </div>
          ) : (
            <>
              <form className="studio-card" onSubmit={(e) => void handleAddMcpServer(e)}>
                <div className="item-row">
                  <span className="section-label">REGISTER MCP SERVER</span>
                  <span className="item-sub">Vault-only credentials (`vault:&lt;key&gt;`) enforced</span>
                </div>
                <div className="swarm-config-row">
                  <input
                    aria-label="MCP server name"
                    placeholder="Server name (e.g. filesystem)"
                    value={mcpName}
                    onChange={(e) => setMcpName(e.target.value)}
                    style={{ width: '160px' }}
                  />
                  <select
                    aria-label="MCP transport"
                    value={mcpTransport}
                    onChange={(e) => setMcpTransport(e.target.value as McpTransport)}
                  >
                    <option value="stdio">stdio</option>
                    <option value="http">http</option>
                  </select>
                  {mcpTransport === 'stdio' ? (
                    <>
                      <input
                        aria-label="MCP command"
                        className="mono"
                        placeholder="command (e.g. npx)"
                        value={mcpCmd}
                        onChange={(e) => setMcpCmd(e.target.value)}
                        style={{ flex: 1 }}
                      />
                      <input
                        aria-label="MCP args"
                        className="mono"
                        placeholder="args (space-separated)"
                        value={mcpArgsText}
                        onChange={(e) => setMcpArgsText(e.target.value)}
                        style={{ flex: 1 }}
                      />
                    </>
                  ) : (
                    <input
                      aria-label="MCP HTTP URL"
                      className="mono"
                      placeholder="https://127.0.0.1:4000/mcp"
                      value={mcpUrl}
                      onChange={(e) => setMcpUrl(e.target.value)}
                      style={{ flex: 1 }}
                    />
                  )}
                </div>

                <div className="swarm-config-row">
                  <input
                    aria-label="MCP allowed tools"
                    className="mono"
                    placeholder="Allowed tools (comma-separated, empty = all)"
                    value={mcpAllowedText}
                    onChange={(e) => setMcpAllowedText(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  <input
                    aria-label="MCP vault env refs"
                    className="mono"
                    placeholder="Env refs (e.g. API_KEY=vault:my_key)"
                    value={mcpEnvRefsText}
                    onChange={(e) => setMcpEnvRefsText(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  <button
                    type="submit"
                    className="btn-cta btn-xs"
                    disabled={
                      !props.api ||
                      !mcpName.trim() ||
                      (mcpTransport === 'stdio' ? !mcpCmd.trim() : !mcpUrl.trim())
                    }
                  >
                    <IconPlus size={11} />
                    Add MCP
                  </button>
                </div>
              </form>

              <div className="studio-stack-list">
                {mcpServers.length === 0 ? (
                  <div className="empty-state">No MCP servers configured for this project.</div>
                ) : (
                  mcpServers.map((srv) => {
                    const probe = mcpProbeMap[srv.id];
                    const envKeys = Object.entries(srv.envRefs);
                    return (
                      <div key={srv.id} className="studio-card">
                        <div className="item-row">
                          <div className="header-actions">
                            <AgentMarkBadge runtimeId={srv.name} size={20} />
                            <strong>{srv.name}</strong>
                            <span
                              className={`status-pill ${srv.enabled ? 'status-running' : 'status-failed'}`}
                            >
                              {srv.enabled ? 'enabled' : 'disabled'}
                            </span>
                            <span className="status-pill">{srv.scope}</span>
                            <span className="status-pill">{srv.transport}</span>
                          </div>
                          <div className="header-actions">
                            <button
                              type="button"
                              className="btn-secondary btn-xs"
                              onClick={() => {
                                if (!props.api) return;
                                void props.api
                                  .probeMcpServer(srv.id)
                                  .then((res) =>
                                    setMcpProbeMap((prev) => ({ ...prev, [srv.id]: res })),
                                  )
                                  .catch((err: unknown) =>
                                    props.onError(err instanceof Error ? err.message : String(err)),
                                  );
                              }}
                            >
                              Probe
                            </button>
                            <button
                              type="button"
                              className="btn-ghost btn-xs"
                              onClick={() => {
                                if (!props.api) return;
                                void props.api
                                  .updateMcpServer(srv.id, { enabled: !srv.enabled })
                                  .then((updated) =>
                                    setMcpServers((prev) =>
                                      prev.map((item) => (item.id === updated.id ? updated : item)),
                                    ),
                                  );
                              }}
                            >
                              {srv.enabled ? 'Disable' : 'Enable'}
                            </button>
                            <button
                              type="button"
                              className="icon-btn danger"
                              title="Delete MCP server"
                              aria-label={`Delete ${srv.name}`}
                              onClick={() => {
                                if (!props.api) return;
                                void props.api
                                  .deleteMcpServer(srv.id)
                                  .then(() =>
                                    setMcpServers((prev) => prev.filter((item) => item.id !== srv.id)),
                                  );
                              }}
                            >
                              <IconTrash size={12} />
                            </button>
                          </div>
                        </div>

                        <div className="item-sub mono">
                          {srv.transport}: {srv.command ?? srv.url ?? ''} {srv.args.join(' ')}
                        </div>

                        {srv.allowedTools.length > 0 ? (
                          <div className="mcp-tool-chips">
                            <span className="item-sub">Allowed:</span>
                            {srv.allowedTools.map((tool) => (
                              <span key={tool} className="tool-chip mono">
                                {tool}
                              </span>
                            ))}
                          </div>
                        ) : null}

                        {envKeys.length > 0 ? (
                          <div className="mcp-tool-chips">
                            <span className="item-sub">Vault env:</span>
                            {envKeys.map(([k, v]) => (
                              <span key={k} className="tool-chip mono">
                                {k}={v}
                              </span>
                            ))}
                          </div>
                        ) : null}

                        {probe ? (
                          <div className="mcp-probe-box">
                            <div className="item-row">
                              <span className={`status-pill status-${probe.status === 'healthy' ? 'running' : 'failed'}`}>
                                probe: {probe.status} ({probe.latencyMs}ms)
                              </span>
                              {probe.diagnostic ? (
                                <span className="item-sub">{probe.diagnostic}</span>
                              ) : null}
                            </div>
                            {probe.scopedTools.length > 0 ? (
                              <div className="mcp-tool-chips">
                                {probe.scopedTools.map((t) => (
                                  <span key={t} className="tool-chip mono">
                                    {t}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )
        ) : tab === 'skills' ? (
          !props.project ? (
            <div className="empty-center">
              <IconPuzzle size={22} />
              <span>Select a workspace repository to discover SKILL.md entries.</span>
            </div>
          ) : (
            <>
              <div className="studio-card">
                <div className="item-row">
                  <div>
                    <strong>Workspace Skills Discovery</strong>
                    <div className="item-sub mono">
                      Scans .sapcode/skills/*/SKILL.md and .agents/skills/*/SKILL.md
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn-cta btn-xs"
                    disabled={!props.api || !props.project}
                    onClick={() => {
                      if (!props.api || !props.project) return;
                      void props.api
                        .discoverSkills(props.project.id)
                        .then(() => props.api?.listSkills(props.project!.id).then(setSkills))
                        .catch((err: unknown) =>
                          props.onError(err instanceof Error ? err.message : String(err)),
                        );
                    }}
                  >
                    Scan Project Skills
                  </button>
                </div>
              </div>

              <div className="studio-stack-list">
                {skills.length === 0 ? (
                  <div className="empty-state">No SKILL.md entries discovered yet.</div>
                ) : (
                  skills.map((sk) => (
                    <div key={sk.id} className="studio-card">
                      <div className="item-row">
                        <div className="header-actions">
                          <span
                            className={`status-pill ${sk.enabled ? 'status-running' : 'status-failed'}`}
                          >
                            {sk.enabled ? 'enabled' : 'disabled'}
                          </span>
                          <span className="status-pill">{sk.selectionMode}</span>
                          <strong>{sk.name}</strong>
                        </div>
                        <div className="header-actions">
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            onClick={() => {
                              if (!props.api) return;
                              const nextMode = sk.selectionMode === 'auto' ? 'manual' : 'auto';
                              void props.api
                                .updateSkill(sk.id, { selectionMode: nextMode })
                                .then((updated) =>
                                  setSkills((prev) =>
                                    prev.map((item) => (item.id === updated.id ? updated : item)),
                                  ),
                                );
                            }}
                          >
                            {sk.selectionMode === 'auto' ? 'Set Manual' : 'Set Auto'}
                          </button>
                          <button
                            type="button"
                            className="btn-ghost btn-xs"
                            onClick={() => {
                              if (!props.api) return;
                              void props.api
                                .updateSkill(sk.id, { enabled: !sk.enabled })
                                .then((updated) =>
                                  setSkills((prev) =>
                                    prev.map((item) => (item.id === updated.id ? updated : item)),
                                  ),
                                );
                            }}
                          >
                            {sk.enabled ? 'Disable' : 'Enable'}
                          </button>
                        </div>
                      </div>
                      <div className="item-sub mono">
                        {sk.sourcePath} · sha256:{sk.contentSha256.slice(0, 12)}
                      </div>
                      {sk.description ? <div className="event-body">{sk.description}</div> : null}
                      {sk.compatibleRuntimes.length > 0 ? (
                        <div className="mcp-tool-chips">
                          {sk.compatibleRuntimes.map((rt) => (
                            <span key={rt} className="tool-chip mono">
                              {rt}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))
                )}
              </div>
            </>
          )
        ) : (
          <div className="studio-stack-list">
            <form className="studio-card" onSubmit={(e) => void handleAddNativeProvider(e)}>
              <div className="item-row">
                <div>
                  <span className="section-label">NATIVE MODEL PROVIDERS (DIRECT HTTP + VAULT)</span>
                  <div className="item-sub">
                    Connect Ollama, vLLM, LM Studio, OpenAI, or Anthropic APIs directly with{' '}
                    <code className="md-inline-code">vault:&lt;key&gt;</code> keychain credentials.
                  </div>
                </div>
                <div className="header-actions">
                  {NATIVE_PROVIDER_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="btn-secondary btn-xs"
                      onClick={() => {
                        setNpId(preset.id);
                        setNpName(preset.displayName);
                        setNpKind(preset.kind);
                        setNpBaseUrl(preset.baseUrl);
                        setNpModel(preset.defaultModel);
                        setNpApiKeyRef(preset.apiKeyRef);
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="swarm-config-row">
                <input
                  aria-label="Provider ID"
                  className="mono"
                  placeholder="id (e.g. ollama-local)"
                  value={npId}
                  onChange={(e) => setNpId(e.target.value)}
                  style={{ width: '150px' }}
                />
                <input
                  aria-label="Provider display name"
                  placeholder="Display name"
                  value={npName}
                  onChange={(e) => setNpName(e.target.value)}
                  style={{ width: '165px' }}
                />
                <select
                  aria-label="Provider protocol"
                  value={npKind}
                  onChange={(e) => setNpKind(e.target.value as NativeProviderKind)}
                >
                  <option value="openai-compatible">openai-compatible</option>
                  <option value="anthropic-api">anthropic-api</option>
                </select>
                <input
                  aria-label="Provider base URL"
                  className="mono"
                  placeholder="https://api.openai.com/v1 or http://127.0.0.1:11434/v1"
                  value={npBaseUrl}
                  onChange={(e) => setNpBaseUrl(e.target.value)}
                  style={{ flex: 1 }}
                />
              </div>

              <div className="swarm-config-row">
                <input
                  aria-label="Default model"
                  className="mono"
                  placeholder="Default model (e.g. qwen2.5-coder:7b or gpt-4.1)"
                  value={npModel}
                  onChange={(e) => setNpModel(e.target.value)}
                  style={{ flex: 1 }}
                />
                <input
                  aria-label="Vault credential reference"
                  className="mono"
                  list="vault-key-refs"
                  placeholder="Optional vault:<key> (blank for local no-auth)"
                  value={npApiKeyRef}
                  onChange={(e) => setNpApiKeyRef(e.target.value)}
                  style={{ flex: 1 }}
                />
                <datalist id="vault-key-refs">
                  {(vaultStatus?.keys ?? []).map((keyName) => (
                    <option key={keyName} value={`vault:${keyName}`} />
                  ))}
                </datalist>
                <button
                  type="submit"
                  className="btn-cta btn-xs"
                  disabled={!props.api || !npId.trim() || !npName.trim() || !npBaseUrl.trim() || !npModel.trim()}
                >
                  <IconPlus size={11} />
                  Add Native Provider
                </button>
              </div>
            </form>

            {nativeProviders.length > 0 ? (
              <div className="studio-stack-list">
                {nativeProviders.map((prov) => (
                  <div key={prov.id} className="studio-card">
                    <div className="item-row">
                      <div className="header-actions">
                        <AgentMarkBadge runtimeId={`${prov.id} ${prov.kind}`} size={20} />
                        <strong>{prov.displayName}</strong>
                        <span className={`status-pill ${prov.enabled ? 'status-running' : 'status-failed'}`}>
                          {prov.enabled ? 'enabled' : 'disabled'}
                        </span>
                        <span className="tool-chip mono">{prov.id}</span>
                        <span className="tool-chip mono">{prov.kind}</span>
                      </div>
                      <div className="header-actions">
                        <button
                          type="button"
                          className="btn-secondary btn-xs"
                          disabled={!props.api || fetchingModelsId === prov.id}
                          onClick={() => {
                            if (!props.api) return;
                            setFetchingModelsId(prov.id);
                            void props.api
                              .listNativeProviderModels(prov.id)
                              .then((res) => {
                                setFetchedModels((prev) => ({
                                  ...prev,
                                  [prov.id]: res.models,
                                }));
                              })
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              )
                              .finally(() =>
                                setFetchingModelsId((cur) => (cur === prov.id ? null : cur)),
                              );
                          }}
                          title="Fetch live models from endpoint"
                        >
                          <IconRefresh size={11} />
                          <span>
                            {fetchingModelsId === prov.id ? 'Fetching…' : 'Fetch Models'}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="btn-secondary btn-xs"
                          disabled={!props.api}
                          onClick={() => {
                            if (!props.api) return;
                            void props.api
                              .updateNativeProvider(prov.id, { enabled: !prov.enabled })
                              .then(() => refreshGlobalProviders())
                              .then(() => props.onAgentsChanged?.())
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              );
                          }}
                        >
                          {prov.enabled ? 'Disable' : 'Enable'}
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          title="Delete native provider"
                          disabled={!props.api}
                          onClick={() => {
                            if (!props.api) return;
                            void props.api
                              .deleteNativeProvider(prov.id)
                              .then(() => refreshGlobalProviders())
                              .then(() => props.onAgentsChanged?.())
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              );
                          }}
                        >
                          <IconTrash size={12} />
                        </button>
                      </div>
                    </div>
                    <div className="item-sub mono">
                      {prov.baseUrl} · model: {prov.defaultModel} · auth:{' '}
                      {prov.apiKeyRef ?? 'none (local endpoint)'}
                    </div>
                    {fetchedModels[prov.id] && fetchedModels[prov.id]!.length > 0 ? (
                      <div className="model-chip-list">
                        {fetchedModels[prov.id]!.slice(0, 16).map((modelName) => (
                          <button
                            key={modelName}
                            type="button"
                            className={`model-chip-btn mono ${
                              prov.defaultModel === modelName ? 'active' : ''
                            }`}
                            disabled={!props.api}
                            title={`Set ${modelName} as default model`}
                            onClick={() => {
                              if (!props.api) return;
                              void props.api
                                .updateNativeProvider(prov.id, { defaultModel: modelName })
                                .then(() => refreshGlobalProviders())
                                .then(() => props.onAgentsChanged?.())
                                .catch((err: unknown) =>
                                  props.onError(err instanceof Error ? err.message : String(err)),
                                );
                            }}
                          >
                            {modelName}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            <form className="studio-card" onSubmit={(e) => void handleAddCustomAcpProvider(e)}>
              <div className="item-row">
                <div>
                  <span className="section-label">CUSTOM ACP CLI PROVIDERS</span>
                  <div className="item-sub">
                    Register any local Agent Client Protocol (ACP) CLI agent alongside built-in Antigravity, Codex, Claude, Cursor, Gemini, OpenCode, Kiro &amp; Copilot runtimes.
                  </div>
                </div>
                <div className="header-actions">
                  {CUSTOM_ACP_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="btn-secondary btn-xs"
                      onClick={() => {
                        setAcpId(preset.id);
                        setAcpName(preset.displayName);
                        setAcpCmd(preset.command);
                        setAcpArgsText(preset.argsText);
                        setAcpLoginText(preset.loginText);
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="swarm-config-row">
                <input
                  aria-label="Custom ACP ID"
                  className="mono"
                  placeholder="id (e.g. grok-acp)"
                  value={acpId}
                  onChange={(e) => setAcpId(e.target.value)}
                  style={{ width: '150px' }}
                />
                <input
                  aria-label="Custom ACP display name"
                  placeholder="Display name"
                  value={acpName}
                  onChange={(e) => setAcpName(e.target.value)}
                  style={{ width: '170px' }}
                />
                <input
                  aria-label="Custom ACP binary command"
                  className="mono"
                  placeholder="command (e.g. grok)"
                  value={acpCmd}
                  onChange={(e) => setAcpCmd(e.target.value)}
                  style={{ width: '150px' }}
                />
                <input
                  aria-label="Custom ACP CLI arguments"
                  className="mono"
                  placeholder="args (e.g. acp)"
                  value={acpArgsText}
                  onChange={(e) => setAcpArgsText(e.target.value)}
                  style={{ flex: 1 }}
                />
                <input
                  aria-label="Custom ACP login command"
                  className="mono"
                  placeholder="optional login cmd (e.g. grok auth login)"
                  value={acpLoginText}
                  onChange={(e) => setAcpLoginText(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button
                  type="submit"
                  className="btn-secondary btn-xs"
                  disabled={!props.api || !acpId.trim() || !acpName.trim() || !acpCmd.trim()}
                >
                  <IconPlus size={11} />
                  Add ACP Provider
                </button>
              </div>
            </form>

            {customAcpProviders.length > 0 ? (
              <div className="studio-stack-list">
                {customAcpProviders.map((cp) => (
                  <div key={cp.id} className="studio-card">
                    <div className="item-row">
                      <div className="header-actions">
                        <AgentMarkBadge runtimeId={`${cp.id} acp`} size={20} />
                        <strong>{cp.displayName}</strong>
                        <span className={`status-pill ${cp.enabled ? 'status-running' : 'status-failed'}`}>
                          {cp.enabled ? 'enabled' : 'disabled'}
                        </span>
                        <span className="tool-chip mono">{cp.id}</span>
                      </div>
                      <div className="header-actions">
                        <button
                          type="button"
                          className="btn-secondary btn-xs"
                          disabled={!props.api}
                          onClick={() => {
                            if (!props.api) return;
                            void props.api
                              .updateCustomAcpProvider(cp.id, { enabled: !cp.enabled })
                              .then(() => refreshGlobalProviders())
                              .then(() => props.onAgentsChanged?.())
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              );
                          }}
                        >
                          {cp.enabled ? 'Disable' : 'Enable'}
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          title="Delete custom ACP provider"
                          disabled={!props.api}
                          onClick={() => {
                            if (!props.api) return;
                            void props.api
                              .deleteCustomAcpProvider(cp.id)
                              .then(() => refreshGlobalProviders())
                              .then(() => props.onAgentsChanged?.())
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              );
                          }}
                        >
                          <IconTrash size={12} />
                        </button>
                      </div>
                    </div>
                    <div className="item-sub mono">
                      cmd: {cp.command} {cp.args.join(' ')}
                      {cp.loginCommand && cp.loginCommand.length > 0
                        ? ` · login: ${cp.loginCommand.join(' ')}`
                        : ''}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            <form className="studio-card stack-form" onSubmit={(e) => void handleAddAccount(e)}>
              <div className="item-row">
                <div>
                  <span className="mono tiny">SUBSCRIPTION ACCOUNT PROFILES (AGY · CODEX · CLAUDE)</span>
                  <div className="item-sub">
                    Isolates CLI session homes (`--gemini-dir`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR`) per work or personal account without overwriting your host login.
                  </div>
                </div>
              </div>
              <div className="swarm-config-row">
                <select
                  aria-label="Subscription provider"
                  value={accProvider}
                  onChange={(e) => setAccProvider(e.target.value as SubscriptionProviderKind)}
                  style={{ width: '150px' }}
                >
                  <option value="antigravity">Antigravity (agy)</option>
                  <option value="codex">Codex CLI</option>
                  <option value="claude">Claude Code</option>
                </select>
                <input
                  aria-label="Account profile ID"
                  className="mono"
                  placeholder="profile id (e.g. agy-work)"
                  value={accId}
                  onChange={(e) => setAccId(e.target.value)}
                  style={{ width: '180px' }}
                />
                <input
                  aria-label="Account profile label"
                  placeholder="Label (e.g. AGY Work)"
                  value={accLabel}
                  onChange={(e) => setAccLabel(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button
                  type="submit"
                  className="btn-secondary btn-xs"
                  disabled={!props.api || !accId.trim() || !accLabel.trim() || busyAccountId !== null}
                >
                  <IconPlus size={11} />
                  Add Account
                </button>
              </div>
            </form>

            {subscriptionAccounts.length > 0 ? (
              <div className="studio-stack-list">
                {subscriptionAccounts.map((acc) => {
                  const busy = busyAccountId === acc.id || busyAccountId === `default:${acc.provider}`;
                  return (
                    <div key={acc.id} className="studio-card">
                      <div className="item-row">
                        <div className="header-actions">
                          <AgentMarkBadge runtimeId={acc.provider} size={20} />
                          <strong>{acc.label}</strong>
                          <span className={`status-pill ${acc.active ? 'status-running' : 'status-queued'}`}>
                            {acc.active ? 'active' : 'standby'}
                          </span>
                          <span className="tool-chip mono">{acc.provider}</span>
                          <span className="tool-chip mono">{acc.id}</span>
                        </div>
                        <div className="header-actions">
                          {acc.active ? (
                            <button
                              type="button"
                              className="btn-secondary btn-xs"
                              disabled={!props.api || busy}
                              onClick={() => void handleResetDefaultAccount(acc.provider)}
                            >
                              Host Default
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn-secondary btn-xs"
                              disabled={!props.api || busy}
                              onClick={() => void handleActivateAccount(acc)}
                            >
                              Use Account
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            disabled={!props.api || busy || !props.onStartProviderLogin}
                            onClick={() => void handleSignInAccount(acc)}
                          >
                            Sign In
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            title="Delete account profile"
                            disabled={!props.api || busy}
                            onClick={() => {
                              if (!props.api) return;
                              setBusyAccountId(acc.id);
                              void props.api
                                .deleteSubscriptionAccount(acc.id)
                                .then(() => refreshGlobalProviders())
                                .then(() => props.onAgentsChanged?.())
                                .catch((err: unknown) =>
                                  props.onError(err instanceof Error ? err.message : String(err)),
                                )
                                .finally(() => setBusyAccountId(null));
                            }}
                          >
                            <IconTrash size={12} />
                          </button>
                        </div>
                      </div>
                      <div className="item-sub mono">home: {acc.homeDir}</div>
                    </div>
                  );
                })}
              </div>
            ) : null}

            <div className="studio-grid-2">
              {props.agents.length === 0 ? (
                <div className="empty-center">
                  <IconBlocks size={22} />
                  <span>No agent runtimes registered with Core daemon.</span>
                </div>
              ) : (
                props.agents.map((ag) => {
                  const windows = runtimeUsage[ag.runtimeId] ?? ag.health.usageWindows ?? [];
                  const models = runtimeModels[ag.runtimeId] ?? [];
                  const loginCmd = ag.loginCommand ?? ag.health.auth?.loginCommand;
                  const auth = ag.health.auth;
                  return (
                    <div key={ag.runtimeId} className="studio-card runtime-matrix-card">
                      <div className="item-row">
                        <div className="header-actions">
                          <AgentMarkBadge runtimeId={`${ag.runtimeId} ${ag.protocol}`} size={20} />
                          <span className={`health-dot health-${ag.health.status}`} />
                          <strong>{ag.displayName}</strong>
                        </div>
                        <span className="status-pill">{ag.protocol}</span>
                      </div>
                      <div className="item-sub mono">
                        runtime: {ag.runtimeId} · status: {ag.health.status}
                        {ag.health.version
                          ? ` · ${/^\d/u.test(ag.health.version) ? `v${ag.health.version}` : ag.health.version}`
                          : ''}
                      </div>
                      {auth ? (
                        <div className="header-actions" style={{ gap: '6px', flexWrap: 'wrap' }}>
                          <span
                            className={`status-pill ${
                              auth.status === 'authenticated'
                                ? 'auth-pill-ok'
                                : auth.status === 'unauthenticated'
                                  ? 'auth-pill-needed'
                                  : ''
                            }`}
                          >
                            {auth.status === 'authenticated'
                              ? `Signed in · ${auth.plan ?? auth.method ?? 'Active'}`
                              : auth.status === 'unauthenticated'
                                ? 'Sign in required'
                                : auth.plan ?? 'CLI auth probe'}
                          </span>
                          {auth.accountLabel ? (
                            <span className="tool-chip mono">{auth.accountLabel}</span>
                          ) : null}
                        </div>
                      ) : null}
                      {ag.health.binaryPath ? (
                        <div className="item-sub mono" title={ag.health.binaryPath}>
                          bin: {ag.health.binaryPath}
                        </div>
                      ) : null}
                      {ag.health.diagnostic ? (
                        <div className="item-sub">{ag.health.diagnostic}</div>
                      ) : null}
                      {windows.length > 0 ? (
                        <div className="quota-list" aria-label={`Quota for ${ag.displayName}`}>
                          {windows.map((w) => {
                            const leftPct = Math.max(0, Math.min(100, 100 - w.usedPercent));
                            return (
                              <div key={w.id} className="quota-row">
                                <div className="quota-meta">
                                  <span className="mono">{w.label}</span>
                                  <span className="mono muted">{leftPct}% left</span>
                                </div>
                                <div className="quota-track">
                                  <div
                                    className={`quota-fill ${w.usedPercent >= 90 ? 'critical' : ''}`}
                                    style={{ width: `${Math.min(100, Math.max(2, w.usedPercent))}%` }}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                      <div className="mcp-tool-chips">
                        <span className="tool-chip mono">
                          isolation:{ag.capabilities.isolationTier}
                        </span>
                        {ag.capabilities.streaming ? (
                          <span className="tool-chip mono">streaming</span>
                        ) : null}
                        {ag.capabilities.structuredApprovals ? (
                          <span className="tool-chip mono">approvals</span>
                        ) : null}
                        {ag.capabilities.cancellation ? (
                          <span className="tool-chip mono">cancel</span>
                        ) : null}
                        {ag.capabilities.sessionResume ? (
                          <span className="tool-chip mono">resume</span>
                        ) : null}
                        {ag.capabilities.mcpSupport ? (
                          <span className="tool-chip mono">mcp</span>
                        ) : null}
                      </div>
                      <div className="header-actions" style={{ gap: '6px', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn-secondary btn-xs"
                          disabled={!props.api || fetchingRuntimeModelsId === ag.runtimeId}
                          onClick={() => {
                            if (!props.api) return;
                            setFetchingRuntimeModelsId(ag.runtimeId);
                            void props.api
                              .listAgentModels(ag.runtimeId)
                              .then((res) => {
                                setRuntimeModels((prev) => ({
                                  ...prev,
                                  [ag.runtimeId]: res.models,
                                }));
                              })
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              )
                              .finally(() =>
                                setFetchingRuntimeModelsId((cur) =>
                                  cur === ag.runtimeId ? null : cur,
                                ),
                              );
                          }}
                        >
                          <IconRefresh size={11} />
                          <span>
                            {fetchingRuntimeModelsId === ag.runtimeId ? 'Loading…' : 'Models'}
                          </span>
                        </button>
                        {ag.subscriptionSupported && ag.health.status === 'ready' ? (
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            disabled={!props.api || fetchingUsageId === ag.runtimeId}
                            onClick={() => {
                              if (!props.api) return;
                              setFetchingUsageId(ag.runtimeId);
                              void props.api
                                .getAgentUsage(ag.runtimeId)
                                .then((res) => {
                                  setRuntimeUsage((prev) => ({
                                    ...prev,
                                    [ag.runtimeId]: res.windows,
                                  }));
                                })
                                .catch((err: unknown) =>
                                  props.onError(err instanceof Error ? err.message : String(err)),
                                )
                                .finally(() =>
                                  setFetchingUsageId((cur) =>
                                    cur === ag.runtimeId ? null : cur,
                                  ),
                                );
                            }}
                          >
                            <span>{fetchingUsageId === ag.runtimeId ? 'Checking…' : 'Quota'}</span>
                          </button>
                        ) : null}
                        {loginCmd && loginCmd.length > 0 && props.onStartProviderLogin ? (
                          <button
                            type="button"
                            className={
                              ag.health.status === 'auth_required'
                                ? 'btn-cta btn-xs'
                                : 'btn-secondary btn-xs'
                            }
                            onClick={() => void props.onStartProviderLogin?.(ag.runtimeId)}
                          >
                            <span>
                              {auth?.status === 'authenticated' ? 'Re-auth' : 'Sign In'}
                            </span>
                          </button>
                        ) : null}
                      </div>
                      {models.length > 0 ? (
                        <div className="model-chip-list">
                          {models.slice(0, 12).map((m) => (
                            <span key={m.id} className="tool-chip mono" title={m.name}>
                              {m.id}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
