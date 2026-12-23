import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentDescriptor,
  AgentModelOption,
  AgentReasoningEffort,
  EventEnvelopeV1,
  ImageAttachment,
  ImageMimeType,
  PermissionProfile,
  Project,
  Session,
  SpawnSubAgentInput,
  SubAgentPreset,
  SubAgentPresetId,
  SubAgentRun,
  SubscriptionAccountProfile,
  SubscriptionProviderKind,
} from '@sapcode/contracts';
import type { SendTurnRequestInput } from '../api.js';
import {
  AgentMarkBadge,
  IconArrowUp,
  IconBot,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconFileCode,
  IconGitBranch,
  IconPaperclip,
  IconPlay,
  IconRefresh,
  IconRotateCcw,
  IconShield,
  IconStop,
  IconTerminal,
  IconWorkflow,
  IconWrench,
  IconX,
} from './Icons.js';
import { MarkdownRenderer } from './MarkdownRenderer.js';
import { OnboardingLauncher } from './OnboardingLauncher.js';

interface ChatPanelProps {
  readonly project: Project | null;
  readonly projects: readonly Project[];
  readonly session: Session | null;
  readonly branchName: string | null;
  readonly events: readonly EventEnvelopeV1[];
  readonly agents: readonly AgentDescriptor[];
  readonly onPickProjectFolder: () => Promise<void>;
  readonly onSelectProject: (projectId: string) => void;
  readonly onQuickStartSession: (runtimeId: string, initialPrompt?: string) => Promise<void>;
  readonly onOpenExtensions: () => void;
  readonly onSendTurn: (input: SendTurnRequestInput) => Promise<void>;
  readonly onRespondApproval: (
    approvalId: string,
    actionDigest: string,
    decision: 'allow' | 'deny',
  ) => Promise<void>;
  readonly onCancelSession: () => Promise<void>;
  readonly onRecoverSession: () => Promise<void>;
  readonly onUpdateSessionPolicy: (policyProfile: PermissionProfile) => Promise<void>;
  readonly onHandoffSession: (targetRuntimeId: string) => Promise<void>;
  readonly onForkSession?: () => Promise<void>;
  readonly onListProjectFiles?: () => Promise<string[]>;
  readonly onListAgentModels?: (runtimeId: string) => Promise<AgentModelOption[]>;
  readonly onStartProviderLogin?: (runtimeId: string) => Promise<void>;
  readonly onSteerSession?: (prompt: string) => Promise<void>;
  readonly onRestoreCheckpoint?: (checkpointId: string) => Promise<void>;
  readonly subscriptionAccounts?: readonly SubscriptionAccountProfile[];
  readonly onSwitchSubscriptionAccount?: (
    provider: SubscriptionProviderKind,
    accountId: string | null,
  ) => Promise<void>;
  readonly onOpenFileInEditor?: (relativePath: string) => void;
  readonly failoverEnabled?: boolean;
  readonly failoverChainCount?: number;
  readonly onOpenFailoverSettings?: () => void;
  readonly onAcceptFailoverSuggestion?: (
    runtimeId: string,
    prompt: string,
    model?: string,
    accountId?: string,
  ) => Promise<void>;
  readonly subAgentPresets?: readonly SubAgentPreset[];
  readonly subAgents?: readonly SubAgentRun[];
  readonly onSpawnSubAgent?: (input: SpawnSubAgentInput) => Promise<void>;
  readonly onCancelSubAgent?: (subAgentId: string) => Promise<void>;
  readonly onInspectSubAgentSession?: (childSessionId: string) => void;
}

interface PendingApprovalView {
  readonly approvalId: string;
  readonly actionDigest: string;
  readonly target?: string;
  readonly tool?: string;
  readonly category?: string;
  readonly summary?: string;
  readonly args?: Record<string, unknown>;
}

interface MessageUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly latencyMs?: number;
}

type TimelineItem =
  | {
      readonly kind: 'user';
      readonly id: string;
      readonly seq: number;
      readonly text: string;
      readonly mentionedFiles?: readonly string[];
      readonly attachmentNames?: readonly string[];
      readonly checkpointId?: string;
      readonly steered?: boolean;
    }
  | {
      readonly kind: 'assistant';
      readonly id: string;
      readonly startSeq: number;
      readonly endSeq: number;
      readonly text: string;
      readonly streaming: boolean;
      readonly usage?: MessageUsage;
    }
  | {
      readonly kind: 'tool';
      readonly id: string;
      readonly seq: number;
      readonly label: string;
      readonly completed: boolean;
      readonly payload: Record<string, unknown>;
      readonly callId?: string;
      readonly startedTs?: string;
      readonly durationMs?: number;
      readonly resultPayload?: Record<string, unknown>;
    }
  | { readonly kind: 'error'; readonly id: string; readonly seq: number; readonly text: string }
  | {
      readonly kind: 'failover';
      readonly id: string;
      readonly seq: number;
      readonly fromRuntimeId: string;
      readonly fromAccountId?: string;
      readonly toRuntimeId: string;
      readonly toModel?: string;
      readonly toAccountId?: string;
      readonly reason: string;
      readonly detail?: string;
    };

