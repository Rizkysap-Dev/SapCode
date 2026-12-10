import crypto from 'node:crypto';
import type {
  ActionCategory,
  AgentHealth,
  AgentModelOption,
  CapabilityMatrix,
  EventEnvelopeV1,
  NativeProviderConfig,
} from '@sapcode/contracts';
import { SCHEMA_VERSION_V1 } from '@sapcode/contracts';
import type {
  AgentAdapter,
  AgentEventListener,
  AgentSendOptions,
  AgentSessionConfig,
  AgentSessionHandle,
  ApprovalResponseInput,
} from '@sapcode/agent-core';
import {
  computeActionDigest,
  evaluatePolicy,
  redactSecrets,
  redactUnknown,
  VaultUnavailableError,
  type CredentialVault,
} from '@sapcode/security';
import {
  BUILTIN_NATIVE_TOOLS,
  executeNativeTool,
  extractToolTarget,
  formatToolsForAnthropic,
  formatToolsForOpenAi,
  SPAWN_SUBAGENT_TOOL_DEFINITION,
  type NativeExternalToolSpec,
  type NativeMcpToolBridge,
  type NativeSubAgentBridge,
  type NativeToolDefinition,
  type SessionPolicyResolver,
} from './native-tools.js';

export type OpenAiChatMessage =
  | { readonly role: 'user'; readonly content: string | ReadonlyArray<Record<string, unknown>> }
  | {
      readonly role: 'assistant';
      readonly content: string | null;
      readonly tool_calls?: ReadonlyArray<{
        readonly id: string;
        readonly type: 'function';
        readonly function: { readonly name: string; readonly arguments: string };
      }>;
    }
  | { readonly role: 'tool'; readonly tool_call_id: string; readonly content: string };

export interface AnthropicMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string | ReadonlyArray<Record<string, unknown>>;
}

interface ParsedToolCall {
  readonly id: string;
  readonly name: string;
  readonly rawArguments: string;
  readonly parsedInput?: Record<string, unknown>;
}

interface PendingNativeApproval {
  readonly actionDigest: string;
  readonly resolve: (decision: 'allow' | 'deny') => void;
}

interface NativeHttpSessionState {
  readonly config: AgentSessionConfig;
  openAiHistory: OpenAiChatMessage[];
  anthropicHistory: AnthropicMessage[];
  readonly pendingApprovals: Map<string, PendingNativeApproval>;
  abortController: AbortController | null;
  cancelled: boolean;
  seq: number;
}

export interface NativeHttpModelAdapterOptions {
  readonly config: NativeProviderConfig;
  readonly vault: CredentialVault;
  readonly mcpBridge?: NativeMcpToolBridge;
  readonly subAgentBridge?: NativeSubAgentBridge;
  readonly resolveSessionPolicy?: SessionPolicyResolver;
  readonly maxToolIterations?: number;
  readonly maxRetries?: number;
  readonly retryBaseDelayMs?: number;
}

const TRANSIENT_HTTP_STATUSES = new Set([429, 502, 503, 504]);

function computeRetryDelayMs(
  retryAfterHeader: string | null,
  attempt: number,
  baseDelayMs: number,
): number {
  if (retryAfterHeader) {
    const secs = Number(retryAfterHeader.trim());
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(5000, Math.round(secs * 1000));
    }
  }
  return Math.min(5000, baseDelayMs * 2 ** attempt);
}

