import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentDescriptor,
  Project,
  WorkflowDefinition,
  WorkflowRun,
  WorkflowStepCondition,
  WorkflowStepKind,
  WorkflowStepSpec,
} from '@sapcode/contracts';
import type { CoreApiClient } from '../api.js';
import { IconCheck, IconCpu, IconPlay, IconPlus, IconRefresh, IconShield, IconTerminal, IconTrash, IconWorkflow } from './Icons.js';

interface WorkflowCanvasViewProps {
  readonly api: CoreApiClient | null;
  readonly project: Project | null;
  readonly agents: readonly AgentDescriptor[];
  readonly onError: (msg: string) => void;
}

const NODE_W = 186;
const NODE_H = 82;
const COL_GAP = 36;
const ROW_GAP = 26;
const CANVAS_PAD_X = 20;
const CANVAS_PAD_Y = 34;

const TEMPLATE_CI_GATE: readonly WorkflowStepSpec[] = [
  {
    stepKey: 'lint_typecheck',
    name: 'Lint & Typecheck',
    kind: 'quality_gate',
    dependsOn: [],
    condition: 'on_success',
    command: 'pnpm',
    args: ['lint'],
    timeoutMs: 30_000,
    maxRetries: 0,
    artifactPaths: [],
  },
  {
    stepKey: 'unit_tests',
    name: 'Run Test Suite',
    kind: 'quality_gate',
    dependsOn: ['lint_typecheck'],
    condition: 'on_success',
    command: 'pnpm',
    args: ['test'],
    timeoutMs: 60_000,
    maxRetries: 1,
    artifactPaths: [],
  },
  {
    stepKey: 'release_gate',
    name: 'Release Approval',
    kind: 'manual_approval',
    dependsOn: ['unit_tests'],
    condition: 'on_success',
    args: [],
    timeoutMs: 30_000,
    maxRetries: 0,
    approvalMessage: 'Verify quality gates before shipping.',
    artifactPaths: [],
  },
];

const TEMPLATE_AGENT_REVIEW: readonly WorkflowStepSpec[] = [
  {
    stepKey: 'diff_review',
    name: 'Agent Diff Review',
    kind: 'agent_turn',
    dependsOn: [],
    condition: 'on_success',
    args: [],
    timeoutMs: 60_000,
    maxRetries: 0,
    runtimeId: 'codex',
    prompt: 'Review unstaged repository changes for edge cases and strict TypeScript safety.',
    artifactPaths: [],
  },
  {
    stepKey: 'verify_tests',
    name: 'Verification Gate',
    kind: 'quality_gate',
    dependsOn: ['diff_review'],
    condition: 'on_success',
    command: 'pnpm',
    args: ['check'],
    timeoutMs: 120_000,
    maxRetries: 0,
    artifactPaths: [],
  },
];

const TEMPLATE_BLANK: readonly WorkflowStepSpec[] = [
  {
    stepKey: 'step_1',
    name: 'Initial Command',
    kind: 'command',
    dependsOn: [],
    condition: 'on_success',
    command: 'echo',
    args: ['ready'],
    timeoutMs: 30_000,
    maxRetries: 0,
    artifactPaths: [],
  },
];

function sanitizeStepSpec(step: WorkflowStepSpec): WorkflowStepSpec {
  return {
    stepKey: step.stepKey,
    name: step.name,
    kind: step.kind,
    dependsOn: [...step.dependsOn],
    condition: step.condition,
    args: [...step.args],
    timeoutMs: step.timeoutMs,
    maxRetries: step.maxRetries,
    artifactPaths: [...step.artifactPaths],
    ...(step.command ? { command: step.command } : {}),
    ...(step.cwdRelative ? { cwdRelative: step.cwdRelative } : {}),
    ...(step.runtimeId ? { runtimeId: step.runtimeId } : {}),
    ...(step.prompt ? { prompt: step.prompt } : {}),
    ...(step.approvalMessage ? { approvalMessage: step.approvalMessage } : {}),
  };
}

function computeDagLayout(
  steps: readonly WorkflowStepSpec[],
): Record<string, { readonly x: number; readonly y: number }> {
  const byKey = new Map(steps.map((s) => [s.stepKey, s]));
  const depthMemo = new Map<string, number>();

  function getDepth(key: string, visiting: Set<string>): number {
    const cached = depthMemo.get(key);
    if (cached !== undefined) return cached;
    if (visiting.has(key)) return 0;
    visiting.add(key);
    const step = byKey.get(key);
    let maxParent = -1;
    if (step) {
      for (const dep of step.dependsOn) {
        if (byKey.has(dep)) {
          maxParent = Math.max(maxParent, getDepth(dep, visiting));
        }
      }
    }
    visiting.delete(key);
    const depth = maxParent + 1;
    depthMemo.set(key, depth);
    return depth;
  }

  const colBuckets = new Map<number, WorkflowStepSpec[]>();
  for (const s of steps) {
    const depth = getDepth(s.stepKey, new Set());
    const bucket = colBuckets.get(depth) ?? [];
    bucket.push(s);
    colBuckets.set(depth, bucket);
  }

  const out: Record<string, { readonly x: number; readonly y: number }> = {};
  for (const [col, list] of colBuckets.entries()) {
    list.forEach((step, row) => {
      out[step.stepKey] = {
        x: CANVAS_PAD_X + col * (NODE_W + COL_GAP),
        y: CANVAS_PAD_Y + row * (NODE_H + ROW_GAP),
      };
    });
  }
  return out;
}