function extractUsage(payload: Record<string, unknown>): MessageUsage | undefined {
  const raw = payload.usage;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const inputTokens = typeof obj.inputTokens === 'number' ? obj.inputTokens : undefined;
  const outputTokens = typeof obj.outputTokens === 'number' ? obj.outputTokens : undefined;
  const latencyMs = typeof obj.latencyMs === 'number' ? obj.latencyMs : undefined;
  if (inputTokens === undefined && outputTokens === undefined && latencyMs === undefined) {
    return undefined;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(latencyMs !== undefined ? { latencyMs } : {}),
  };
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function extractTextFromEvent(ev: EventEnvelopeV1): string {
  if (typeof ev.payload.text === 'string' && ev.payload.text.length > 0) {
    return ev.payload.text;
  }
  if (typeof ev.payload.delta === 'string' && ev.payload.delta.length > 0) {
    return ev.payload.delta;
  }
  return '';
}

function groupSessionEvents(events: readonly EventEnvelopeV1[], isRunning: boolean): TimelineItem[] {
  const items: TimelineItem[] = [];

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i]!;
    if (ev.type === 'session.status') {
      const fo = ev.payload.failover;
      if (fo && typeof fo === 'object' && !Array.isArray(fo)) {
        const obj = fo as Record<string, unknown>;
        if (typeof obj.fromRuntimeId === 'string' && typeof obj.toRuntimeId === 'string') {
          items.push({
            kind: 'failover',
            id: ev.eventId,
            seq: ev.seq,
            fromRuntimeId: obj.fromRuntimeId,
            ...(typeof obj.fromAccountId === 'string' ? { fromAccountId: obj.fromAccountId } : {}),
            toRuntimeId: obj.toRuntimeId,
            ...(typeof obj.toModel === 'string' ? { toModel: obj.toModel } : {}),
            ...(typeof obj.toAccountId === 'string' ? { toAccountId: obj.toAccountId } : {}),
            reason: typeof obj.reason === 'string' ? obj.reason : 'rate_limit',
            ...(typeof obj.detail === 'string' ? { detail: obj.detail } : {}),
          });
        }
      }
      continue;
    }
    if (ev.type === 'approval.requested' || ev.type === 'approval.resolved') {
      continue;
    }

    if (ev.type === 'message.completed' && ev.payload.role === 'user') {
      const text = extractTextFromEvent(ev) || JSON.stringify(ev.payload);
      const mentionedFiles = Array.isArray(ev.payload.mentionedFiles)
        ? ev.payload.mentionedFiles.filter((v): v is string => typeof v === 'string')
        : undefined;
      const attachmentNames = Array.isArray(ev.payload.attachmentNames)
        ? ev.payload.attachmentNames.filter((v): v is string => typeof v === 'string')
        : undefined;
      const checkpointId =
        typeof ev.payload.checkpointId === 'string' && ev.payload.checkpointId.trim()
          ? ev.payload.checkpointId.trim()
          : undefined;
      const steered = ev.payload.steered === true;
      items.push({
        kind: 'user',
        id: ev.eventId,
        seq: ev.seq,
        text,
        ...(mentionedFiles && mentionedFiles.length > 0 ? { mentionedFiles } : {}),
        ...(attachmentNames && attachmentNames.length > 0 ? { attachmentNames } : {}),
        ...(checkpointId !== undefined ? { checkpointId } : {}),
        ...(steered ? { steered: true } : {}),
      });
      continue;
    }

    if (ev.type === 'error') {
      const msg =
        typeof ev.payload.message === 'string'
          ? ev.payload.message
          : extractTextFromEvent(ev) || JSON.stringify(ev.payload);
      items.push({ kind: 'error', id: ev.eventId, seq: ev.seq, text: msg });
      continue;
    }

    if (ev.type === 'tool.started' || ev.type === 'tool.completed') {
      const rawName =
        typeof ev.payload.tool === 'string'
          ? ev.payload.tool
          : typeof ev.payload.method === 'string'
            ? ev.payload.method
            : ev.type;
      const target = typeof ev.payload.target === 'string' ? ev.payload.target : '';
      const label = target && target !== rawName ? `${rawName} · ${target}` : rawName;
      const callId = typeof ev.payload.callId === 'string' ? ev.payload.callId : undefined;

      if (ev.type === 'tool.completed' && callId) {
        let matchIdx = -1;
        for (let k = items.length - 1; k >= 0; k -= 1) {
          const prev = items[k];
          if (prev && prev.kind === 'tool' && prev.callId === callId && !prev.completed) {
            matchIdx = k;
            break;
          }
        }
        if (matchIdx !== -1) {
          const prev = items[matchIdx] as Extract<TimelineItem, { readonly kind: 'tool' }>;
          const startMs = prev.startedTs ? Date.parse(prev.startedTs) : Number.NaN;
          const endMs = Date.parse(ev.timestamp);
          const durationMs =
            Number.isFinite(startMs) && Number.isFinite(endMs)
              ? Math.max(0, endMs - startMs)
              : undefined;
          items[matchIdx] = {
            ...prev,
            label: label.length > prev.label.length ? label : prev.label,
            completed: true,
            resultPayload: ev.payload,
            ...(durationMs !== undefined ? { durationMs } : {}),
          };
          continue;
        }
      }

      items.push({
        kind: 'tool',
        id: ev.eventId,
        seq: ev.seq,
        label,
        completed: ev.type === 'tool.completed',
        payload: ev.payload,
        ...(callId !== undefined ? { callId } : {}),
        ...(ev.type === 'tool.started' ? { startedTs: ev.timestamp } : {}),
      });
      continue;
    }

    if (ev.type === 'message.delta' || ev.type === 'message.completed') {
      const text = extractTextFromEvent(ev);
      const last = items[items.length - 1];

      if (ev.type === 'message.delta') {
        if (last && last.kind === 'assistant' && last.streaming) {
          items[items.length - 1] = {
            ...last,
            endSeq: ev.seq,
            text: last.text + text,
          };
        } else {
          items.push({
            kind: 'assistant',
            id: ev.eventId,
            startSeq: ev.seq,
            endSeq: ev.seq,
            text,
            streaming: true,
          });
        }
        continue;
      }

      // message.completed for assistant
      const usage = extractUsage(ev.payload);
      if (last && last.kind === 'assistant' && last.streaming) {
        const finalText = text.length > 0 ? text : last.text;
        items[items.length - 1] = {
          ...last,
          endSeq: ev.seq,
          text: finalText,
          streaming: false,
          ...(usage !== undefined ? { usage } : {}),
        };
      } else {
        items.push({
          kind: 'assistant',
          id: ev.eventId,
          startSeq: ev.seq,
          endSeq: ev.seq,
          text: text || JSON.stringify(ev.payload),
          streaming: false,
          ...(usage !== undefined ? { usage } : {}),
        });
      }
    }
  }

  // Only the very last assistant block remains pulsing if session is actively running
  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx]!;
    if (item.kind === 'assistant') {
      const isLast = idx === items.length - 1;
      items[idx] = { ...item, streaming: item.streaming && isLast && isRunning };
    }
  }

  return items;
}

function extractToolFilePath(item: Extract<TimelineItem, { readonly kind: 'tool' }>): string | null {
  const candidates = [
    item.payload.path,
    item.payload.filePath,
    item.resultPayload?.path,
    item.resultPayload?.filePath,
    typeof item.payload.args === 'object' && item.payload.args !== null
      ? (item.payload.args as Record<string, unknown>).path
      : undefined,
    item.payload.target,
  ];
  for (const cand of candidates) {
    if (typeof cand !== 'string') continue;
    const trimmed = cand.trim();
    if (
      !trimmed ||
      trimmed.startsWith('/') ||
      trimmed.startsWith('..') ||
      trimmed.includes('\\') ||
      /\s/u.test(trimmed) ||
      (!trimmed.includes('/') && !trimmed.includes('.'))
    ) {
      continue;
    }
    return trimmed;
  }
  return null;
}