async function waitWithAbort(delayMs: number, signal: AbortSignal): Promise<void> {
  if (delayMs <= 0 || signal.aborted) return;
  await new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function normalizeVaultAccountKey(ref: string): string {
  return ref.startsWith('vault:') ? ref.slice('vault:'.length) : ref;
}

function buildProviderEndpoint(
  baseUrl: string,
  kind: NativeProviderConfig['kind'],
  route: 'models' | 'chat',
): string {
  const trimmed = baseUrl.replace(/\/+$/u, '');
  if (kind === 'openai-compatible') {
    return route === 'models' ? `${trimmed}/models` : `${trimmed}/chat/completions`;
  }
  const hasV1Suffix = /\/v1$/u.test(trimmed);
  if (route === 'models') {
    return hasV1Suffix ? `${trimmed}/models` : `${trimmed}/v1/models`;
  }
  return hasV1Suffix ? `${trimmed}/messages` : `${trimmed}/v1/messages`;
}

function makeEnvelope(
  ctx: {
    readonly sessionId: string;
    readonly runId: string;
    readonly correlationId: string;
    readonly seq: number;
  },
  type: EventEnvelopeV1['type'],
  payload: Record<string, unknown>,
): EventEnvelopeV1 {
  return {
    schemaVersion: SCHEMA_VERSION_V1,
    eventId: crypto.randomUUID(),
    seq: ctx.seq,
    correlationId: ctx.correlationId,
    sessionId: ctx.sessionId,
    runId: ctx.runId,
    timestamp: new Date().toISOString(),
    type,
    payload,
  };
}

function extractOpenAiDeltaText(raw: Record<string, unknown>): string {
  const choices = raw.choices;
  if (!Array.isArray(choices) || choices.length === 0) return '';
  const first = choices[0] as { delta?: unknown; message?: unknown } | undefined;
  if (!first || typeof first !== 'object') return '';
  if (first.delta && typeof first.delta === 'object') {
    const content = (first.delta as { content?: unknown }).content;
    if (typeof content === 'string') return content;
  }
  if (first.message && typeof first.message === 'object') {
    const content = (first.message as { content?: unknown }).content;
    if (typeof content === 'string') return content;
  }
  return '';
}

function accumulateOpenAiDeltaToolCalls(
  raw: Record<string, unknown>,
  acc: Map<number, { id: string; name: string; arguments: string }>,
): void {
  const choices = raw.choices;
  if (!Array.isArray(choices) || choices.length === 0) return;
  const first = choices[0] as { delta?: unknown } | undefined;
  if (!first || typeof first !== 'object' || !first.delta || typeof first.delta !== 'object') {
    return;
  }
  const toolCalls = (first.delta as { tool_calls?: unknown }).tool_calls;
  if (!Array.isArray(toolCalls)) return;

  for (const item of toolCalls) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as {
      index?: unknown;
      id?: unknown;
      function?: { name?: unknown; arguments?: unknown };
    };
    const index = typeof obj.index === 'number' ? obj.index : 0;
    const entry = acc.get(index) ?? {
      id: `call_${crypto.randomUUID()}`,
      name: '',
      arguments: '',
    };
    if (typeof obj.id === 'string' && obj.id.length > 0) {
      entry.id = obj.id;
    }
    if (obj.function && typeof obj.function === 'object') {
      if (typeof obj.function.name === 'string') {
        entry.name += obj.function.name;
      }
      if (typeof obj.function.arguments === 'string') {
        entry.arguments += obj.function.arguments;
      }
    }
    acc.set(index, entry);
  }
}

function extractOpenAiJsonToolCalls(raw: Record<string, unknown>): ParsedToolCall[] {
  const choices = raw.choices;
  if (!Array.isArray(choices) || choices.length === 0) return [];
  const first = choices[0] as { message?: unknown } | undefined;
  if (!first || typeof first !== 'object' || !first.message || typeof first.message !== 'object') {
    return [];
  }
  const toolCalls = (first.message as { tool_calls?: unknown }).tool_calls;
  if (!Array.isArray(toolCalls)) return [];

  const parsed: ParsedToolCall[] = [];
  for (const tc of toolCalls) {
    if (!tc || typeof tc !== 'object') continue;
    const fn = (tc as { function?: { name?: unknown; arguments?: unknown } }).function;
    const id = typeof (tc as { id?: unknown }).id === 'string' ? (tc as { id: string }).id : `call_${crypto.randomUUID()}`;
    if (!fn || typeof fn.name !== 'string') continue;
    parsed.push({
      id,
      name: fn.name,
      rawArguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
    });
  }
  return parsed;
}

function extractAnthropicDeltaText(raw: Record<string, unknown>): string {
  const type = raw.type;
  if (type === 'content_block_delta' && raw.delta && typeof raw.delta === 'object') {
    const deltaObj = raw.delta as { type?: unknown; text?: unknown };
    if (deltaObj.type === 'text_delta' || deltaObj.type === undefined) {
      if (typeof deltaObj.text === 'string') return deltaObj.text;
    }
  }
  if (type === 'message' && Array.isArray(raw.content)) {
    const parts: string[] = [];
    for (const block of raw.content) {
      if (block && typeof block === 'object' && (block as { type?: unknown }).type !== 'tool_use') {
        const text = (block as { text?: unknown }).text;
        if (typeof text === 'string') parts.push(text);
      }
    }
    return parts.join('');
  }
  return '';
}

function accumulateAnthropicToolBlocks(
  raw: Record<string, unknown>,
  acc: Map<number, { id: string; name: string; inputJson: string; parsedInput?: Record<string, unknown> }>,
): void {
  const type = raw.type;
  if (type === 'content_block_start' && raw.content_block && typeof raw.content_block === 'object') {
    const block = raw.content_block as { type?: unknown; id?: unknown; name?: unknown; input?: unknown };
    if (block.type === 'tool_use') {
      const index = typeof raw.index === 'number' ? raw.index : acc.size;
      const hasStaticInput =
        block.input &&
        typeof block.input === 'object' &&
        Object.keys(block.input as Record<string, unknown>).length > 0;
      acc.set(index, {
        id: typeof block.id === 'string' ? block.id : `toolu_${crypto.randomUUID()}`,
        name: typeof block.name === 'string' ? block.name : '',
        inputJson: hasStaticInput ? JSON.stringify(block.input) : '',
        ...(hasStaticInput ? { parsedInput: block.input as Record<string, unknown> } : {}),
      });
    }
    return;
  }

  if (type === 'content_block_delta' && raw.delta && typeof raw.delta === 'object') {
    const delta = raw.delta as { type?: unknown; partial_json?: unknown };
    if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
      const index = typeof raw.index === 'number' ? raw.index : 0;
      const entry = acc.get(index);
      if (entry) {
        entry.inputJson += delta.partial_json;
      }
    }
  }
}