function createsCycle(
  steps: readonly WorkflowStepSpec[],
  sourceKey: string,
  candidateDepKey: string,
): boolean {
  if (sourceKey === candidateDepKey) return true;
  const byKey = new Map(steps.map((s) => [s.stepKey, s]));
  const visited = new Set<string>();
  const stack = [candidateDepKey];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || visited.has(cur)) continue;
    if (cur === sourceKey) return true;
    visited.add(cur);
    const st = byKey.get(cur);
    if (st) {
      for (const d of st.dependsOn) {
        stack.push(d);
      }
    }
  }
  return false;
}

export function WorkflowCanvasView(props: WorkflowCanvasViewProps): React.ReactElement {
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>([]);
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRun[]>([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(null);

  const [wfName, setWfName] = useState('Quality Gate Flow');
  const [wfCron, setWfCron] = useState('');
  const [steps, setSteps] = useState<WorkflowStepSpec[]>(() =>
    TEMPLATE_CI_GATE.map((s) => sanitizeStepSpec(s)),
  );
  const [selectedStepKey, setSelectedStepKey] = useState<string>('lint_typecheck');
  const [inspectorTab, setInspectorTab] = useState<'step' | 'runs'>('step');

  const [zoom, setZoom] = useState(1);
  const [dragOffsets, setDragOffsets] = useState<Record<string, { readonly x: number; readonly y: number }>>({});
  const [jsonOpen, setJsonOpen] = useState(false);
  const [jsonDraft, setJsonDraft] = useState('');
  const [saving, setSaving] = useState(false);

  const dragRef = useRef<{
    readonly stepKey: string;
    readonly startX: number;
    readonly startY: number;
    readonly originX: number;
    readonly originY: number;
  } | null>(null);

  async function refreshWorkflows(): Promise<void> {
    if (!props.api || !props.project) return;
    try {
      const [wfList, runList] = await Promise.all([
        props.api.listWorkflows(props.project.id),
        props.api.listWorkflowRuns(props.project.id),
      ]);
      setWorkflows(wfList);
      setWorkflowRuns(runList);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    setWorkflows([]);
    setWorkflowRuns([]);
    setSelectedWorkflowId(null);
    if (props.api && props.project) {
      void refreshWorkflows();
    }
  }, [props.api, props.project?.id]);

  function loadWorkflowIntoDraft(wf: WorkflowDefinition): void {
    setSelectedWorkflowId(wf.id);
    setWfName(wf.name);
    const sched = wf.triggers.find((t) => t.kind === 'schedule');
    setWfCron(sched?.cron ?? '');
    const cloned = wf.steps.map((s) => sanitizeStepSpec(s));
    setSteps(cloned);
    setSelectedStepKey(cloned[0]?.stepKey ?? '');
    setDragOffsets({});
    setJsonDraft(JSON.stringify(cloned, null, 2));
  }

  function applyTemplate(name: string, template: readonly WorkflowStepSpec[]): void {
    const cloned = template.map((s) => sanitizeStepSpec(s));
    setSelectedWorkflowId(null);
    setWfName(name);
    setWfCron('');
    setSteps(cloned);
    setSelectedStepKey(cloned[0]?.stepKey ?? '');
    setDragOffsets({});
    setJsonDraft(JSON.stringify(cloned, null, 2));
  }

  const basePositions = useMemo(() => computeDagLayout(steps), [steps]);

  const nodePositions = useMemo(() => {
    const merged: Record<string, { readonly x: number; readonly y: number }> = {};
    for (const st of steps) {
      const base = basePositions[st.stepKey] ?? { x: CANVAS_PAD_X, y: CANVAS_PAD_Y };
      const off = dragOffsets[st.stepKey];
      merged[st.stepKey] = off
        ? { x: Math.max(16, base.x + off.x), y: Math.max(16, base.y + off.y) }
        : base;
    }
    return merged;
  }, [steps, basePositions, dragOffsets]);

  const canvasBounds = useMemo(() => {
    let maxX = 640;
    let maxY = 400;
    for (const pos of Object.values(nodePositions)) {
      maxX = Math.max(maxX, pos.x + NODE_W + 24);
      maxY = Math.max(maxY, pos.y + NODE_H + 80);
    }
    return { width: maxX, height: maxY };
  }, [nodePositions]);

  useEffect(() => {
    function onMove(e: MouseEvent): void {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = (e.clientX - drag.startX) / zoom;
      const dy = (e.clientY - drag.startY) / zoom;
      setDragOffsets((prev) => ({
        ...prev,
        [drag.stepKey]: { x: drag.originX + dx, y: drag.originY + dy },
      }));
    }
    function onUp(): void {
      dragRef.current = null;
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [zoom]);

  const latestRunForSelected = useMemo(
    () =>
      selectedWorkflowId
        ? workflowRuns.find((r) => r.workflowId === selectedWorkflowId) ?? null
        : null,
    [selectedWorkflowId, workflowRuns],
  );

  const selectedStep = useMemo(
    () => steps.find((s) => s.stepKey === selectedStepKey) ?? null,
    [steps, selectedStepKey],
  );

  function addStepOfKind(kind: WorkflowStepKind): void {
    const idx = steps.length + 1;
    const key = `${kind.slice(0, 4)}_${idx}`;
    const defaultRuntime =
      props.agents.find((a) => a.health.status === 'ready')?.runtimeId ??
      props.agents[0]?.runtimeId ??
      'codex';
    const next: WorkflowStepSpec = {
      stepKey: key,
      name:
        kind === 'command'
          ? `Command Step ${idx}`
          : kind === 'quality_gate'
            ? `Quality Gate ${idx}`
            : kind === 'manual_approval'
              ? `Manual Approval ${idx}`
              : `Agent Turn ${idx}`,
      kind,
      dependsOn: selectedStep ? [selectedStep.stepKey] : [],
      condition: 'on_success',
      args: kind === 'command' || kind === 'quality_gate' ? ['test'] : [],
      timeoutMs: 30_000,
      maxRetries: 0,
      artifactPaths: [],
      ...(kind === 'command' || kind === 'quality_gate' ? { command: 'pnpm' } : {}),
      ...(kind === 'agent_turn'
        ? {
            runtimeId: defaultRuntime,
            prompt: 'Inspect the repository changes and summarize risk.',
          }
        : {}),
      ...(kind === 'manual_approval'
        ? { approvalMessage: 'Approve workflow continuation.' }
        : {}),
    };
    const updated = [...steps, next];
    setSteps(updated);
    setSelectedStepKey(key);
    setInspectorTab('step');
    setJsonDraft(JSON.stringify(updated, null, 2));
  }

  function updateSelectedStep(patch: Partial<WorkflowStepSpec>): void {
    if (!selectedStep) return;
    const targetKey = selectedStep.stepKey;
    const nextSteps = steps.map((st) => {
      if (st.stepKey !== targetKey) return st;
      return sanitizeStepSpec({ ...st, ...patch });
    });
    setSteps(nextSteps);
    if (patch.stepKey) {
      setSelectedStepKey(patch.stepKey);
    }
    setJsonDraft(JSON.stringify(nextSteps, null, 2));
  }

  function removeSelectedStep(): void {
    if (!selectedStep || steps.length <= 1) return;
    const removedKey = selectedStep.stepKey;
    const filtered = steps
      .filter((s) => s.stepKey !== removedKey)
      .map((s) => ({
        ...s,
        dependsOn: s.dependsOn.filter((d) => d !== removedKey),
      }));
    setSteps(filtered);
    setSelectedStepKey(filtered[0]?.stepKey ?? '');
    setJsonDraft(JSON.stringify(filtered, null, 2));
  }

  async function handleSaveWorkflow(): Promise<WorkflowDefinition | null> {
    if (!props.api || !props.project || !wfName.trim() || steps.length === 0) return null;
    setSaving(true);
    try {
      const cronVal = wfCron.trim();
      const triggers =
        cronVal.length > 0
          ? [{ kind: 'manual' as const }, { kind: 'schedule' as const, cron: cronVal }]
          : [{ kind: 'manual' as const }];
      const created = await props.api.createWorkflow(props.project.id, {
        name: wfName.trim(),
        description: '',
        enabled: true,
        triggers,
        steps: steps.map((s) => sanitizeStepSpec(s)),
      });
      setWorkflows((prev) => [created, ...prev]);
      setSelectedWorkflowId(created.id);
      return created;
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function handleTriggerRun(workflowId?: string): Promise<void> {
    if (!props.api) return;
    let targetId = workflowId ?? selectedWorkflowId;
    if (!targetId) {
      const saved = await handleSaveWorkflow();
      targetId = saved?.id ?? null;
    }
    if (!targetId) return;
    try {
      const res = await props.api.triggerWorkflowRun(targetId, { triggerKind: 'manual' });
      setWorkflowRuns((prev) => [res.run, ...prev.filter((r) => r.id !== res.run.id)]);
      setInspectorTab('runs');
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err));
    }
  }

  if (!props.project) {
    return (
      <div className="empty-center">
        <IconWorkflow size={22} />
        <span>Select a workspace repository to design &amp; run Visual Workflow DAGs.</span>
      </div>
    );
  }

  return (
    <div className="wf-studio">
      <aside className="wf-rail" aria-label="Saved workflows">
        <div className="wf-rail-hdr">
          <span className="section-label">WORKFLOWS ({workflows.length})</span>
          <div className="header-actions">
            <button
              type="button"
              className="icon-btn"
              title="Refresh workflows"
              aria-label="Refresh workflows"
              onClick={() => void refreshWorkflows()}
            >
              <IconRefresh size={12} />
            </button>
            <button
              type="button"
              className="btn-ghost btn-xs"
              onClick={() => applyTemplate('Blank Flow', TEMPLATE_BLANK)}
            >
              <IconPlus size={11} />
              New
            </button>
          </div>
        </div>

        <div className="wf-presets-row">
          <button
            type="button"
            className="btn-ghost btn-xs"
            onClick={() => applyTemplate('CI Quality Gate', TEMPLATE_CI_GATE)}
          >
            CI Gate
          </button>
          <button
            type="button"
            className="btn-ghost btn-xs"
            onClick={() => applyTemplate('Agent Review Flow', TEMPLATE_AGENT_REVIEW)}
          >
            Agent Review
          </button>
        </div>

        <div className="wf-rail-list">
          {workflows.length === 0 ? (
            <div className="sb-empty-hint">
              No saved workflows yet. Customize the canvas &amp; click Save.
            </div>
          ) : (
            workflows.map((wf) => {
              const isAct = wf.id === selectedWorkflowId;
              return (
                <div key={wf.id} className={`wf-rail-card ${isAct ? 'active' : ''}`}>
                  <button
                    type="button"
                    className="wf-rail-select"
                    onClick={() => loadWorkflowIntoDraft(wf)}
                  >
                    <div className="wf-rail-title">{wf.name}</div>
                    <div className="wf-rail-meta mono">
                      v{wf.version} · {wf.steps.length} steps
                    </div>
                  </button>
                  <div className="wf-rail-actions">
                    <button
                      type="button"
                      className="icon-btn"
                      title="Run workflow now"
                      aria-label={`Run ${wf.name}`}
                      onClick={() => void handleTriggerRun(wf.id)}
                    >
                      <IconPlay size={11} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn danger"
                      title="Delete workflow"
                      aria-label={`Delete ${wf.name}`}
                      onClick={() => {
                        if (!props.api) return;
                        void props.api
                          .deleteWorkflow(wf.id)
                          .then(() => {
                            setWorkflows((prev) => prev.filter((item) => item.id !== wf.id));
                            if (selectedWorkflowId === wf.id) setSelectedWorkflowId(null);
                          })
                          .catch((err: unknown) =>
                            props.onError(err instanceof Error ? err.message : String(err)),
                          );
                      }}
                    >
                      <IconTrash size={11} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      <div className="wf-canvas-wrap">
        <div className="wf-canvas-topbar">
          <div className="wf-canvas-meta">
            <span className="sheet-title">{wfName || 'Untitled Workflow'}</span>
            {selectedWorkflowId ? (
              <span className="status-pill">saved</span>
            ) : (
              <span className="status-pill status-awaiting_approval">draft</span>
            )}
          </div>
          <div className="wf-zoom-controls">
            <button type="button" className="btn-ghost btn-xs mono" onClick={() => setZoom(0.75)}>
              75%
            </button>
            <button type="button" className="btn-ghost btn-xs mono" onClick={() => setZoom(1)}>
              100%
            </button>
            <button type="button" className="btn-ghost btn-xs mono" onClick={() => setZoom(1.25)}>
              125%
            </button>
            <button
              type="button"
              className="btn-ghost btn-xs"
              onClick={() => {
                setZoom(1);
                setDragOffsets({});
              }}
            >
              Reset
            </button>
          </div>
        </div>

        <div className="wf-canvas-scroll">
          <div
            className="wf-canvas-stage"
            style={{
              width: `${canvasBounds.width * zoom}px`,
              height: `${canvasBounds.height * zoom}px`,
            }}
          >
            <div
              className="wf-canvas-scaled"
              style={{
                width: `${canvasBounds.width}px`,
                height: `${canvasBounds.height}px`,
                transform: `scale(${zoom})`,
                transformOrigin: '0 0',
              }}
            >
              <svg
                className="wf-svg-layer"
                width={canvasBounds.width}
                height={canvasBounds.height}
                aria-hidden="true"
              >
                <defs>
                  <pattern id="wf-dot-grid" width="20" height="20" patternUnits="userSpaceOnUse">
                    <circle cx="1.5" cy="1.5" r="1" fill="var(--line-subtle)" />
                  </pattern>
                </defs>
                <rect width={canvasBounds.width} height={canvasBounds.height} fill="url(#wf-dot-grid)" />

                {steps.flatMap((st) =>
                  st.dependsOn.map((depKey) => {
                    const from = nodePositions[depKey];
                    const to = nodePositions[st.stepKey];
                    if (!from || !to) return null;
                    const x1 = from.x + NODE_W;
                    const y1 = from.y + NODE_H / 2;
                    const x2 = to.x;
                    const y2 = to.y + NODE_H / 2;
                    const curve = Math.max(48, Math.abs(x2 - x1) * 0.45);
                    const isHighlighted =
                      selectedStepKey === st.stepKey || selectedStepKey === depKey;
                    return (
                      <path
                        key={`${depKey}->${st.stepKey}`}
                        d={`M ${x1} ${y1} C ${x1 + curve} ${y1}, ${x2 - curve} ${y2}, ${x2} ${y2}`}
                        fill="none"
                        stroke={isHighlighted ? 'var(--brand)' : 'var(--line-strong)'}
                        strokeWidth={isHighlighted ? 2.2 : 1.5}
                      />
                    );
                  }),
                )}
              </svg>

              {steps.map((st) => {
                const pos = nodePositions[st.stepKey] ?? { x: CANVAS_PAD_X, y: CANVAS_PAD_Y };
                const isSelected = st.stepKey === selectedStepKey;
                const runStep = latestRunForSelected?.steps.find((rs) => rs.stepKey === st.stepKey);
                const summary =
                  st.kind === 'agent_turn'
                    ? `${st.runtimeId ?? 'agent'}`
                    : st.kind === 'manual_approval'
                      ? 'Human review gate'
                      : `${st.command ?? 'cmd'} ${st.args.join(' ')}`.trim();

                return (
                  <div
                    key={st.stepKey}
                    role="button"
                    tabIndex={0}
                    className={`wf-node ${isSelected ? 'selected' : ''} ${st.kind === 'manual_approval' ? 'wf-node-gate' : ''}`}
                    style={{ left: `${pos.x}px`, top: `${pos.y}px`, width: `${NODE_W}px`, height: `${NODE_H}px` }}
                    onMouseDown={(e) => {
                      setSelectedStepKey(st.stepKey);
                      setInspectorTab('step');
                      const curOff = dragOffsets[st.stepKey] ?? { x: 0, y: 0 };
                      dragRef.current = {
                        stepKey: st.stepKey,
                        startX: e.clientX,
                        startY: e.clientY,
                        originX: curOff.x,
                        originY: curOff.y,
                      };
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedStepKey(st.stepKey);
                      }
                    }}
                  >
                    <span className="wf-socket wf-socket-in" />
                    <span className="wf-socket wf-socket-out" />
                    <div className="wf-node-hdr">
                      <span className="wf-step-idx mono">
                        STEP {String(steps.indexOf(st) + 1).padStart(2, '0')}
                      </span>
                      {runStep ? (
                        <span className={`wf-step-state mono st-${runStep.status}`}>
                          ● {runStep.status}
                        </span>
                      ) : (
                        <span className="wf-step-state mono muted">
                          {st.kind === 'manual_approval' ? 'gate' : st.condition}
                        </span>
                      )}
                    </div>
                    <div className="wf-node-head-v4">
                      <span className="wf-node-ic" aria-hidden="true">
                        {st.kind === 'quality_gate' ? (
                          <IconCheck size={12} />
                        ) : st.kind === 'manual_approval' ? (
                          <IconShield size={12} />
                        ) : st.kind === 'agent_turn' ? (
                          <IconCpu size={12} />
                        ) : (
                          <IconTerminal size={12} />
                        )}
                      </span>
                      <span className="wf-node-title">{st.name}</span>
                    </div>
                    <div className="wf-node-sub mono">
                      {st.stepKey} · {summary}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {!jsonOpen ? (
            <div className="wf-trace-strip" aria-label="Live workflow step trace">
              <div className="wf-trace-head">
                <div className="wf-trace-hl">
                  <IconTerminal size={12} />
                  <span>
                    Live Run Trace · {selectedStep ? selectedStep.name : 'Workflow'}
                  </span>
                  <span className="mono muted" style={{ fontSize: '10.5px', fontWeight: 400 }}>
                    Seatbelt enforced · {steps.length} steps
                  </span>
                </div>
                <button
                  type="button"
                  className="btn-ghost btn-xs"
                  onClick={() => setInspectorTab('runs')}
                >
                  Open runs →
                </button>
              </div>
              <div className="wf-trace-body mono">
                {(() => {
                  const activeRunStep =
                    selectedStep && latestRunForSelected
                      ? latestRunForSelected.steps.find((rs) => rs.stepKey === selectedStep.stepKey)
                      : undefined;
                  if (activeRunStep) {
                    return (
                      <>
                        <div className="wf-trace-line">
                          <span className="muted">status:</span>{' '}
                          <span className={`wf-step-state st-${activeRunStep.status}`}>
                            ● {activeRunStep.status}
                          </span>{' '}
                          <span className="muted">
                            · attempt {activeRunStep.attempt}
                            {activeRunStep.exitCode !== undefined && activeRunStep.exitCode !== null
                              ? ` · exit ${activeRunStep.exitCode}`
                              : ''}
                          </span>
                        </div>
                        {activeRunStep.output ? (
                          <div className="wf-trace-line wf-trace-out">{activeRunStep.output}</div>
                        ) : activeRunStep.error ? (
                          <div className="wf-trace-line" style={{ color: 'var(--danger)' }}>
                            {activeRunStep.error}
                          </div>
                        ) : (
                          <div className="wf-trace-line muted">Waiting for step output…</div>
                        )}
                      </>
                    );
                  }
                  if (selectedStep) {
                    return (
                      <>
                        <div className="wf-trace-line">
                          <span className="muted">$</span>{' '}
                          {selectedStep.command
                            ? `${selectedStep.command} ${selectedStep.args.join(' ')}`
                            : selectedStep.kind === 'manual_approval'
                              ? `approval gate — ${selectedStep.approvalMessage ?? 'Manual review required'}`
                              : selectedStep.prompt ?? `step ${selectedStep.stepKey}`}
                        </div>
                        <div className="wf-trace-line muted">
                          preflight ready · kind={selectedStep.kind} · condition={selectedStep.condition} · timeout={selectedStep.timeoutMs}ms · retries={selectedStep.maxRetries}
                        </div>
                      </>
                    );
                  }
                  return <div className="wf-trace-line muted">Select a DAG step to inspect live execution trace.</div>;
                })()}
              </div>
            </div>
          ) : null}
        </div>

        {jsonOpen ? (
          <div className="wf-json-drawer">
            <div className="item-row">
              <span className="section-label">RAW WORKFLOW STEPS JSON</span>
              <div className="header-actions">
                <button
                  type="button"
                  className="btn-cta btn-xs"
                  onClick={() => {
                    try {
                      const parsed = JSON.parse(jsonDraft) as WorkflowStepSpec[];
                      if (!Array.isArray(parsed) || parsed.length === 0) {
                        throw new Error('Workflow steps JSON must be a non-empty array');
                      }
                      const sanitized = parsed.map((s) => sanitizeStepSpec(s));
                      setSteps(sanitized);
                      if (sanitized[0]) setSelectedStepKey(sanitized[0].stepKey);
                      setJsonOpen(false);
                    } catch (err) {
                      props.onError(err instanceof Error ? err.message : 'Invalid JSON');
                    }
                  }}
                >
                  Apply JSON
                </button>
                <button type="button" className="btn-ghost btn-xs" onClick={() => setJsonOpen(false)}>
                  Close
                </button>
              </div>
            </div>
            <textarea
              aria-label="Raw workflow steps JSON"
              className="mono"
              rows={7}
              value={jsonDraft}
              onChange={(e) => setJsonDraft(e.target.value)}
            />
          </div>
        ) : null}

        <div className="wf-dock">
          <button type="button" className="btn-ghost btn-xs" onClick={() => addStepOfKind('command')}>
            + Command
          </button>
          <button type="button" className="btn-ghost btn-xs" onClick={() => addStepOfKind('quality_gate')}>
            + Quality Gate
          </button>
          <button type="button" className="btn-ghost btn-xs" onClick={() => addStepOfKind('manual_approval')}>
            + Approval
          </button>
          <button type="button" className="btn-ghost btn-xs" onClick={() => addStepOfKind('agent_turn')}>
            + Agent
          </button>
          <span className="wf-dock-sep" />
          <button
            type="button"
            className={`btn-ghost btn-xs mono ${jsonOpen ? 'active' : ''}`}
            onClick={() => {
              setJsonDraft(JSON.stringify(steps, null, 2));
              setJsonOpen((prev) => !prev);
            }}
          >
            JSON
          </button>
          <button
            type="button"
            className="btn-secondary btn-xs"
            disabled={saving || !wfName.trim() || steps.length === 0}
            onClick={() => void handleSaveWorkflow()}
          >
            {saving ? 'Saving...' : 'Save Workflow'}
          </button>
          <button
            type="button"
            className="btn-cta btn-xs"
            disabled={steps.length === 0}
            onClick={() => void handleTriggerRun()}
          >
            <IconPlay size={11} />
            Run Now
          </button>
        </div>
      </div>

      <aside className="wf-inspector" aria-label="Workflow inspector">
        <div className="wf-inspector-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={inspectorTab === 'step'}
            className={`tab-btn ${inspectorTab === 'step' ? 'active' : ''}`}
            onClick={() => setInspectorTab('step')}
          >
            Step Inspector
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={inspectorTab === 'runs'}
            className={`tab-btn ${inspectorTab === 'runs' ? 'active' : ''}`}
            onClick={() => setInspectorTab('runs')}
          >
            Runs ({workflowRuns.length})
          </button>
        </div>

        <div className="wf-inspector-body">
          {inspectorTab === 'step' ? (
            <>
              <div className="wf-inspector-group">
                <span className="section-label">DEFINITION</span>
                <label className="wf-field">
                  <span>Workflow Name</span>
                  <input value={wfName} onChange={(e) => setWfName(e.target.value)} />
                </label>
                <label className="wf-field">
                  <span>Cron Schedule (optional)</span>
                  <input
                    className="mono"
                    placeholder="e.g. 0 9 * * *"
                    value={wfCron}
                    onChange={(e) => setWfCron(e.target.value)}
                  />
                </label>
              </div>

              {selectedStep ? (
                <div className="wf-inspector-group">
                  <div className="item-row">
                    <span className="section-label">SELECTED STEP</span>
                    {steps.length > 1 ? (
                      <button type="button" className="btn-danger btn-xs" onClick={removeSelectedStep}>
                        Remove
                      </button>
                    ) : null}
                  </div>
                  <label className="wf-field">
                    <span>Display Name</span>
                    <input
                      value={selectedStep.name}
                      onChange={(e) => updateSelectedStep({ name: e.target.value })}
                    />
                  </label>
                  <label className="wf-field">
                    <span>Step Key</span>
                    <input
                      className="mono"
                      value={selectedStep.stepKey}
                      onChange={(e) =>
                        updateSelectedStep({
                          stepKey: e.target.value.replace(/[^a-zA-Z0-9_-]/g, '_'),
                        })
                      }
                    />
                  </label>
                  <div className="wf-field-row">
                    <label className="wf-field">
                      <span>Kind</span>
                      <select
                        value={selectedStep.kind}
                        onChange={(e) =>
                          updateSelectedStep({ kind: e.target.value as WorkflowStepKind })
                        }
                      >
                        <option value="command">command</option>
                        <option value="quality_gate">quality_gate</option>
                        <option value="manual_approval">manual_approval</option>
                        <option value="agent_turn">agent_turn</option>
                      </select>
                    </label>
                    <label className="wf-field">
                      <span>Condition</span>
                      <select
                        value={selectedStep.condition}
                        onChange={(e) =>
                          updateSelectedStep({
                            condition: e.target.value as WorkflowStepCondition,
                          })
                        }
                      >
                        <option value="on_success">on_success</option>
                        <option value="on_failure">on_failure</option>
                        <option value="always">always</option>
                      </select>
                    </label>
                  </div>

                  {selectedStep.kind === 'command' || selectedStep.kind === 'quality_gate' ? (
                    <>
                      <label className="wf-field">
                        <span>Command</span>
                        <input
                          className="mono"
                          value={selectedStep.command ?? ''}
                          onChange={(e) =>
                            updateSelectedStep(
                              e.target.value ? { command: e.target.value } : {},
                            )
                          }
                        />
                      </label>
                      <label className="wf-field">
                        <span>Args (space-separated)</span>
                        <input
                          className="mono"
                          value={selectedStep.args.join(' ')}
                          onChange={(e) =>
                            updateSelectedStep({
                              args: e.target.value
                                .split(/\s+/u)
                                .map((s) => s.trim())
                                .filter(Boolean),
                            })
                          }
                        />
                      </label>
                      <div className="wf-field-row">
                        <label className="wf-field">
                          <span>Timeout (ms)</span>
                          <input
                            type="number"
                            min={500}
                            max={600000}
                            value={selectedStep.timeoutMs}
                            onChange={(e) =>
                              updateSelectedStep({
                                timeoutMs: Math.max(500, Number(e.target.value) || 30_000),
                              })
                            }
                          />
                        </label>
                        <label className="wf-field">
                          <span>Max Retries</span>
                          <input
                            type="number"
                            min={0}
                            max={5}
                            value={selectedStep.maxRetries}
                            onChange={(e) =>
                              updateSelectedStep({
                                maxRetries: Math.min(5, Math.max(0, Number(e.target.value) || 0)),
                              })
                            }
                          />
                        </label>
                      </div>
                    </>
                  ) : null}

                  {selectedStep.kind === 'agent_turn' ? (
                    <>
                      <label className="wf-field">
                        <span>Runtime</span>
                        <select
                          value={selectedStep.runtimeId ?? props.agents[0]?.runtimeId ?? 'codex'}
                          onChange={(e) => updateSelectedStep({ runtimeId: e.target.value })}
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
                      </label>
                      <label className="wf-field">
                        <span>Agent Prompt</span>
                        <textarea
                          rows={3}
                          value={selectedStep.prompt ?? ''}
                          onChange={(e) => updateSelectedStep({ prompt: e.target.value })}
                        />
                      </label>
                    </>
                  ) : null}

                  {selectedStep.kind === 'manual_approval' ? (
                    <label className="wf-field">
                      <span>Approval Prompt</span>
                      <textarea
                        rows={2}
                        value={selectedStep.approvalMessage ?? ''}
                        onChange={(e) => updateSelectedStep({ approvalMessage: e.target.value })}
                      />
                    </label>
                  ) : null}

                  <div className="wf-field">
                    <span>Depends On</span>
                    <div className="wf-dep-list">
                      {steps
                        .filter((other) => other.stepKey !== selectedStep.stepKey)
                        .map((other) => {
                          const checked = selectedStep.dependsOn.includes(other.stepKey);
                          const disabled =
                            !checked && createsCycle(steps, selectedStep.stepKey, other.stepKey);
                          return (
                            <label key={other.stepKey} className="checkbox-label">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={disabled}
                                onChange={(e) => {
                                  const nextDeps = e.target.checked
                                    ? [...selectedStep.dependsOn, other.stepKey]
                                    : selectedStep.dependsOn.filter((d) => d !== other.stepKey);
                                  updateSelectedStep({ dependsOn: nextDeps });
                                }}
                              />
                              <span className="mono">{other.stepKey}</span>
                            </label>
                          );
                        })}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="sb-empty-hint">Click a node on the canvas to inspect it.</div>
              )}
            </>
          ) : (
            <div className="wf-runs-list">
              {workflowRuns.length === 0 ? (
                <div className="sb-empty-hint">No workflow runs executed yet.</div>
              ) : (
                workflowRuns.map((wfr) => (
                  <div key={wfr.id} className="studio-card">
                    <div className="item-row">
                      <div className="header-actions">
                        <span className={`status-pill status-${wfr.status}`}>{wfr.status}</span>
                        <strong className="mono">{wfr.id.slice(0, 12)}</strong>
                      </div>
                      {wfr.status === 'queued' ||
                      wfr.status === 'running' ||
                      wfr.status === 'awaiting_approval' ? (
                        <button
                          type="button"
                          className="btn-danger btn-xs"
                          onClick={() => {
                            if (!props.api) return;
                            void props.api
                              .cancelWorkflowRun(wfr.id)
                              .then((updated) =>
                                setWorkflowRuns((prev) =>
                                  prev.map((item) => (item.id === updated.id ? updated : item)),
                                ),
                              )
                              .catch((err: unknown) =>
                                props.onError(err instanceof Error ? err.message : String(err)),
                              );
                          }}
                        >
                          Cancel
                        </button>
                      ) : null}
                    </div>
                    <div className="item-sub mono">
                      trigger:{wfr.triggerKind} · v{wfr.workflowVersion}
                    </div>
                    {wfr.steps.map((st) => (
                      <div key={st.id} className="wf-run-step">
                        <div className="item-row">
                          <span className="mono">{st.stepKey}</span>
                          <span className={`status-pill status-${st.status}`}>{st.status}</span>
                        </div>
                        <div className="item-sub mono">
                          {st.kind} · attempt {st.attempt}
                          {st.exitCode !== null ? ` · exit=${st.exitCode}` : ''}
                          {st.artifacts.length > 0 ? ` · artifacts=${st.artifacts.length}` : ''}
                        </div>
                        {st.output ? (
                          <pre className="wf-step-out">{st.output.slice(0, 180)}</pre>
                        ) : null}
                        {st.status === 'awaiting_approval' ? (
                          <div className="header-actions">
                            <button
                              type="button"
                              className="btn-cta btn-xs"
                              onClick={() => {
                                if (!props.api) return;
                                void props.api
                                  .resolveWorkflowApproval(wfr.id, st.stepKey, 'approve')
                                  .then((updated) =>
                                    setWorkflowRuns((prev) =>
                                      prev.map((item) => (item.id === updated.id ? updated : item)),
                                    ),
                                  );
                              }}
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              className="btn-danger btn-xs"
                              onClick={() => {
                                if (!props.api) return;
                                void props.api
                                  .resolveWorkflowApproval(
                                    wfr.id,
                                    st.stepKey,
                                    'reject',
                                    'Rejected from Workflow Canvas',
                                  )
                                  .then((updated) =>
                                    setWorkflowRuns((prev) =>
                                      prev.map((item) => (item.id === updated.id ? updated : item)),
                                    ),
                                  );
                              }}
                            >
                              Reject
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