function ToolCallAccordion({
  item,
  onOpenFile,
}: {
  readonly item: Extract<TimelineItem, { readonly kind: 'tool' }>;
  readonly onOpenFile?: (relativePath: string) => void;
}): React.ReactElement {
  const [expanded, setExpanded] = useState(false);
  const failed = item.completed && (item.resultPayload?.ok === false || item.payload.ok === false);
  const detailsPayload = item.resultPayload
    ? { request: item.payload, result: item.resultPayload }
    : item.payload;
  const targetFile = extractToolFilePath(item);
  return (
    <div className="tool-card">
      <div className="tool-header-row">
        <button
          type="button"
          className="tool-summary-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          <span className="header-actions" style={{ gap: '6px' }}>
            {expanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
            <IconWrench size={13} />
            <span className="mono">{item.label}</span>
          </span>
          <span
            className={`status-pill ${
              failed ? 'status-failed' : item.completed ? 'status-succeeded' : 'status-running'
            }`}
          >
            {failed ? 'failed' : item.completed ? 'done' : 'running'}
            {item.durationMs !== undefined ? ` · ${formatDuration(item.durationMs)}` : ''} · #{item.seq}
          </span>
        </button>
        {targetFile && onOpenFile ? (
          <button
            type="button"
            className="btn-secondary btn-xs"
            title={`Open ${targetFile} in editor`}
            onClick={() => onOpenFile(targetFile)}
          >
            <IconFileCode size={11} />
            <span>Open</span>
          </button>
        ) : null}
      </div>
      {expanded ? (
        <pre className="tool-payload-pre">{JSON.stringify(detailsPayload, null, 2)}</pre>
      ) : null}
    </div>
  );
}

const FALLBACK_MODEL_OPTIONS: ReadonlyArray<AgentModelOption> = [
  { id: 'gpt-5.3-codex', name: 'gpt-5.3-codex' },
  { id: 'o3', name: 'o3' },
  { id: 'claude-sonnet-4-6', name: 'claude-sonnet-4-6' },
  { id: 'claude-opus-4-6', name: 'claude-opus-4-6' },
];

export function ChatPanel(props: ChatPanelProps): React.ReactElement {
  const [prompt, setPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [selectedModel, setSelectedModel] = useState('');
  const [selectedEffort, setSelectedEffort] = useState<'' | AgentReasoningEffort>('');
  const [modelsByRuntime, setModelsByRuntime] = useState<Record<string, AgentModelOption[]>>({});
  const [includeContext, setIncludeContext] = useState(true);
  const [handoffRuntime, setHandoffRuntime] = useState('claude');
  const [userScrolledUp, setUserScrolledUp] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showSubAgentDrawer, setShowSubAgentDrawer] = useState(false);
  const [subPreset, setSubPreset] = useState<SubAgentPresetId>('researcher');
  const [subRuntime, setSubRuntime] = useState('');
  const [subPrompt, setSubPrompt] = useState('');
  const [subWorktree, setSubWorktree] = useState(false);
  const [spawningSub, setSpawningSub] = useState(false);
  const [expandedSubId, setExpandedSubId] = useState<string | null>(null);
  const [projectFiles, setProjectFiles] = useState<string[]>([]);
  const [mentionedFiles, setMentionedFiles] = useState<string[]>([]);
  const [mentionState, setMentionState] = useState<{
    readonly query: string;
    readonly replaceStart: number;
    readonly replaceEnd: number;
  } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [attachments, setAttachments] = useState<ImageAttachment[]>([]);
  const streamRef = useRef<HTMLDivElement | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setProjectFiles([]);
    setMentionedFiles([]);
    setMentionState(null);
    setAttachments([]);
    if (props.project && props.onListProjectFiles) {
      void props.onListProjectFiles()
        .then((files) => setProjectFiles(files))
        .catch(() => setProjectFiles([]));
    }
  }, [props.project?.id]);

  const mentionMatches = useMemo(() => {
    if (!mentionState) return [];
    const q = mentionState.query.trim().toLowerCase();
    const list = q
      ? projectFiles.filter((f) => f.toLowerCase().includes(q))
      : projectFiles;
    return list.slice(0, 8);
  }, [mentionState, projectFiles]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionMatches.length, mentionState?.query]);

  function detectMention(value: string, cursor: number): void {
    const before = value.slice(0, cursor);
    const match = before.match(/(?:^|\s)@([^\s@]*)$/u);
    if (!match) {
      setMentionState(null);
      return;
    }
    const query = match[1] ?? '';
    const replaceStart = cursor - query.length - 1;
    setMentionState({ query, replaceStart, replaceEnd: cursor });
    if (projectFiles.length === 0 && props.onListProjectFiles) {
      void props.onListProjectFiles()
        .then((files) => setProjectFiles(files))
        .catch(() => undefined);
    }
  }

  function acceptMention(filePath: string): void {
    if (!mentionState) return;
    const before = prompt.slice(0, mentionState.replaceStart);
    const after = prompt.slice(mentionState.replaceEnd);
    const inserted = `@${filePath} `;
    const nextPrompt = `${before}${inserted}${after}`;
    setPrompt(nextPrompt);
    setMentionedFiles((prev) => (prev.includes(filePath) ? prev : [...prev, filePath]));
    setMentionState(null);
    setTimeout(() => {
      const el = promptRef.current;
      if (el) {
        const pos = before.length + inserted.length;
        el.focus();
        el.setSelectionRange(pos, pos);
      }
    }, 0);
  }

  async function appendImageFiles(files: readonly File[]): Promise<void> {
    const supported = new Set<ImageMimeType>([
      'image/png',
      'image/jpeg',
      'image/webp',
      'image/gif',
    ]);
    const loaded: ImageAttachment[] = [];
    for (const file of files) {
      if (!supported.has(file.type as ImageMimeType)) continue;
      if (file.size > 5 * 1024 * 1024) continue;
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(new Error('Failed to read image'));
        reader.readAsDataURL(file);
      }).catch(() => '');
      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx === -1) continue;
      const dataBase64 = dataUrl.slice(commaIdx + 1);
      if (!dataBase64) continue;
      loaded.push({
        name: file.name || 'image.png',
        mimeType: file.type as ImageMimeType,
        dataBase64,
      });
    }
    if (loaded.length > 0) {
      setAttachments((prev) => [...prev, ...loaded].slice(0, 6));
    }
  }

  async function handleCopyMessage(id: string, text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 1500);
    } catch {
      // Ignore clipboard write errors in restricted contexts
    }
  }

  useEffect(() => {
    const runtimeId = props.session?.runtimeId;
    if (!runtimeId || runtimeId === 'unassigned' || !props.onListAgentModels) return;
    if (modelsByRuntime[runtimeId] !== undefined) return;
    let active = true;
    void props
      .onListAgentModels(runtimeId)
      .then((list) => {
        if (!active) return;
        setModelsByRuntime((prev) => ({ ...prev, [runtimeId]: list }));
      })
      .catch(() => {
        if (!active) return;
        setModelsByRuntime((prev) => ({ ...prev, [runtimeId]: [] }));
      });
    return () => {
      active = false;
    };
  }, [props.session?.runtimeId, props.onListAgentModels, modelsByRuntime]);

  const activeAgent = useMemo(
    () => props.agents.find((a) => a.runtimeId === props.session?.runtimeId),
    [props.agents, props.session?.runtimeId],
  );

  const modelOptions = useMemo(() => {
    const runtimeId = props.session?.runtimeId ?? '';
    const fetched = modelsByRuntime[runtimeId];
    const source = fetched && fetched.length > 0 ? fetched : FALLBACK_MODEL_OPTIONS;
    return [
      { label: 'Default Model', value: '' },
      ...source.map((m) => ({
        label: m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id,
        value: m.id,
      })),
    ];
  }, [props.session?.runtimeId, modelsByRuntime]);

  async function handleRetryPrompt(text: string): Promise<void> {
    if (!props.session || sending || isRunning) return;
    setSending(true);
    try {
      await props.onSendTurn({
        prompt: text,
        includeProjectContext: includeContext,
        ...(selectedModel ? { model: selectedModel } : {}),
        ...(selectedEffort ? { effort: selectedEffort } : {}),
      });
    } finally {
      setSending(false);
    }
  }

  const effectiveHandoffTarget =
    props.agents.some((a) => a.runtimeId === handoffRuntime)
      ? handoffRuntime
      : (props.agents[0]?.runtimeId ?? handoffRuntime);

  const pendingFailoverSuggestion = useMemo(() => {
    if (props.session?.status !== 'paused') return null;
    for (let i = props.events.length - 1; i >= 0; i -= 1) {
      const ev = props.events[i]!;
      if (ev.type !== 'session.status') continue;
      const raw = ev.payload.failoverSuggested;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const obj = raw as Record<string, unknown>;
        if (
          typeof obj.fromRuntimeId === 'string' &&
          typeof obj.toRuntimeId === 'string' &&
          typeof obj.prompt === 'string'
        ) {
          return {
            fromRuntimeId: obj.fromRuntimeId,
            toRuntimeId: obj.toRuntimeId,
            toModel: typeof obj.toModel === 'string' ? obj.toModel : undefined,
            toAccountId: typeof obj.toAccountId === 'string' ? obj.toAccountId : undefined,
            reason: typeof obj.reason === 'string' ? obj.reason : 'rate_limit',
            detail: typeof obj.detail === 'string' ? obj.detail : undefined,
            prompt: obj.prompt,
          };
        }
      }
      if (ev.payload.status === 'running' || ev.payload.status === 'succeeded') {
        break;
      }
    }
    return null;
  }, [props.events, props.session?.status]);

  const isRunning =
    props.session?.status === 'running' || props.session?.status === 'awaiting_approval';

  const timeline = useMemo(
    () => groupSessionEvents(props.events, isRunning),
    [props.events, isRunning],
  );

  const sessionTelemetry = useMemo(() => {
    let turns = 0;
    let totalIn = 0;
    let totalOut = 0;
    for (const item of timeline) {
      if (item.kind === 'assistant') {
        turns += 1;
        if (item.usage) {
          totalIn += item.usage.inputTokens ?? 0;
          totalOut += item.usage.outputTokens ?? 0;
        }
      }
    }
    return { turns, totalIn, totalOut };
  }, [timeline]);

  const pendingApprovals = useMemo<PendingApprovalView[]>(() => {
    const resolvedIds = new Set<string>();
    for (const ev of props.events) {
      if (ev.type === 'approval.resolved' && typeof ev.payload.approvalId === 'string') {
        resolvedIds.add(ev.payload.approvalId);
      }
    }
    const pending: PendingApprovalView[] = [];
    for (const ev of props.events) {
      if (ev.type === 'approval.requested') {
        const approvalId = typeof ev.payload.approvalId === 'string' ? ev.payload.approvalId : '';
        const actionDigest =
          typeof ev.payload.actionDigest === 'string' ? ev.payload.actionDigest : '';
        const target = typeof ev.payload.target === 'string' ? ev.payload.target : undefined;
        const tool = typeof ev.payload.tool === 'string' ? ev.payload.tool : undefined;
        const category = typeof ev.payload.category === 'string' ? ev.payload.category : undefined;
        const summary = typeof ev.payload.summary === 'string' ? ev.payload.summary : undefined;
        const args =
          ev.payload.args && typeof ev.payload.args === 'object' && !Array.isArray(ev.payload.args)
            ? (ev.payload.args as Record<string, unknown>)
            : undefined;
        if (approvalId && actionDigest && !resolvedIds.has(approvalId)) {
          pending.push({
            approvalId,
            actionDigest,
            ...(target !== undefined ? { target } : {}),
            ...(tool !== undefined ? { tool } : {}),
            ...(category !== undefined ? { category } : {}),
            ...(summary !== undefined ? { summary } : {}),
            ...(args !== undefined ? { args } : {}),
          });
        }
      }
    }
    return pending;
  }, [props.events]);

  useEffect(() => {
    setUserScrolledUp(false);
  }, [props.session?.id]);

  useEffect(() => {
    const el = streamRef.current;
    if (!el || userScrolledUp) return;
    el.scrollTop = el.scrollHeight;
  }, [timeline, pendingApprovals.length, userScrolledUp]);

  function handleStreamScroll(): void {
    const el = streamRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setUserScrolledUp(distanceFromBottom > 60);
  }

  function scrollToBottom(): void {
    const el = streamRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    setUserScrolledUp(false);
  }

  async function handleSteer(): Promise<void> {
    const trimmed = prompt.trim();
    if (!trimmed || !props.session || !props.onSteerSession || sending) return;
    setSending(true);
    try {
      await props.onSteerSession(trimmed);
      setPrompt('');
      setUserScrolledUp(false);
    } finally {
      setSending(false);
    }
  }

  async function handleSubmit(e?: React.FormEvent): Promise<void> {
    if (e) e.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed || !props.session || sending) return;

    const subMatch = trimmed.match(
      /^\/subagent\s+(?:(researcher|reviewer|security|tester)\s+)?([\s\S]+)$/iu,
    );
    if (subMatch && props.onSpawnSubAgent) {
      const preset = (subMatch[1]?.toLowerCase() ?? 'researcher') as SubAgentPresetId;
      const taskText = subMatch[2]?.trim() ?? '';
      if (taskText) {
        setSending(true);
        try {
          await props.onSpawnSubAgent({
            presetId: preset,
            prompt: taskText,
            ...(subRuntime ? { runtimeId: subRuntime } : {}),
            ...(subWorktree ? { useIsolatedWorktree: true } : {}),
          });
          setPrompt('');
        } finally {
          setSending(false);
        }
        return;
      }
    }

    if (isRunning && props.onSteerSession && props.session.runtimeId === 'codex') {
      await handleSteer();
      return;
    }
    setSending(true);
    const inlineMentions: string[] = [];
    const tokenMatches = trimmed.matchAll(/@([^\s@]+)/gu);
    for (const m of tokenMatches) {
      const candidate = m[1];
      if (candidate && projectFiles.includes(candidate)) {
        inlineMentions.push(candidate);
      }
    }
    const mergedMentions = Array.from(new Set([...mentionedFiles, ...inlineMentions]));
    try {
      await props.onSendTurn({
        prompt: trimmed,
        includeProjectContext: includeContext,
        ...(selectedModel ? { model: selectedModel } : {}),
        ...(selectedEffort ? { effort: selectedEffort } : {}),
        ...(mergedMentions.length > 0 ? { mentionedFiles: mergedMentions } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      setPrompt('');
      setMentionedFiles([]);
      setMentionState(null);
      setAttachments([]);
      setUserScrolledUp(false);
    } finally {
      setSending(false);
    }
  }

  return (
    <main className="editorial-chat-panel" aria-label="Agent session chat">
      {props.session ? (
        <div className="thread-subbar thread-subbar-v4">
          <div className="ss-l">
            <AgentMarkBadge runtimeId={props.session.runtimeId} size={17} />
            <span className="ss-runtime">{props.session.runtimeId}</span>
            <span className="ss-meta mono">
              {props.session.status}
              {sessionTelemetry.turns > 0 &&
              (sessionTelemetry.totalIn > 0 || sessionTelemetry.totalOut > 0)
                ? ` · ${sessionTelemetry.turns}t (${sessionTelemetry.totalIn}/${sessionTelemetry.totalOut})`
                : ''}
            </span>
          </div>

          <div className="ss-r">
            <label className="ss-ghost-wrap" title="Session permission policy">
              <IconShield size={11} />
              <select
                aria-label="Session policy profile"
                className="ss-ghost-select"
                value={props.session.policyProfile}
                onChange={(e) =>
                  void props.onUpdateSessionPolicy(e.target.value as PermissionProfile)
                }
              >
                <option value="strict">strict</option>
                <option value="balanced">balanced</option>
                <option value="trusted">trusted</option>
                <option value="unrestricted">unrestricted</option>
              </select>
            </label>

            <span className="comp-sep" />

            <select
              aria-label="Handoff target agent"
              className="ss-ghost-select"
              value={effectiveHandoffTarget}
              onChange={(e) => setHandoffRuntime(e.target.value)}
            >
              {props.agents.length === 0 ? (
                <option value="claude">claude</option>
              ) : (
                props.agents.map((a) => (
                  <option key={a.runtimeId} value={a.runtimeId}>
                    → {a.runtimeId}
                  </option>
                ))
              )}
            </select>
            <button
              type="button"
              className="btn-ghost btn-xs ss-ghost-btn"
              onClick={() => void props.onHandoffSession(effectiveHandoffTarget)}
            >
              Handoff
            </button>
            {props.onForkSession ? (
              <button
                type="button"
                className="btn-ghost btn-xs ss-ghost-btn"
                onClick={() => void props.onForkSession?.()}
                title="Fork session into a new branch thread"
              >
                <IconGitBranch size={11} />
                <span>Fork</span>
              </button>
            ) : null}

            {isRunning ? (
              <button
                type="button"
                className="btn-danger-ghost btn-xs"
                onClick={() => void props.onCancelSession()}
              >
                <IconStop size={11} />
                <span>Stop</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div ref={streamRef} className="event-stream" onScroll={handleStreamScroll}>
        {!props.project || !props.session ? (
          <OnboardingLauncher
            project={props.project}
            projects={props.projects}
            agents={props.agents}
            branchName={props.branchName}
            onPickProjectFolder={props.onPickProjectFolder}
            onSelectProject={props.onSelectProject}
            onQuickStartPrompt={props.onQuickStartSession}
            onOpenExtensions={props.onOpenExtensions}
          />
        ) : timeline.length === 0 ? (
          <div className="empty-thread-state">
            <h2 className="panel-title">Ready in {props.project.name}</h2>
            <p className="welcome-sub">
              Ask <strong>{props.session.runtimeId}</strong> to inspect files, edit code, run tests, or stage git changes. Project Context injection is {includeContext ? 'ON' : 'OFF'}.
            </p>
          </div>
        ) : (
          timeline.map((item) => {
            if (item.kind === 'user') {
              return (
                <div key={item.id} className="msg-row">
                  <div className="msg-user">
                    <div className="msg-header">
                      <span className="header-actions" style={{ gap: '6px' }}>
                        <span>You</span>
                        {item.steered ? <span className="tool-chip mono">steered</span> : null}
                      </span>
                      <span className="header-actions" style={{ gap: '6px' }}>
                        <span>#{item.seq}</span>
                        {item.checkpointId && props.onRestoreCheckpoint ? (
                          <button
                            type="button"
                            className="msg-action-btn"
                            title={`Rewind workspace to checkpoint ${item.checkpointId}`}
                            aria-label={`Rewind to checkpoint ${item.checkpointId}`}
                            disabled={sending || isRunning}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Restore workspace to checkpoint before turn #${item.seq} (${item.checkpointId})? Uncommitted changes may be overwritten.`,
                                )
                              ) {
                                void props.onRestoreCheckpoint?.(item.checkpointId!);
                              }
                            }}
                          >
                            <IconRotateCcw size={11} />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="msg-action-btn"
                          title="Retry this prompt"
                          aria-label="Retry prompt"
                          disabled={sending || isRunning}
                          onClick={() => void handleRetryPrompt(item.text)}
                        >
                          <IconRefresh size={11} />
                        </button>
                      </span>
                    </div>
                    <div className="md-p">{item.text}</div>
                    {(item.mentionedFiles && item.mentionedFiles.length > 0) ||
                    (item.attachmentNames && item.attachmentNames.length > 0) ? (
                      <div className="composer-chips-row">
                        {item.mentionedFiles?.map((mf) => (
                          <span key={mf} className="mention-chip mono">
                            @{mf}
                          </span>
                        ))}
                        {item.attachmentNames?.map((an) => (
                          <span key={an} className="attachment-chip mono">
                            {an}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            }
            if (item.kind === 'tool') {
              return (
                <ToolCallAccordion
                  key={item.id}
                  item={item}
                  {...(props.onOpenFileInEditor !== undefined
                    ? { onOpenFile: props.onOpenFileInEditor }
                    : {})}
                />
              );
            }
            if (item.kind === 'error') {
              return (
                <div key={item.id} className="msg-row">
                  <div className="msg-error">
                    <div className="msg-header">
                      <span>Runtime Error</span>
                      <span>#{item.seq}</span>
                    </div>
                    <div className="md-p">{item.text}</div>
                  </div>
                </div>
              );
            }
            if (item.kind === 'failover') {
              return (
                <div key={item.id} className="failover-notice">
                  <div className="fo-l">
                    <span className="failover-tag mono">AUTO-SWITCHED</span>
                    <span className="mono fo-route">
                      {item.fromRuntimeId}
                      {item.fromAccountId ? ` (${item.fromAccountId})` : ''} → {item.toRuntimeId}
                      {item.toModel ? `/${item.toModel}` : ''}
                      {item.toAccountId ? ` (${item.toAccountId})` : ''}
                    </span>
                    <span className="fo-reason mono">{item.reason}</span>
                  </div>
                  {item.detail ? (
                    <span className="item-sub mono" title={item.detail}>
                      #{item.seq}
                    </span>
                  ) : null}
                </div>
              );
            }
            return (
              <div key={item.id} className="msg-row">
                <div className="msg-assistant">
                  <div className="msg-header">
                    <span className="header-actions" style={{ gap: '6px' }}>
                      <span>{props.session?.runtimeId ?? 'Assistant'}</span>
                      {item.streaming ? <span className="msg-streaming-dot" title="Streaming" /> : null}
                      {item.usage ? (
                        <span className="msg-usage-pill mono" title="Session usage">
                          {item.usage.inputTokens ?? 0} in / {item.usage.outputTokens ?? 0} out
                          {item.usage.latencyMs !== undefined
                            ? ` · ${formatDuration(item.usage.latencyMs)}`
                            : ''}
                        </span>
                      ) : null}
                    </span>
                    <span className="header-actions" style={{ gap: '6px' }}>
                      <span>
                        {item.startSeq === item.endSeq
                          ? `#${item.endSeq}`
                          : `#${item.startSeq}-${item.endSeq}`}
                      </span>
                      <button
                        type="button"
                        className="msg-action-btn"
                        title="Copy response"
                        aria-label="Copy response"
                        onClick={() => void handleCopyMessage(item.id, item.text)}
                      >
                        {copiedId === item.id ? <IconCheck size={11} /> : <IconCopy size={11} />}
                      </button>
                    </span>
                  </div>
                  <MarkdownRenderer content={item.text} />
                </div>
              </div>
            );
          })
        )}

        {props.session?.status === 'interrupted_unknown' ? (
          <div className="approval-card" role="alert">
            <div className="approval-title">Session Interrupted by Daemon Restart</div>
            <div className="item-sub">
              This session was active when the Core daemon stopped unexpectedly. Mark it paused or send a new prompt to continue.
            </div>
            <div className="approval-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void props.onRecoverSession()}
              >
                Mark Paused
              </button>
            </div>
          </div>
        ) : null}

        {pendingFailoverSuggestion && props.onAcceptFailoverSuggestion ? (
          <div className="approval-card" role="alert">
            <div className="item-row">
              <div className="approval-title">
                {pendingFailoverSuggestion.fromRuntimeId} hit {pendingFailoverSuggestion.reason} — Switch to{' '}
                {pendingFailoverSuggestion.toRuntimeId}?
              </div>
              <span className="tool-chip mono">{pendingFailoverSuggestion.reason}</span>
            </div>
            {pendingFailoverSuggestion.detail ? (
              <div className="item-sub mono">{pendingFailoverSuggestion.detail}</div>
            ) : null}
            <div className="approval-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={() =>
                  void props.onAcceptFailoverSuggestion?.(
                    pendingFailoverSuggestion.toRuntimeId,
                    pendingFailoverSuggestion.prompt,
                    pendingFailoverSuggestion.toModel,
                    pendingFailoverSuggestion.toAccountId,
                  )
                }
              >
                Switch to {pendingFailoverSuggestion.toRuntimeId}
                {pendingFailoverSuggestion.toModel ? ` (${pendingFailoverSuggestion.toModel})` : ''} &amp; Retry
              </button>
            </div>
          </div>
        ) : null}

        {pendingApprovals.map((apr) => (
          <div key={apr.approvalId} className="approval-card" role="alert">
            <div className="item-row">
              <div className="approval-title">
                {apr.summary ? `Approve Action: ${apr.summary}` : 'Action Approval Required'}
              </div>
              {apr.category ? <span className="tool-chip mono">{apr.category}</span> : null}
            </div>
            <div className="item-sub mono">
              {apr.tool ? `tool: ${apr.tool} · ` : ''}
              {apr.target ? `target: ${apr.target} · ` : ''}ID: {apr.approvalId}
            </div>
            {apr.args ? (
              <pre className="tool-payload-pre">{JSON.stringify(apr.args, null, 2)}</pre>
            ) : null}
            <code className="digest-box" title={apr.actionDigest}>
              Digest: {apr.actionDigest}
            </code>
            <div className="approval-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={() => void props.onRespondApproval(apr.approvalId, apr.actionDigest, 'allow')}
              >
                Allow
              </button>
              <button
                type="button"
                className="btn-danger"
                onClick={() => void props.onRespondApproval(apr.approvalId, apr.actionDigest, 'deny')}
              >
                Deny
              </button>
            </div>
          </div>
        ))}
      </div>

      {userScrolledUp ? (
        <button type="button" className="btn-secondary jump-bottom-btn" onClick={scrollToBottom}>
          ↓ Jump to latest
        </button>
      ) : null}

      {props.session ? (
        <form className="zen-composer-dock" onSubmit={(e) => void handleSubmit(e)}>
          {props.subAgents && props.subAgents.length > 0 ? (
            <div className="subagent-strip" aria-label="Session sub-agents">
              {props.subAgents.slice(0, 4).map((sa) => {
                const expanded = expandedSubId === sa.id;
                return (
                  <div key={sa.id} className="subagent-card">
                    <div className="item-row">
                      <div className="header-actions" style={{ minWidth: 0, gap: '8px' }}>
                        <AgentMarkBadge runtimeId={sa.runtimeId} size={17} />
                        <strong className="mono" style={{ fontSize: '11.5px', color: 'var(--ink-primary)' }}>
                          {sa.role}
                        </strong>
                        <span className="mono muted" style={{ fontSize: '11px' }}>{sa.runtimeId}</span>
                        <span className={`status-pill status-${sa.status}`}>{sa.status}</span>
                        <span className="item-sub" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {sa.title}
                        </span>
                      </div>
                      <div className="header-actions" style={{ gap: '4px', flexShrink: 0 }}>
                        {sa.summary ? (
                          <button
                            type="button"
                            className="btn-ghost btn-xs"
                            onClick={() => setExpandedSubId((cur) => (cur === sa.id ? null : sa.id))}
                          >
                            {expanded ? 'Hide' : 'Result'}
                          </button>
                        ) : null}
                        {sa.summary ? (
                          <button
                            type="button"
                            className="btn-ghost btn-xs"
                            title="Insert sub-agent findings into parent composer"
                            onClick={() => {
                              const snippet = `[SubAgent ${sa.role} (${sa.runtimeId}) findings]:\n${sa.summary}\n\n`;
                              setPrompt((prev) => (prev ? `${prev}\n${snippet}` : snippet));
                            }}
                          >
                            Use Result
                          </button>
                        ) : null}
                        {props.onInspectSubAgentSession ? (
                          <button
                            type="button"
                            className="btn-ghost btn-xs"
                            onClick={() => props.onInspectSubAgentSession?.(sa.childSessionId)}
                          >
                            Inspect
                          </button>
                        ) : null}
                        {(sa.status === 'running' || sa.status === 'queued') && props.onCancelSubAgent ? (
                          <button
                            type="button"
                            className="btn-danger-ghost btn-xs"
                            onClick={() => void props.onCancelSubAgent?.(sa.id)}
                          >
                            Stop
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {sa.error ? (
                      <div className="item-sub" style={{ color: 'var(--danger)' }}>
                        {sa.error}
                      </div>
                    ) : null}
                    {expanded && sa.summary ? (
                      <pre className="arena-diff-pre mono">{sa.summary}</pre>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          {showSubAgentDrawer && props.onSpawnSubAgent ? (
            <div className="subagent-drawer stack-form" role="region" aria-label="Delegate to Sub-Agent">
              <div className="item-row">
                <strong className="mono" style={{ fontSize: '11px' }}>
                  DELEGATE TO CROSS-PROVIDER SUB-AGENT
                </strong>
                <button
                  type="button"
                  className="btn-ghost btn-xs"
                  onClick={() => setShowSubAgentDrawer(false)}
                >
                  Close
                </button>
              </div>
              <div className="swarm-config-row">
                <select
                  aria-label="Sub-agent preset"
                  value={subPreset}
                  onChange={(e) => setSubPreset(e.target.value as SubAgentPresetId)}
                >
                  {(props.subAgentPresets && props.subAgentPresets.length > 0
                    ? props.subAgentPresets
                    : [
                        { id: 'researcher', name: 'Codebase Researcher' },
                        { id: 'reviewer', name: 'Code Reviewer' },
                        { id: 'security', name: 'Security Auditor' },
                        { id: 'tester', name: 'Test Engineer' },
                      ]
                  ).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Sub-agent runtime"
                  value={subRuntime}
                  onChange={(e) => setSubRuntime(e.target.value)}
                >
                  <option value="">Same as parent ({props.session.runtimeId})</option>
                  {props.agents.map((ag) => (
                    <option key={ag.runtimeId} value={ag.runtimeId}>
                      {ag.runtimeId} ({ag.health.status})
                    </option>
                  ))}
                </select>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={subWorktree}
                    onChange={(e) => setSubWorktree(e.target.checked)}
                  />
                  <span>Isolated Worktree</span>
                </label>
              </div>
              <div className="swarm-config-row">
                <input
                  aria-label="Sub-agent task prompt"
                  placeholder="Subtask for specialist (or use /subagent researcher ... in chat)..."
                  value={subPrompt}
                  onChange={(e) => setSubPrompt(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="btn-cta btn-xs"
                  disabled={spawningSub || !subPrompt.trim()}
                  onClick={() => {
                    const clean = subPrompt.trim();
                    if (!clean || !props.onSpawnSubAgent) return;
                    setSpawningSub(true);
                    void props
                      .onSpawnSubAgent({
                        presetId: subPreset,
                        prompt: clean,
                        ...(subRuntime ? { runtimeId: subRuntime } : {}),
                        ...(subWorktree ? { useIsolatedWorktree: true } : {}),
                      })
                      .then(() => {
                        setSubPrompt('');
                        setShowSubAgentDrawer(false);
                      })
                      .finally(() => setSpawningSub(false));
                  }}
                >
                  <IconPlay size={10} />
                  <span>{spawningSub ? 'Spawning…' : 'Spawn'}</span>
                </button>
              </div>
            </div>
          ) : null}

          {activeAgent?.health.status === 'auth_required' ? (
            <div className="composer-auth-banner" role="status">
              <span className="item-sub">
                <strong>{activeAgent.displayName}</strong> requires sign-in to use your subscription.
              </span>
              {props.onStartProviderLogin ? (
                <button
                  type="button"
                  className="btn-cta btn-xs"
                  onClick={() => void props.onStartProviderLogin?.(activeAgent.runtimeId)}
                >
                  Sign In
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="zen-composer">
            {mentionState && mentionMatches.length > 0 ? (
              <div className="mention-popover" role="listbox" aria-label="Mention project files">
                {mentionMatches.map((filePath, idx) => (
                  <button
                    key={filePath}
                    type="button"
                    role="option"
                    aria-selected={idx === mentionIndex}
                    className={`mention-item mono ${idx === mentionIndex ? 'active' : ''}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      acceptMention(filePath);
                    }}
                  >
                    @{filePath}
                  </button>
                ))}
              </div>
            ) : null}

            {mentionedFiles.length > 0 || attachments.length > 0 ? (
              <div className="composer-chips-row">
                {mentionedFiles.map((filePath) => (
                  <span key={filePath} className="mention-chip mono">
                    <span>@{filePath}</span>
                    <button
                      type="button"
                      className="chip-remove-btn"
                      aria-label={`Remove mention ${filePath}`}
                      onClick={() =>
                        setMentionedFiles((prev) => prev.filter((item) => item !== filePath))
                      }
                    >
                      <IconX size={10} />
                    </button>
                  </span>
                ))}
                {attachments.map((att, idx) => (
                  <span key={`${att.name}-${idx}`} className="attachment-chip mono">
                    <img
                      src={`data:${att.mimeType};base64,${att.dataBase64}`}
                      alt={att.name}
                      className="attachment-thumb"
                    />
                    <span>{att.name}</span>
                    <button
                      type="button"
                      className="chip-remove-btn"
                      aria-label={`Remove attachment ${att.name}`}
                      onClick={() =>
                        setAttachments((prev) => prev.filter((_, itemIdx) => itemIdx !== idx))
                      }
                    >
                      <IconX size={10} />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}

            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              hidden
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                e.currentTarget.value = '';
                if (picked.length > 0) void appendImageFiles(picked);
              }}
            />

            <textarea
              ref={promptRef}
              aria-label="Agent prompt"
              rows={2}
              placeholder="Ask SapCode... Type @ to mention files, paste/attach image, Enter to send"
              disabled={!props.session || sending}
              value={prompt}
              onChange={(e) => {
                const val = e.target.value;
                setPrompt(val);
                detectMention(val, e.target.selectionStart ?? val.length);
              }}
              onPaste={(e) => {
                const items = Array.from(e.clipboardData?.items ?? []);
                const imageFiles: File[] = [];
                for (const item of items) {
                  if (item.type.startsWith('image/')) {
                    const f = item.getAsFile();
                    if (f) imageFiles.push(f);
                  }
                }
                if (imageFiles.length > 0) {
                  void appendImageFiles(imageFiles);
                }
              }}
              onKeyDown={(e) => {
                if (mentionState && mentionMatches.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setMentionIndex((prev) => (prev + 1) % mentionMatches.length);
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setMentionIndex(
                      (prev) => (prev - 1 + mentionMatches.length) % mentionMatches.length,
                    );
                    return;
                  }
                  if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing)) {
                    e.preventDefault();
                    const picked = mentionMatches[mentionIndex] ?? mentionMatches[0];
                    if (picked) acceptMention(picked);
                    return;
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setMentionState(null);
                    return;
                  }
                }
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
            />
            <div className="zen-composer-bar">
              <div className="zen-composer-icons">
                <IconFileCode size={13} />
                <IconWorkflow size={13} />
                <IconTerminal size={13} />
                {props.onSpawnSubAgent ? (
                  <button
                    type="button"
                    className={`icon-btn ${showSubAgentDrawer ? 'active' : ''}`}
                    title="Delegate subtask to Sub-Agent (/subagent)"
                    aria-label="Spawn sub-agent"
                    onClick={() => setShowSubAgentDrawer((prev) => !prev)}
                  >
                    <IconBot size={13} />
                  </button>
                ) : null}
                <button
                  type="button"
                  className="icon-btn"
                  title="Attach image (PNG/JPEG/WebP/GIF) or paste screenshot"
                  aria-label="Attach image"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <IconPaperclip size={13} />
                </button>
              </div>

              <div className="zen-composer-controls zen-composer-controls-v4">
                <button
                  type="button"
                  className={`comp-ghost-toggle ${includeContext ? 'active' : ''}`}
                  onClick={() => setIncludeContext((prev) => !prev)}
                  title="Inject pinned project facts & decisions into prompt"
                >
                  <span className={`dot ${includeContext ? 'ok' : ''}`} />
                  <span>Context: {includeContext ? 'ON' : 'OFF'}</span>
                </button>
                {props.failoverEnabled ? (
                  <>
                    <span className="comp-sep" />
                    <button
                      type="button"
                      className="comp-ghost-toggle active"
                      title="Auto-Failover chain enabled — click to configure"
                      onClick={() => props.onOpenFailoverSettings?.()}
                    >
                      <span className="dot ok" />
                      <span>Failover: ON ({props.failoverChainCount ?? 0})</span>
                    </button>
                  </>
                ) : null}
                <span className="comp-sep" />
                {(() => {
                  const rt = props.session?.runtimeId;
                  if (rt !== 'antigravity' && rt !== 'codex' && rt !== 'claude') return null;
                  const matching = (props.subscriptionAccounts ?? []).filter(
                    (a) => a.provider === rt,
                  );
                  if (matching.length === 0 || !props.onSwitchSubscriptionAccount) return null;
                  const activeId = matching.find((a) => a.active)?.id ?? '';
                  return (
                    <select
                      aria-label="Subscription account profile"
                      className="comp-ghost-select"
                      value={activeId}
                      onChange={(e) =>
                        void props.onSwitchSubscriptionAccount?.(rt, e.target.value || null)
                      }
                    >
                      <option value="">Account: Host Default</option>
                      {matching.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          Account: {acc.label}
                        </option>
                      ))}
                    </select>
                  );
                })()}
                <select
                  aria-label="Model override"
                  className="comp-ghost-select"
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                >
                  {modelOptions.map((m) => (
                    <option key={m.value || '__default'} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Reasoning effort"
                  className="comp-ghost-select"
                  value={selectedEffort}
                  onChange={(e) =>
                    setSelectedEffort(e.target.value as '' | AgentReasoningEffort)
                  }
                >
                  <option value="">Effort: Auto</option>
                  <option value="low">Effort: Low</option>
                  <option value="medium">Effort: Medium</option>
                  <option value="high">Effort: High</option>
                  <option value="xhigh">Effort: XHigh</option>
                  <option value="max">Effort: Max</option>
                </select>
                {isRunning ? (
                  <>
                    {props.onSteerSession && props.session.runtimeId === 'codex' && prompt.trim() ? (
                      <button
                        type="button"
                        className="btn-secondary btn-xs"
                        disabled={sending}
                        title="Steer running turn with this follow-up instruction"
                        onClick={() => void handleSteer()}
                      >
                        Steer
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn-danger-ghost btn-xs"
                      onClick={() => void props.onCancelSession()}
                    >
                      <IconStop size={11} />
                      <span>Stop</span>
                    </button>
                  </>
                ) : null}
                <button
                  type="submit"
                  className="zen-send-circle"
                  disabled={!props.session || sending || !prompt.trim()}
                  title="Send prompt (Enter)"
                  aria-label="Send prompt"
                >
                  <IconArrowUp size={13} />
                </button>
              </div>
            </div>
          </div>

          <div className="zen-quiet-strip">
            <span className="mono muted">
              {props.project?.name ?? 'workspace'} / {props.branchName ?? 'main'}
            </span>
            <span className="mono muted">
              {props.session.policyProfile} policy · ⌘P Quick File · ⌘K Commands
            </span>
          </div>
        </form>
      ) : null}
    </main>
  );
}
