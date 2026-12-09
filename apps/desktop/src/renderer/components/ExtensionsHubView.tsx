import React, { useEffect, useState } from 'react';
import type {
  AgentDescriptor,
  McpHealthResult,
  McpServer,
  McpTransport,
  Project,
  SkillEntry,
} from '@sapcode/contracts';
import type { CoreApiClient } from '../api.js';
import { IconBlocks, IconPlus, IconPuzzle, IconRefresh, IconServer, IconTrash } from './Icons.js';

interface ExtensionsHubViewProps {
  readonly api: CoreApiClient | null;
  readonly project: Project | null;
  readonly agents: readonly AgentDescriptor[];
  readonly onError: (msg: string) => void;
}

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

  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<McpTransport>('stdio');
  const [mcpCmd, setMcpCmd] = useState('');
  const [mcpArgsText, setMcpArgsText] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpAllowedText, setMcpAllowedText] = useState('');
  const [mcpEnvRefsText, setMcpEnvRefsText] = useState('');

  async function refreshAll(): Promise<void> {
    if (!props.api || !props.project) return;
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
    if (props.api && props.project) {
      void refreshAll();
    }
  }, [props.api, props.project?.id]);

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
            Official Runtimes ({props.agents.length})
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
                            <span
                              className={`status-pill ${srv.enabled ? 'status-running' : 'status-failed'}`}
                            >
                              {srv.enabled ? 'enabled' : 'disabled'}
                            </span>
                            <span className="status-pill">{srv.scope}</span>
                            <span className="status-pill">{srv.transport}</span>
                            <strong>{srv.name}</strong>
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
          <div className="studio-grid-2">
            {props.agents.length === 0 ? (
              <div className="empty-center">
                <IconBlocks size={22} />
                <span>No agent runtimes registered with Core daemon.</span>
              </div>
            ) : (
              props.agents.map((ag) => (
                <div key={ag.runtimeId} className="studio-card runtime-matrix-card">
                  <div className="item-row">
                    <div className="header-actions">
                      <span className={`health-dot health-${ag.health.status}`} />
                      <strong>{ag.displayName}</strong>
                    </div>
                    <span className="status-pill">{ag.protocol}</span>
                  </div>
                  <div className="item-sub mono">
                    runtime: {ag.runtimeId} · status: {ag.health.status}
                    {ag.health.version ? ` · v${ag.health.version}` : ''}
                  </div>
                  {ag.health.binaryPath ? (
                    <div className="item-sub mono" title={ag.health.binaryPath}>
                      bin: {ag.health.binaryPath}
                    </div>
                  ) : null}
                  {ag.health.diagnostic ? (
                    <div className="item-sub">{ag.health.diagnostic}</div>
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
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