function extractAnthropicJsonToolCalls(raw: Record<string, unknown>): ParsedToolCall[] {
  if (!Array.isArray(raw.content)) return [];
  const calls: ParsedToolCall[] = [];
  for (const block of raw.content) {
    if (!block || typeof block !== 'object') continue;
    const obj = block as { type?: unknown; id?: unknown; name?: unknown; input?: unknown };
    if (obj.type === 'tool_use' && typeof obj.name === 'string') {
      const inputObj =
        obj.input && typeof obj.input === 'object' && !Array.isArray(obj.input)
          ? (obj.input as Record<string, unknown>)
          : {};
      calls.push({
        id: typeof obj.id === 'string' ? obj.id : `toolu_${crypto.randomUUID()}`,
        name: obj.name,
        rawArguments: JSON.stringify(inputObj),
        parsedInput: inputObj,
      });
    }
  }
  return calls;
}

function parseToolArguments(call: ParsedToolCall): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  if (call.parsedInput && call.rawArguments === '') {
    return { ok: true, args: call.parsedInput };
  }
  const trimmed = call.rawArguments.trim();
  if (!trimmed) {
    return { ok: true, args: call.parsedInput ?? {} };
  }
  try {
    const raw = JSON.parse(trimmed) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: 'Tool arguments must be a JSON object' };
    }
    return { ok: true, args: raw as Record<string, unknown> };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON arguments' };
  }
}

export class NativeHttpModelAdapter implements AgentAdapter {
  readonly runtimeId: string;
  readonly displayName: string;
  readonly protocol: NativeProviderConfig['kind'];
  readonly source = 'native-http' as const;
  readonly subscriptionSupported = false;

  readonly #config: NativeProviderConfig;
  readonly #vault: CredentialVault;
  readonly #mcpBridge?: NativeMcpToolBridge;
  readonly #subAgentBridge?: NativeSubAgentBridge;
  readonly #resolveSessionPolicy?: SessionPolicyResolver;
  readonly #maxToolIterations: number;
  readonly #maxRetries: number;
  readonly #retryBaseDelayMs: number;
  readonly #sessions = new Map<string, NativeHttpSessionState>();

  constructor(options: NativeHttpModelAdapterOptions) {
    this.#config = options.config;
    this.#vault = options.vault;
    if (options.mcpBridge !== undefined) {
      this.#mcpBridge = options.mcpBridge;
    }
    if (options.subAgentBridge !== undefined) {
      this.#subAgentBridge = options.subAgentBridge;
    }
    if (options.resolveSessionPolicy !== undefined) {
      this.#resolveSessionPolicy = options.resolveSessionPolicy;
    }
    this.#maxToolIterations = options.maxToolIterations ?? 10;
    this.#maxRetries = Math.max(0, options.maxRetries ?? 2);
    this.#retryBaseDelayMs = Math.max(1, options.retryBaseDelayMs ?? 250);
    this.runtimeId = options.config.id;
    this.displayName = options.config.displayName;
    this.protocol = options.config.kind;
  }

  get config(): NativeProviderConfig {
    return this.#config;
  }

