import crypto from 'node:crypto';
import type {
  AgentHealth,
  CapabilityMatrix,
  EventEnvelopeV1,
  NativeProviderConfig,
} from '@sapcode/contracts';
import { SCHEMA_VERSION_V1 } from '@sapcode/contracts';
import type {
  AgentAdapter,
  AgentEventListener,
  AgentSessionConfig,
  AgentSessionHandle,
  ApprovalResponseInput,
} from '@sapcode/agent-core';
import {
  redactSecrets,
  VaultUnavailableError,
  type CredentialVault,
} from '@sapcode/security';

export interface ChatHistoryMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

interface NativeHttpSessionState {
  readonly config: AgentSessionConfig;
  readonly history: ChatHistoryMessage[];
  abortController: AbortController | null;
  cancelled: boolean;
  seq: number;
}

export interface NativeHttpModelAdapterOptions {
  readonly config: NativeProviderConfig;
  readonly vault: CredentialVault;
}

export function normalizeVaultAccountKey(ref: string): string {
  return ref.startsWith('vault:') ? ref.slice('vault:'.length) : ref;
}

function buildProviderEndpoint(baseUrl: string, kind: NativeProviderConfig['kind'], route: 'models' | 'chat'): string {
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

function extractAnthropicDeltaText(raw: Record<string, unknown>): string {
  const type = raw.type;
  if (type === 'content_block_delta' && raw.delta && typeof raw.delta === 'object') {
    const text = (raw.delta as { text?: unknown }).text;
    if (typeof text === 'string') return text;
  }
  if (type === 'message' && Array.isArray(raw.content)) {
    const parts: string[] = [];
    for (const block of raw.content) {
      if (block && typeof block === 'object') {
        const text = (block as { text?: unknown }).text;
        if (typeof text === 'string') parts.push(text);
      }
    }
    return parts.join('');
  }
  return '';
}

export class NativeHttpModelAdapter implements AgentAdapter {
  readonly runtimeId: string;
  readonly displayName: string;
  readonly protocol: NativeProviderConfig['kind'];

  readonly #config: NativeProviderConfig;
  readonly #vault: CredentialVault;
  readonly #sessions = new Map<string, NativeHttpSessionState>();

  constructor(options: NativeHttpModelAdapterOptions) {
    this.#config = options.config;
    this.#vault = options.vault;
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
      structuredApprovals: false,
      cancellation: true,
      sessionResume: true,
      mcpSupport: false,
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
    this.#sessions.set(config.sessionId, {
      config,
      history: [],
      abortController: null,
      cancelled: false,
      seq: 0,
    });
    return { sessionId: config.sessionId, runtimeId: this.runtimeId };
  }

  async sendMessage(
    sessionId: string,
    prompt: string,
    onEvent: AgentEventListener,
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
    const messages = [...state.history, { role: 'user' as const, content: prompt }];

    const requestBody =
      this.#config.kind === 'openai-compatible'
        ? {
            model,
            stream: true,
            messages,
          }
        : {
            model,
            stream: true,
            max_tokens: 4096,
            messages,
          };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.#config.timeoutMs);
    state.abortController = controller;
    state.cancelled = false;

    const runId = `run_${crypto.randomUUID()}`;
    const correlationId = `cor_${sessionId}`;
    let accumulatedText = '';

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: this.#buildHeaders(resolved.apiKey),
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        const safeDetail = redactSecrets(errBody.slice(0, 400));
        throw new Error(
          `${this.#config.displayName} returned HTTP ${response.status}${safeDetail ? `: ${safeDetail}` : ''}`,
        );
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

            const deltaText =
              this.#config.kind === 'openai-compatible'
                ? extractOpenAiDeltaText(parsed)
                : extractAnthropicDeltaText(parsed);

            if (deltaText.length > 0) {
              const safeDelta = redactSecrets(deltaText);
              accumulatedText += safeDelta;
              state.seq += 1;
              onEvent(
                makeEnvelope(
                  { sessionId, runId, correlationId, seq: state.seq },
                  'message.delta',
                  { text: safeDelta, model },
                ),
              );
            }
          }
        }
      } else {
        const json = (await response.json()) as Record<string, unknown>;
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
              { sessionId, runId, correlationId, seq: state.seq },
              'message.delta',
              { text: safeText, model },
            ),
          );
        }
      }

      state.history.push({ role: 'user', content: prompt });
      state.history.push({ role: 'assistant', content: accumulatedText });

      state.seq += 1;
      onEvent(
        makeEnvelope(
          { sessionId, runId, correlationId, seq: state.seq },
          'message.completed',
          { text: accumulatedText, model },
        ),
      );
    } catch (err) {
      if (state.cancelled) {
        return;
      }
      throw err instanceof Error ? err : new Error(String(err));
    } finally {
      clearTimeout(timeout);
      state.abortController = null;
    }
  }

  async respondToApproval(_sessionId: string, _response: ApprovalResponseInput): Promise<void> {
    // Native HTTP endpoints do not hold interactive protocol-level approval gates.
  }

  async cancel(sessionId: string): Promise<void> {
    const state = this.#sessions.get(sessionId);
    if (!state) return;
    state.cancelled = true;
    state.abortController?.abort();
  }

  async dispose(sessionId: string): Promise<void> {
    await this.cancel(sessionId);
    this.#sessions.delete(sessionId);
  }
}
