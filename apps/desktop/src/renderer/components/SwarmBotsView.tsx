import React, { useEffect, useState } from 'react';
import type {
  AgentDescriptor,
  CustomAgent,
  IsolationTier,
  OrchestrationRun,
  PermissionProfile,
  Project,
} from '@sapcode/contracts';
import type { CoreApiClient } from '../api.js';
import {
  AgentMarkBadge,
  IconBot,
  IconCopy,
  IconGitBranch,
  IconPlay,
  IconPlus,
  IconRefresh,
  IconTrash,
  RoleMarkBadge,
} from './Icons.js';

interface SwarmBotsViewProps {
  readonly api: CoreApiClient | null;
  readonly project: Project | null;
  readonly agents: readonly AgentDescriptor[];
  readonly onError: (msg: string) => void;
}

interface SwarmDraftTask {
  readonly taskKey: string;
  readonly title: string;
  readonly prompt: string;
  readonly customAgentId: string;
  readonly runtimeId: string;
  readonly ownedPathsText: string;
  readonly dependsOnText: string;
  readonly useIsolatedWorktree: boolean;
}

function defaultDraftTasks(defaultRuntime: string): SwarmDraftTask[] {
  return [
    {
      taskKey: 'worker_1',
      title: 'Worker A — Core Analysis',
      prompt: 'Inspect architecture and report invariants.',
      customAgentId: '',
      runtimeId: defaultRuntime,
      ownedPathsText: 'packages/**',
      dependsOnText: '',
      useIsolatedWorktree: false,
    },
    {
      taskKey: 'worker_2',
      title: 'Worker B — Surface Review',
      prompt: 'Review recent diffs and test coverage.',
      customAgentId: '',
      runtimeId: defaultRuntime,
      ownedPathsText: 'apps/**',
      dependsOnText: '',
      useIsolatedWorktree: false,
    },
    {
      taskKey: 'synthesizer',
      title: 'Synthesizer',
      prompt: 'Synthesize findings from both parallel workers.',
      customAgentId: '',
      runtimeId: defaultRuntime,
      ownedPathsText: '',
      dependsOnText: 'worker_1, worker_2',
      useIsolatedWorktree: false,
    },
  ];
}