  discoverCapabilities(): CapabilityMatrix {
    return {
      runtimeId: this.runtimeId,
      streaming: true,
      structuredApprovals: true,
      cancellation: true,
      sessionResume: true,
      mcpSupport: Boolean(this.#mcpBridge),
      isolationTier: 'protocol_gated',
    };
  }

  async #resolveApiKey(
    strict: boolean,
  ): Promise<{ apiKey?: string; problem?: string; vaultUnavailable?: boolean }> {
    if (!this.#config.apiKeyRef) {
      return {};
    }
    const accountKey = normalizeVaultAccountKey(this.#config.apiKeyRef);
    try {
      const secret = await this.#vault.getSecret(accountKey);
      if (!secret) {
        const msg = `Credential not found in vault for ${this.#config.apiKeyRef}`;
        if (strict) {
          throw new Error(msg);
        }
        return { problem: msg };
      }
      return { apiKey: secret };
    } catch (err) {
      if (strict) throw err;
      const isUnavailable =
        err instanceof VaultUnavailableError ||
        (err instanceof Error && err.name === 'VaultUnavailableError');
      return {
        problem: err instanceof Error ? err.message : 'Keychain vault unavailable',
        ...(isUnavailable ? { vaultUnavailable: true } : {}),
      };
    }
  }

  #buildHeaders(apiKey?: string): Record<string, string> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (this.#config.kind === 'openai-compatible') {
      if (apiKey) {
        headers.authorization = `Bearer ${apiKey}`;
      }
    } else {
      if (apiKey) {
        headers['x-api-key'] = apiKey;
      }
      headers['anthropic-version'] = '2023-06-01';
    }
    return headers;
  }

  async listModels(): Promise<string[]> {
    const resolved = await this.#resolveApiKey(true);
    const endpoint = buildProviderEndpoint(this.#config.baseUrl, this.#config.kind, 'models');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(this.#config.timeoutMs, 10_000));
    try {
      const res = await fetch(endpoint, {
        method: 'GET',
        headers: this.#buildHeaders(resolved.apiKey),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        const safeDetail = redactSecrets(errBody.slice(0, 300));
        throw new Error(
          `Failed to list models from ${this.#config.displayName} (HTTP ${res.status})${safeDetail ? `: ${safeDetail}` : ''}`,
        );
      }
      const payload = (await res.json()) as {
        data?: ReadonlyArray<{ id?: unknown }>;
        models?: ReadonlyArray<{ name?: unknown; id?: unknown }>;
      };
      const ids = new Set<string>();
      if (Array.isArray(payload.data)) {
        for (const item of payload.data) {
          if (item && typeof item.id === 'string' && item.id.trim().length > 0) {
            ids.add(item.id.trim());
          }
        }
      }
      if (Array.isArray(payload.models)) {
        for (const item of payload.models) {
          const val = typeof item?.id === 'string' ? item.id : item?.name;
          if (typeof val === 'string' && val.trim().length > 0) {
            ids.add(val.trim());
          }
        }
      }
      return Array.from(ids).sort((a, b) => a.localeCompare(b));
    } finally {
      clearTimeout(timer);
    }
  }

  async listModelOptions(): Promise<AgentModelOption[]> {
    try {
      const models = await this.listModels();
      if (models.length > 0) {
        return models.map((id) => ({
          id,
          name: id,
          ...(id === this.#config.defaultModel ? { isDefault: true } : {}),
        }));
      }
    } catch {
      // Fallback to configured defaultModel when endpoint doesn't expose /models
    }
    return [
      {
        id: this.#config.defaultModel,
        name: this.#config.defaultModel,
        isDefault: true,
      },
    ];
  }

  async healthCheck(): Promise<AgentHealth> {
    if (!this.#config.enabled) {
      return {
        runtimeId: this.runtimeId,
        status: 'error',
        version: this.#config.defaultModel,
        diagnostic: 'Provider disabled by user configuration',
      };
    }

    const resolved = await this.#resolveApiKey(false);
    if (resolved.problem) {
      const status = resolved.vaultUnavailable ? 'error' : 'auth_required';
      return {
        runtimeId: this.runtimeId,
        status,
        version: this.#config.defaultModel,
        diagnostic: redactSecrets(resolved.problem),
      };
    }

    const endpoint = buildProviderEndpoint(this.#config.baseUrl, this.#config.kind, 'models');
    const timeoutMs = Math.min(this.#config.timeoutMs, 5000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(endpoint, {
        method: 'GET',
        headers: this.#buildHeaders(resolved.apiKey),
        signal: controller.signal,
      });
      if (res.ok) {
        return {
          runtimeId: this.runtimeId,
          status: 'ready',
          version: this.#config.defaultModel,
          diagnostic: `${this.#config.kind} reachable (${res.status})`,
        };
      }
      if (res.status === 401 || res.status === 403) {
        return {
          runtimeId: this.runtimeId,
          status: 'auth_required',
          version: this.#config.defaultModel,
          diagnostic: `Authentication rejected (${res.status})`,
        };
      }
      return {
        runtimeId: this.runtimeId,
        status: 'error',
        version: this.#config.defaultModel,
        diagnostic: `Probe returned HTTP ${res.status}`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Endpoint unreachable';
      return {
        runtimeId: this.runtimeId,
        status: 'error',
        version: this.#config.defaultModel,
        diagnostic: redactSecrets(msg),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSessionHandle> {
    const initialHistory = config.initialHistory ?? [];
    this.#sessions.set(config.sessionId, {
      config,
      openAiHistory: initialHistory.map((m) => ({ role: m.role, content: m.content })),
      anthropicHistory: initialHistory.map((m) => ({ role: m.role, content: m.content })),
      pendingApprovals: new Map(),
      abortController: null,
      cancelled: false,
      seq: 0,
    });
    return { sessionId: config.sessionId, runtimeId: this.runtimeId };
  }

  async #invokeModelOnce(
    state: NativeHttpSessionState,
    endpoint: string,
    requestBody: Record<string, unknown>,
    apiKey: string | undefined,
    model: string,
    ctx: { readonly sessionId: string; readonly runId: string; readonly correlationId: string },
    onEvent: AgentEventListener,
  ): Promise<{
    readonly text: string;
    readonly toolCalls: ParsedToolCall[];
    readonly inputTokens: number;
    readonly outputTokens: number;
  }> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.#config.timeoutMs);
    state.abortController = controller;

    let accumulatedText = '';
    let inputTokens = 0;
    let outputTokens = 0;
    const openAiToolAcc = new Map<number, { id: string; name: string; arguments: string }>();
    const anthropicToolAcc = new Map<
      number,
      { id: string; name: string; inputJson: string; parsedInput?: Record<string, unknown> }
    >();
    const finalizedJsonCalls: ParsedToolCall[] = [];

    const recordUsage = (raw: Record<string, unknown>) => {
      const msgUsage =
        raw.message && typeof raw.message === 'object'
          ? (raw.message as { usage?: unknown }).usage
          : undefined;
      const usageObj =
        raw.usage && typeof raw.usage === 'object'
          ? (raw.usage as Record<string, unknown>)
          : msgUsage && typeof msgUsage === 'object'
            ? (msgUsage as Record<string, unknown>)
            : null;
      if (!usageObj) return;
      const promptTok =
        typeof usageObj.prompt_tokens === 'number'
          ? usageObj.prompt_tokens
          : typeof usageObj.input_tokens === 'number'
            ? usageObj.input_tokens
            : 0;
      const compTok =
        typeof usageObj.completion_tokens === 'number'
          ? usageObj.completion_tokens
          : typeof usageObj.output_tokens === 'number'
            ? usageObj.output_tokens
            : 0;
      if (promptTok > 0) inputTokens = Math.max(inputTokens, promptTok);
      if (compTok > 0) outputTokens = Math.max(outputTokens, compTok);
    };

    try {
      let response: Response | null = null;
      for (let attempt = 0; attempt <= this.#maxRetries; attempt += 1) {
        try {
          const candidate = await fetch(endpoint, {
            method: 'POST',
            headers: this.#buildHeaders(apiKey),
            body: JSON.stringify(requestBody),
            signal: controller.signal,
          });
          if (candidate.ok) {
            response = candidate;
            break;
          }
          if (
            TRANSIENT_HTTP_STATUSES.has(candidate.status) &&
            attempt < this.#maxRetries &&
            !state.cancelled &&
            !controller.signal.aborted
          ) {
            const delayMs = computeRetryDelayMs(
              candidate.headers.get('retry-after'),
              attempt,
              this.#retryBaseDelayMs,
            );
            await candidate.body?.cancel().catch(() => undefined);
            await waitWithAbort(delayMs, controller.signal);
            continue;
          }
          const errBody = await candidate.text().catch(() => '');
          const safeDetail = redactSecrets(errBody.slice(0, 400));
          throw new Error(
            `${this.#config.displayName} returned HTTP ${candidate.status}${safeDetail ? `: ${safeDetail}` : ''}`,
          );
        } catch (err) {
          const isTransientNetworkErr = err instanceof TypeError;
          if (
            isTransientNetworkErr &&
            attempt < this.#maxRetries &&
            !state.cancelled &&
            !controller.signal.aborted
          ) {
            await waitWithAbort(
              computeRetryDelayMs(null, attempt, this.#retryBaseDelayMs),
              controller.signal,
            );
            continue;
          }
          throw err;
        }
      }

      if (!response) {
        throw new Error(`${this.#config.displayName} request did not yield an HTTP response`);
      }

      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.includes('text/event-stream') && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });

          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const dataPayload = line.slice('data:'.length).trim();
            if (dataPayload === '' || dataPayload === '[DONE]') continue;

            let parsed: Record<string, unknown>;
            try {
              parsed = JSON.parse(dataPayload) as Record<string, unknown>;
            } catch {
              continue;
            }

            if (this.#config.kind === 'openai-compatible') {
              recordUsage(parsed);
              const deltaText = extractOpenAiDeltaText(parsed);
              if (deltaText.length > 0) {
                const safeDelta = redactSecrets(deltaText);
                accumulatedText += safeDelta;
                state.seq += 1;
                onEvent(
                  makeEnvelope(
                    { ...ctx, seq: state.seq },
                    'message.delta',
                    { text: safeDelta, model },
                  ),
                );
              }
              accumulateOpenAiDeltaToolCalls(parsed, openAiToolAcc);
            } else {
              recordUsage(parsed);
              const deltaText = extractAnthropicDeltaText(parsed);
              if (deltaText.length > 0) {
                const safeDelta = redactSecrets(deltaText);
                accumulatedText += safeDelta;
                state.seq += 1;
                onEvent(
                  makeEnvelope(
                    { ...ctx, seq: state.seq },
                    'message.delta',
                    { text: safeDelta, model },
                  ),
                );
              }
              accumulateAnthropicToolBlocks(parsed, anthropicToolAcc);
            }
          }
        }
      } else {
        const json = (await response.json()) as Record<string, unknown>;
        recordUsage(json);
        const text =
          this.#config.kind === 'openai-compatible'
            ? extractOpenAiDeltaText(json)
            : extractAnthropicDeltaText(json);
        if (text.length > 0) {
          const safeText = redactSecrets(text);
          accumulatedText = safeText;
          state.seq += 1;
          onEvent(
            makeEnvelope(
              { ...ctx, seq: state.seq },
              'message.delta',
              { text: safeText, model },
            ),
          );
        }
        const jsonCalls =
          this.#config.kind === 'openai-compatible'
            ? extractOpenAiJsonToolCalls(json)
            : extractAnthropicJsonToolCalls(json);
        finalizedJsonCalls.push(...jsonCalls);
      }
    } finally {
      clearTimeout(timeout);
      state.abortController = null;
    }

    const toolCalls: ParsedToolCall[] = [...finalizedJsonCalls];
    for (const idx of Array.from(openAiToolAcc.keys()).sort((a, b) => a - b)) {
      const entry = openAiToolAcc.get(idx);
      if (entry && entry.name.length > 0) {
        toolCalls.push({
          id: entry.id,
          name: entry.name,
          rawArguments: entry.arguments,
        });
      }
    }
    for (const idx of Array.from(anthropicToolAcc.keys()).sort((a, b) => a - b)) {
      const entry = anthropicToolAcc.get(idx);
      if (entry && entry.name.length > 0) {
        toolCalls.push({
          id: entry.id,
          name: entry.name,
          rawArguments: entry.inputJson,
          ...(entry.parsedInput !== undefined ? { parsedInput: entry.parsedInput } : {}),
        });
      }
    }

    return { text: accumulatedText, toolCalls, inputTokens, outputTokens };
  }

  async #requestUserApproval(
    state: NativeHttpSessionState,
    ctx: { readonly sessionId: string; readonly runId: string; readonly correlationId: string },
    info: {
      readonly category: ActionCategory;
      readonly tool: string;
      readonly target: string;
      readonly args: Record<string, unknown>;
    },
    onEvent: AgentEventListener,
  ): Promise<'allow' | 'deny'> {
    const approvalId = `apr_${crypto.randomUUID()}`;
    const actionDigest = computeActionDigest({
      sessionId: ctx.sessionId,
      category: info.category,
      target: info.target,
      args: info.args,
    });
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

    return await new Promise<'allow' | 'deny'>((resolve) => {
      state.pendingApprovals.set(approvalId, { actionDigest, resolve });
      state.seq += 1;
      onEvent(
        makeEnvelope(
          { ...ctx, seq: state.seq },
          'approval.requested',
          {
            approvalId,
            actionDigest,
            expiresAt,
            category: info.category,
            tool: info.tool,
            target: info.target,
            args: redactUnknown(info.args),
            summary: `${info.tool} (${info.target})`,
          },
        ),
      );
    });
  }

  async sendMessage(
    sessionId: string,
    prompt: string,
    onEvent: AgentEventListener,
    options?: AgentSendOptions,
  ): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state) {
      throw new Error(`Native HTTP session not found: ${sessionId}`);
    }
    if (!this.#config.enabled) {
      throw new Error(`Provider ${this.runtimeId} is disabled`);
    }

    const resolved = await this.#resolveApiKey(true);
    const model = state.config.model ?? this.#config.defaultModel;
    const endpoint = buildProviderEndpoint(this.#config.baseUrl, this.#config.kind, 'chat');
    state.cancelled = false;

    const runId = `run_${crypto.randomUUID()}`;
    const correlationId = `cor_${sessionId}`;
    const ctx = { sessionId, runId, correlationId };
    const turnStartedAt = Date.now();
    let totalInputTokens = 0;
    let totalOutputTokens = 0;

    let externalTools: readonly NativeExternalToolSpec[] = [];
    if (this.#mcpBridge && state.config.projectId) {
      externalTools = await this.#mcpBridge.listTools(state.config.projectId).catch(() => []);
    }
    const allTools: readonly Pick<NativeToolDefinition, 'name' | 'description' | 'parameters' | 'category'>[] =
      [
        ...BUILTIN_NATIVE_TOOLS,
        ...(this.#subAgentBridge ? [SPAWN_SUBAGENT_TOOL_DEFINITION] : []),
        ...externalTools,
      ];

    const attachments = options?.attachments ?? [];
    const compactUserContent =
      attachments.length > 0
        ? `${prompt}\n[Attached images: ${attachments.map((a) => a.name).join(', ')}]`
        : prompt;

    const openAiUserMessage: OpenAiChatMessage =
      attachments.length > 0
        ? {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              ...attachments.map((a) => ({
                type: 'image_url',
                image_url: { url: `data:${a.mimeType};base64,${a.dataBase64}` },
              })),
            ],
          }
        : { role: 'user', content: prompt };

    const anthropicUserMessage: AnthropicMessage =
      attachments.length > 0
        ? {
            role: 'user',
            content: [
              ...attachments.map((a) => ({
                type: 'image',
                source: { type: 'base64', media_type: a.mimeType, data: a.dataBase64 },
              })),
              { type: 'text', text: prompt },
            ],
          }
        : { role: 'user', content: prompt };

    const openAiUserIdx = state.openAiHistory.length;
    const anthropicUserIdx = state.anthropicHistory.length;
    const workingOpenAi: OpenAiChatMessage[] = [...state.openAiHistory, openAiUserMessage];
    const workingAnthropic: AnthropicMessage[] = [...state.anthropicHistory, anthropicUserMessage];

    try {
      for (let iteration = 0; iteration < this.#maxToolIterations; iteration += 1) {
        if (state.cancelled) return;

        const requestBody =
          this.#config.kind === 'openai-compatible'
            ? {
                model,
                stream: true,
                messages: workingOpenAi,
                tools: formatToolsForOpenAi(allTools),
              }
            : {
                model,
                stream: true,
                max_tokens: 4096,
                messages: workingAnthropic,
                tools: formatToolsForAnthropic(allTools),
              };

        const response = await this.#invokeModelOnce(
          state,
          endpoint,
          requestBody,
          resolved.apiKey,
          model,
          ctx,
          onEvent,
        );
        if (state.cancelled) return;
        totalInputTokens += response.inputTokens;
        totalOutputTokens += response.outputTokens;

        if (response.toolCalls.length === 0) {
          if (attachments.length > 0) {
            workingOpenAi[openAiUserIdx] = { role: 'user', content: compactUserContent };
            workingAnthropic[anthropicUserIdx] = { role: 'user', content: compactUserContent };
          }
          workingOpenAi.push({ role: 'assistant', content: response.text });
          workingAnthropic.push({ role: 'assistant', content: response.text });
          state.openAiHistory = workingOpenAi;
          state.anthropicHistory = workingAnthropic;

          state.seq += 1;
          onEvent(
            makeEnvelope(
              { ...ctx, seq: state.seq },
              'message.completed',
              {
                text: response.text,
                model,
                usage: {
                  inputTokens: totalInputTokens,
                  outputTokens: totalOutputTokens,
                  latencyMs: Math.max(0, Date.now() - turnStartedAt),
                },
              },
            ),
          );
          return;
        }

        // Record assistant tool request turn in provider history
        if (this.#config.kind === 'openai-compatible') {
          workingOpenAi.push({
            role: 'assistant',
            content: response.text.length > 0 ? response.text : null,
            tool_calls: response.toolCalls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: {
                name: tc.name,
                arguments: tc.rawArguments || JSON.stringify(tc.parsedInput ?? {}),
              },
            })),
          });
        } else {
          const blocks: Record<string, unknown>[] = [];
          if (response.text.length > 0) {
            blocks.push({ type: 'text', text: response.text });
          }
          for (const tc of response.toolCalls) {
            const parsed = parseToolArguments(tc);
            blocks.push({
              type: 'tool_use',
              id: tc.id,
              name: tc.name,
              input: parsed.ok ? parsed.args : {},
            });
          }
          workingAnthropic.push({ role: 'assistant', content: blocks });
        }

        const anthropicToolResults: Record<string, unknown>[] = [];
        for (const call of response.toolCalls) {
          if (state.cancelled) return;

          const parsedArgs = parseToolArguments(call);
          if (!parsedArgs.ok) {
            const errJson = JSON.stringify({ ok: false, error: parsedArgs.error });
            if (this.#config.kind === 'openai-compatible') {
              workingOpenAi.push({ role: 'tool', tool_call_id: call.id, content: errJson });
            } else {
              anthropicToolResults.push({
                type: 'tool_result',
                tool_use_id: call.id,
                is_error: true,
                content: errJson,
              });
            }
            continue;
          }

          const toolDef = allTools.find((t) => t.name === call.name);
          const category: ActionCategory = toolDef?.category ?? 'process.exec';
          const target = extractToolTarget(call.name, parsedArgs.args);
          const effectiveProfile =
            (await this.#resolveSessionPolicy?.(sessionId)) ?? state.config.policyProfile;
          const policy = evaluatePolicy(effectiveProfile, category, []);

          if (policy.effect === 'deny') {
            state.seq += 1;
            onEvent(
              makeEnvelope(
                { ...ctx, seq: state.seq },
                'tool.started',
                { callId: call.id, tool: call.name, category, target, args: redactUnknown(parsedArgs.args) },
              ),
            );
            state.seq += 1;
            onEvent(
              makeEnvelope(
                { ...ctx, seq: state.seq },
                'tool.completed',
                {
                  callId: call.id,
                  tool: call.name,
                  category,
                  target,
                  ok: false,
                  deniedByPolicy: true,
                  reason: policy.reason,
                },
              ),
            );
            const denyJson = JSON.stringify({ ok: false, error: `Denied by policy: ${policy.reason}` });
            if (this.#config.kind === 'openai-compatible') {
              workingOpenAi.push({ role: 'tool', tool_call_id: call.id, content: denyJson });
            } else {
              anthropicToolResults.push({
                type: 'tool_result',
                tool_use_id: call.id,
                is_error: true,
                content: denyJson,
              });
            }
            continue;
          }

          if (policy.effect === 'ask') {
            const decision = await this.#requestUserApproval(
              state,
              ctx,
              { category, tool: call.name, target, args: parsedArgs.args },
              onEvent,
            );
            if (state.cancelled) return;
            if (decision !== 'allow') {
              const deniedOutput = { ok: false, error: 'Denied by user approval' };
              state.seq += 1;
              onEvent(
                makeEnvelope(
                  { ...ctx, seq: state.seq },
                  'tool.completed',
                  {
                    callId: call.id,
                    tool: call.name,
                    category,
                    target,
                    ok: false,
                    deniedByUser: true,
                  },
                ),
              );
              const denyJson = JSON.stringify(deniedOutput);
              if (this.#config.kind === 'openai-compatible') {
                workingOpenAi.push({ role: 'tool', tool_call_id: call.id, content: denyJson });
              } else {
                anthropicToolResults.push({
                  type: 'tool_result',
                  tool_use_id: call.id,
                  is_error: true,
                  content: denyJson,
                });
              }
              continue;
            }
          }

          state.seq += 1;
          onEvent(
            makeEnvelope(
              { ...ctx, seq: state.seq },
              'tool.started',
              {
                callId: call.id,
                tool: call.name,
                category,
                target,
                args: redactUnknown(parsedArgs.args),
              },
            ),
          );

          const toolAbort = new AbortController();
          state.abortController = toolAbort;
          let toolResult;
          try {
            toolResult = await executeNativeTool(
              call.name,
              parsedArgs.args,
              {
                cwd: state.config.cwd,
                isolationTier: state.config.isolationTier ?? 'protocol_gated',
                signal: toolAbort.signal,
                sessionId,
                ...(state.config.projectId !== undefined ? { projectId: state.config.projectId } : {}),
                ...(this.#mcpBridge !== undefined ? { mcpBridge: this.#mcpBridge } : {}),
                ...(this.#subAgentBridge !== undefined ? { subAgentBridge: this.#subAgentBridge } : {}),
              },
              externalTools,
            );
          } finally {
            state.abortController = null;
          }
          if (state.cancelled) return;

          const safeOutput = redactUnknown(toolResult.output);
          state.seq += 1;
          onEvent(
            makeEnvelope(
              { ...ctx, seq: state.seq },
              'tool.completed',
              {
                callId: call.id,
                tool: call.name,
                category,
                target,
                ok: toolResult.ok,
                summary: toolResult.summary,
                output: safeOutput,
              },
            ),
          );

          const resultJson = redactSecrets(JSON.stringify(safeOutput));
          if (this.#config.kind === 'openai-compatible') {
            workingOpenAi.push({ role: 'tool', tool_call_id: call.id, content: resultJson });
          } else {
            anthropicToolResults.push({
              type: 'tool_result',
              tool_use_id: call.id,
              is_error: !toolResult.ok,
              content: resultJson,
            });
          }
        }

        if (this.#config.kind === 'anthropic-api') {
          workingAnthropic.push({ role: 'user', content: anthropicToolResults });
        }
      }

      throw new Error(`Exceeded maximum tool-calling iterations (${this.#maxToolIterations})`);
    } catch (err) {
      if (state.cancelled) {
        return;
      }
      throw err instanceof Error ? err : new Error(String(err));
    } finally {
      state.abortController = null;
    }
  }

  async respondToApproval(sessionId: string, response: ApprovalResponseInput): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state) return;
    const pending = state.pendingApprovals.get(response.approvalId);
    if (!pending) return;
    if (pending.actionDigest !== response.actionDigest) {
      return;
    }
    state.pendingApprovals.delete(response.approvalId);
    pending.resolve(response.decision);
  }

  async cancel(sessionId: string): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state) return;
    state.cancelled = true;
    state.abortController?.abort();
    for (const [approvalId, pending] of state.pendingApprovals.entries()) {
      state.pendingApprovals.delete(approvalId);
      pending.resolve('deny');
    }
  }

  async dispose(sessionId: string): Promise<void> {
    await this.cancel(sessionId);
    this.#sessions.delete(sessionId);
  }
}