export function SwarmBotsView(props: SwarmBotsViewProps): React.ReactElement {
  const defaultRuntime =
    props.agents.find((a) => a.health.status === 'ready')?.runtimeId ??
    props.agents[0]?.runtimeId ??
    'codex';

  const [tab, setTab] = useState<'swarm' | 'agents'>('swarm');
  const [runs, setRuns] = useState<OrchestrationRun[]>([]);
  const [customAgents, setCustomAgents] = useState<CustomAgent[]>([]);

  const [runTitle, setRunTitle] = useState('Parallel Inspection');
  const [policyCeiling, setPolicyCeiling] = useState<PermissionProfile>('balanced');
  const [maxConcurrency, setMaxConcurrency] = useState(2);
  const [draftTasks, setDraftTasks] = useState<SwarmDraftTask[]>(() =>
    defaultDraftTasks(defaultRuntime),
  );
  const [launching, setLaunching] = useState(false);

  const [showAgentForm, setShowAgentForm] = useState(false);
  const [caName, setCaName] = useState('');
  const [caRole, setCaRole] = useState('reviewer');
  const [caRuntime, setCaRuntime] = useState(defaultRuntime);
  const [caPolicy, setCaPolicy] = useState<PermissionProfile>('balanced');
  const [caIsolation, setCaIsolation] = useState<IsolationTier>('protocol_gated');
  const [caMaxTurns, setCaMaxTurns] = useState(10);
  const [caInstructions, setCaInstructions] = useState('');
  const [exportJson, setExportJson] = useState<string | null>(null);

  async function refreshAll(): Promise<void> {
    if (!props.api) return;
    try {
      const [agentDefs, runList] = await Promise.all([
        props.api.listCustomAgents(),
        props.project ? props.api.listOrchestrations(props.project.id) : Promise.resolve([]),
      ]);
      setCustomAgents(agentDefs);
      setRuns(runList);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void refreshAll();
  }, [props.api, props.project?.id]);

  function addDraftTask(): void {
    const idx = draftTasks.length + 1;
    setDraftTasks((prev) => [
      ...prev,
      {
        taskKey: `worker_${idx}`,
        title: `Worker ${idx}`,
        prompt: 'Inspect assigned scope and report concrete findings.',
        customAgentId: '',
        runtimeId: defaultRuntime,
        ownedPathsText: '',
        dependsOnText: '',
        useIsolatedWorktree: false,
      },
    ]);
  }

  function updateDraftTask(index: number, patch: Partial<SwarmDraftTask>): void {
    setDraftTasks((prev) =>
      prev.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  }

  async function handleLaunchSwarm(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!props.api || !props.project || !runTitle.trim() || draftTasks.length === 0) return;
    setLaunching(true);
    try {
      const tasksPayload = draftTasks.map((t) => {
        const ownedPaths = t.ownedPathsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const dependsOn = t.dependsOnText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        return {
          taskKey: t.taskKey.trim() || 'worker',
          title: t.title.trim() || t.taskKey,
          prompt: t.prompt.trim() || 'Inspect workspace.',
          dependsOn,
          ownedPaths,
          useIsolatedWorktree: t.useIsolatedWorktree,
          ...(t.customAgentId ? { customAgentId: t.customAgentId } : {}),
          ...(!t.customAgentId && t.runtimeId ? { runtimeId: t.runtimeId } : {}),
        };
      });
      const created = await props.api.startOrchestration(props.project.id, {
        title: runTitle.trim(),
        parentPolicyProfile: policyCeiling,
        maxConcurrency,
        tasks: tasksPayload,
      });
      setRuns((prev) => [created, ...prev]);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setLaunching(false);
    }
  }

  async function handleCreateCustomAgent(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!props.api || !caName.trim() || !caInstructions.trim()) return;
    const effectiveRuntime = props.agents.some((a) => a.runtimeId === caRuntime)
      ? caRuntime
      : defaultRuntime;
    try {
      const created = await props.api.createCustomAgent({
        name: caName.trim(),
        role: caRole.trim() || 'assistant',
        runtimeId: effectiveRuntime,
        policyProfile: caPolicy,
        isolationTier: caIsolation,
        maxTurns: caMaxTurns,
        instructions: caInstructions.trim(),
      });
      setCustomAgents((prev) => [created, ...prev]);
      setCaName('');
      setCaInstructions('');
      setShowAgentForm(false);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="studio-view">
      <div className="studio-view-hdr">
        <div className="segmented-tabs" role="tablist" aria-label="Bots and swarm sections">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'swarm'}
            className={`seg-btn ${tab === 'swarm' ? 'active' : ''}`}
            onClick={() => setTab('swarm')}
          >
            Swarm Runs ({runs.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'agents'}
            className={`seg-btn ${tab === 'agents' ? 'active' : ''}`}
            onClick={() => setTab('agents')}
          >
            Custom Agents ({customAgents.length})
          </button>
        </div>

        <div className="header-actions">
          {tab === 'agents' ? (
            <>
              <button
                type="button"
                className="btn-secondary btn-xs"
                disabled={!props.api}
                onClick={() => {
                  if (!props.api) return;
                  void props.api
                    .exportCustomAgents()
                    .then((b) => setExportJson(JSON.stringify(b, null, 2)))
                    .catch((err: unknown) =>
                      props.onError(err instanceof Error ? err.message : String(err)),
                    );
                }}
              >
                Export JSON
              </button>
              <button
                type="button"
                className="btn-cta btn-xs"
                onClick={() => setShowAgentForm((prev) => !prev)}
              >
                <IconPlus size={11} />
                New Agent
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="icon-btn"
            title="Refresh swarm & agents"
            aria-label="Refresh swarm and custom agents"
            onClick={() => void refreshAll()}
          >
            <IconRefresh size={12} />
          </button>
        </div>
      </div>

      <div className="studio-view-body">
        {tab === 'swarm' ? (
          <>
            {!props.project ? (
              <div className="empty-center">
                <IconBot size={22} />
                <span>Select a workspace repository to launch parallel worktree agent swarms.</span>
              </div>
            ) : (
              <>
                <form className="studio-card" onSubmit={(e) => void handleLaunchSwarm(e)}>
                  <div className="item-row">
                    <div className="header-actions">
                      <span className="section-label">PARALLEL SWARM DAG BUILDER</span>
                    </div>
                    <div className="header-actions">
                      <button
                        type="button"
                        className="btn-ghost btn-xs"
                        onClick={addDraftTask}
                      >
                        <IconPlus size={11} />
                        Add Worker
                      </button>
                      <button
                        type="submit"
                        className="btn-cta btn-xs"
                        disabled={launching || !props.api || !props.project || draftTasks.length === 0}
                      >
                        <IconPlay size={11} />
                        {launching ? 'Launching...' : `Launch ${draftTasks.length}-Task Swarm`}
                      </button>
                    </div>
                  </div>

                  <div className="swarm-config-row">
                    <label className="wf-field" style={{ flex: 2 }}>
                      <span>Run Title</span>
                      <input
                        aria-label="Orchestration run title"
                        value={runTitle}
                        onChange={(e) => setRunTitle(e.target.value)}
                      />
                    </label>
                    <label className="wf-field">
                      <span>Policy Ceiling</span>
                      <select
                        value={policyCeiling}
                        onChange={(e) => setPolicyCeiling(e.target.value as PermissionProfile)}
                      >
                        <option value="strict">strict</option>
                        <option value="balanced">balanced</option>
                        <option value="trusted">trusted</option>
                      </select>
                    </label>
                    <label className="wf-field">
                      <span>Max Concurrency</span>
                      <input
                        type="number"
                        min={1}
                        max={6}
                        value={maxConcurrency}
                        onChange={(e) =>
                          setMaxConcurrency(Math.min(6, Math.max(1, Number(e.target.value) || 2)))
                        }
                      />
                    </label>
                  </div>

                  <div className="swarm-workers-list">
                    {draftTasks.map((t, idx) => (
                      <div key={idx} className="swarm-worker-row">
                        <div className="swarm-worker-top">
                          <RoleMarkBadge role={`${t.taskKey} ${t.title}`} size={20} />
                          <AgentMarkBadge
                            runtimeId={
                              t.customAgentId
                                ? (customAgents.find((ca) => ca.id === t.customAgentId)?.runtimeId ??
                                  t.runtimeId)
                                : t.runtimeId
                            }
                            size={18}
                          />
                          <input
                            aria-label={`Task key ${idx + 1}`}
                            className="mono"
                            placeholder="taskKey"
                            value={t.taskKey}
                            onChange={(e) => updateDraftTask(idx, { taskKey: e.target.value })}
                            style={{ width: '120px' }}
                          />
                          <input
                            aria-label={`Task title ${idx + 1}`}
                            placeholder="Task title"
                            value={t.title}
                            onChange={(e) => updateDraftTask(idx, { title: e.target.value })}
                            style={{ flex: 1 }}
                          />
                          <select
                            aria-label={`Profile or runtime ${idx + 1}`}
                            value={t.customAgentId ? `agent:${t.customAgentId}` : `rt:${t.runtimeId}`}
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val.startsWith('agent:')) {
                                updateDraftTask(idx, { customAgentId: val.slice(6) });
                              } else {
                                updateDraftTask(idx, { customAgentId: '', runtimeId: val.slice(3) });
                              }
                            }}
                          >
                            {props.agents.map((a) => (
                              <option key={`rt:${a.runtimeId}`} value={`rt:${a.runtimeId}`}>
                                runtime: {a.runtimeId}
                              </option>
                            ))}
                            {customAgents.map((ca) => (
                              <option key={`agent:${ca.id}`} value={`agent:${ca.id}`}>
                                bot: {ca.name}
                              </option>
                            ))}
                          </select>
                          <label className="checkbox-label">
                            <input
                              type="checkbox"
                              checked={t.useIsolatedWorktree}
                              onChange={(e) =>
                                updateDraftTask(idx, { useIsolatedWorktree: e.target.checked })
                              }
                            />
                            Worktree
                          </label>
                          {draftTasks.length > 1 ? (
                            <button
                              type="button"
                              className="icon-btn danger"
                              title="Remove worker"
                              onClick={() =>
                                setDraftTasks((prev) => prev.filter((_, i) => i !== idx))
                              }
                            >
                              <IconTrash size={11} />
                            </button>
                          ) : null}
                        </div>
                        <div className="swarm-worker-bottom">
                          <input
                            aria-label={`Prompt ${idx + 1}`}
                            placeholder="Worker prompt..."
                            value={t.prompt}
                            onChange={(e) => updateDraftTask(idx, { prompt: e.target.value })}
                            style={{ flex: 2 }}
                          />
                          <input
                            aria-label={`Owned paths ${idx + 1}`}
                            className="mono"
                            placeholder="Owned globs (e.g. packages/**)"
                            value={t.ownedPathsText}
                            onChange={(e) =>
                              updateDraftTask(idx, { ownedPathsText: e.target.value })
                            }
                            style={{ flex: 1 }}
                          />
                          <input
                            aria-label={`Depends on ${idx + 1}`}
                            className="mono"
                            placeholder="dependsOn (e.g. a, b)"
                            value={t.dependsOnText}
                            onChange={(e) =>
                              updateDraftTask(idx, { dependsOnText: e.target.value })
                            }
                            style={{ flex: 1, minWidth: '150px' }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </form>

                <div className="studio-stack-list">
                  {runs.length === 0 ? (
                    <div className="empty-state">No multi-agent swarm runs yet.</div>
                  ) : (
                    runs.map((r) => (
                      <div key={r.id} className="studio-card">
                        <div className="item-row">
                          <div className="header-actions">
                            <span className={`status-pill status-${r.status}`}>{r.status}</span>
                            <strong>{r.title}</strong>
                          </div>
                          <div className="header-actions">
                            <span className="mono muted">
                              ceiling:{r.parentPolicyProfile} · concurrency:{r.maxConcurrency}
                            </span>
                            {r.status === 'running' || r.status === 'queued' ? (
                              <button
                                type="button"
                                className="btn-danger btn-xs"
                                onClick={() => {
                                  if (!props.api) return;
                                  void props.api
                                    .cancelOrchestration(r.id)
                                    .then((updated) =>
                                      setRuns((prev) =>
                                        prev.map((item) => (item.id === updated.id ? updated : item)),
                                      ),
                                    )
                                    .catch((err: unknown) =>
                                      props.onError(
                                        err instanceof Error ? err.message : String(err),
                                      ),
                                    );
                                }}
                              >
                                Cancel Run
                              </button>
                            ) : null}
                          </div>
                        </div>

                        <div className="swarm-task-pipeline">
                          {r.tasks.map((t) => (
                            <div key={t.id} className="swarm-task-chip">
                              <div className="item-row">
                                <span className="agent-mark-inline mono">
                                  <RoleMarkBadge role={t.taskKey} size={18} />
                                  <strong>{t.taskKey}</strong>
                                </span>
                                <span className={`status-pill status-${t.status}`}>{t.status}</span>
                              </div>
                              <div className="agent-mark-inline item-sub mono">
                                <AgentMarkBadge runtimeId={t.runtimeId} size={16} />
                                <span>
                                  {t.runtimeId} / {t.policyProfile}
                                </span>
                              </div>
                              {t.worktreePath ? (
                                <div className="swarm-wt-badge mono" title={t.worktreePath}>
                                  <IconGitBranch size={10} />
                                  <span>{t.worktreePath.split(/[\\/]/).slice(-1)[0]}</span>
                                </div>
                              ) : null}
                              {t.outputSummary ? (
                                <div className="event-body">{t.outputSummary}</div>
                              ) : null}
                              {t.error ? (
                                <div className="item-sub" style={{ color: 'var(--danger)' }}>
                                  {t.error}
                                </div>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </>
        ) : (
          <>
            {showAgentForm ? (
              <form className="studio-card" onSubmit={(e) => void handleCreateCustomAgent(e)}>
                <div className="item-row">
                  <span className="section-label">CREATE CUSTOM AGENT PROFILE</span>
                  <button
                    type="button"
                    className="btn-ghost btn-xs"
                    onClick={() => setShowAgentForm(false)}
                  >
                    Close
                  </button>
                </div>
                <div className="swarm-config-row">
                  <input
                    aria-label="Custom agent name"
                    placeholder="Agent name (e.g. Security Auditor)"
                    value={caName}
                    onChange={(e) => setCaName(e.target.value)}
                    style={{ flex: 2 }}
                  />
                  <input
                    aria-label="Custom agent role"
                    placeholder="Role"
                    value={caRole}
                    onChange={(e) => setCaRole(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  <select
                    aria-label="Custom agent runtime"
                    value={
                      props.agents.some((a) => a.runtimeId === caRuntime) ? caRuntime : defaultRuntime
                    }
                    onChange={(e) => setCaRuntime(e.target.value)}
                  >
                    {props.agents.length === 0 ? (
                      <option value="codex">codex</option>
                    ) : (
                      props.agents.map((a) => (
                        <option key={a.runtimeId} value={a.runtimeId}>
                          {a.runtimeId}
                        </option>
                      ))
                    )}
                  </select>
                </div>
                <div className="swarm-config-row">
                  <select
                    aria-label="Policy profile"
                    value={caPolicy}
                    onChange={(e) => setCaPolicy(e.target.value as PermissionProfile)}
                  >
                    <option value="strict">strict</option>
                    <option value="balanced">balanced</option>
                    <option value="trusted">trusted</option>
                  </select>
                  <select
                    aria-label="Isolation tier"
                    value={caIsolation}
                    onChange={(e) => setCaIsolation(e.target.value as IsolationTier)}
                  >
                    <option value="os_sandbox">os_sandbox</option>
                    <option value="protocol_gated">protocol_gated</option>
                    <option value="trusted_host">trusted_host</option>
                  </select>
                  <label className="checkbox-label">
                    Max turns:
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={caMaxTurns}
                      onChange={(e) =>
                        setCaMaxTurns(Math.min(100, Math.max(1, Number(e.target.value) || 10)))
                      }
                      style={{ width: '72px' }}
                    />
                  </label>
                </div>
                <textarea
                  aria-label="Custom agent instructions"
                  rows={3}
                  placeholder="Role instructions, constraints, and review expectations..."
                  value={caInstructions}
                  onChange={(e) => setCaInstructions(e.target.value)}
                />
                <div className="item-row">
                  <span className="item-sub">
                    Subagents cannot escalate beyond parent policy ceiling.
                  </span>
                  <button
                    type="submit"
                    className="btn-cta btn-xs"
                    disabled={!props.api || !caName.trim() || !caInstructions.trim()}
                  >
                    Save Agent Profile
                  </button>
                </div>
              </form>
            ) : null}

            {exportJson ? (
              <div className="studio-card">
                <div className="item-row">
                  <span className="section-label">SECRET-FREE CUSTOM AGENTS JSON</span>
                  <div className="header-actions">
                    <button
                      type="button"
                      className="btn-ghost btn-xs"
                      onClick={() => void navigator.clipboard?.writeText(exportJson)}
                    >
                      <IconCopy size={11} />
                      Copy
                    </button>
                    <button
                      type="button"
                      className="btn-ghost btn-xs"
                      onClick={() => setExportJson(null)}
                    >
                      Close
                    </button>
                  </div>
                </div>
                <textarea className="mono" rows={5} readOnly value={exportJson} />
              </div>
            ) : null}

            {customAgents.length === 0 ? (
              <div className="empty-center">
                <IconBot size={22} />
                <span>No custom agent profiles yet. Click &ldquo;+ New Agent&rdquo; to create one.</span>
              </div>
            ) : (
              <div className="studio-grid-2">
                {customAgents.map((ca) => (
                  <div key={ca.id} className="studio-card">
                    <div className="item-row">
                      <div className="header-actions">
                        <RoleMarkBadge role={ca.role} size={22} />
                        <strong>{ca.name}</strong>
                        <span className="status-pill">v{ca.version}</span>
                      </div>
                      <div className="header-actions">
                        <button
                          type="button"
                          className="btn-ghost btn-xs"
                          onClick={() => {
                            if (!props.api) return;
                            void props.api
                              .cloneCustomAgent(ca.id)
                              .then((cloned) => setCustomAgents((prev) => [cloned, ...prev]))
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              );
                          }}
                        >
                          Clone
                        </button>
                        <button
                          type="button"
                          className="btn-danger btn-xs"
                          onClick={() => {
                            if (!props.api) return;
                            void props.api
                              .archiveCustomAgent(ca.id)
                              .then(() =>
                                setCustomAgents((prev) => prev.filter((item) => item.id !== ca.id)),
                              )
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              );
                          }}
                        >
                          Archive
                        </button>
                      </div>
                    </div>
                    <div className="header-actions">
                      <AgentMarkBadge runtimeId={ca.runtimeId} size={18} />
                      <span className="status-pill">{ca.runtimeId}</span>
                      <span className="status-pill">{ca.policyProfile}</span>
                      <span className="status-pill">{ca.isolationTier}</span>
                      <span className="mono muted">max {ca.maxTurns} turns</span>
                    </div>
                    <div className="item-sub">Role: {ca.role}</div>
                    <div className="event-body">{ca.instructions}</div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
