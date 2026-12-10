import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ExternalSessionSource, ExternalSessionSummary } from '@sapcode/contracts';
import { redactSecrets } from '@sapcode/security';

export interface ExternalSessionsScanOptions {
  readonly codexSessionsDir?: string;
  readonly claudeProjectsDir?: string;
}

export interface ParsedExternalMessage {
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

export interface ParsedExternalTranscript {
  readonly externalId?: string;
  readonly cwd?: string;
  readonly updatedAt?: string;
  readonly messages: ParsedExternalMessage[];
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') {
    return content.trim();
  }
  if (!Array.isArray(content)) {
    return '';
  }
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { type?: unknown; text?: unknown; input_text?: unknown };
    if (
      rec.type === 'tool_result' ||
      rec.type === 'tool_use' ||
      rec.type === 'thinking'
    ) {
      continue;
    }
    if (typeof rec.text === 'string' && rec.text.trim().length > 0) {
      parts.push(rec.text.trim());
    } else if (typeof rec.input_text === 'string' && rec.input_text.trim().length > 0) {
      parts.push(rec.input_text.trim());
    }
  }
  return parts.join('\n').trim();
}

export function parseCodexRolloutJsonl(raw: string): ParsedExternalTranscript {
  let externalId: string | undefined;
  let cwd: string | undefined;
  let updatedAt: string | undefined;
  const messages: ParsedExternalMessage[] = [];

  for (const rawLine of raw.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('{')) continue;
    let line: Record<string, unknown>;
    try {
      line = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (typeof line.timestamp === 'string') {
      updatedAt = line.timestamp;
    }

    const lineType = line.type;
    const payload =
      line.payload && typeof line.payload === 'object'
        ? (line.payload as Record<string, unknown>)
        : undefined;
    if (!payload) continue;

    if (lineType === 'session_meta') {
      const id =
        typeof payload.id === 'string'
          ? payload.id
          : typeof payload.session_id === 'string'
            ? payload.session_id
            : undefined;
      if (id) externalId = id;
      if (typeof payload.cwd === 'string' && payload.cwd.trim()) {
        cwd = payload.cwd.trim();
      }
      if (typeof payload.timestamp === 'string' && !updatedAt) {
        updatedAt = payload.timestamp;
      }
      continue;
    }

    if (lineType === 'response_item' && payload.type === 'message') {
      const role = payload.role;
      if (role !== 'user' && role !== 'assistant') continue;
      const text = extractTextContent(payload.content);
      if (!text) continue;
      // Skip Codex bootstrap context XML injected as synthetic user preamble
      if (role === 'user' && (text.startsWith('<environment_context>') || text.startsWith('# AGENTS.md instructions'))) {
        continue;
      }
      messages.push({ role, text: redactSecrets(text) });
    }
  }

  return {
    ...(externalId !== undefined ? { externalId } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    messages,
  };
}

export function parseClaudeProjectJsonl(raw: string): ParsedExternalTranscript {
  let externalId: string | undefined;
  let cwd: string | undefined;
  let updatedAt: string | undefined;
  const messages: ParsedExternalMessage[] = [];

  for (const rawLine of raw.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('{')) continue;
    let line: Record<string, unknown>;
    try {
      line = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (typeof line.sessionId === 'string' && !externalId) {
      externalId = line.sessionId;
    }
    if (typeof line.cwd === 'string' && line.cwd.trim() && !cwd) {
      cwd = line.cwd.trim();
    }
    if (typeof line.timestamp === 'string') {
      updatedAt = line.timestamp;
    }

    if (line.isMeta === true) continue;
    const type = line.type;
    if (type !== 'user' && type !== 'assistant') continue;

    const msg =
      line.message && typeof line.message === 'object'
        ? (line.message as { role?: unknown; content?: unknown })
        : undefined;
    if (!msg) continue;
    const role = msg.role === 'user' || type === 'user' ? 'user' : 'assistant';
    const text = extractTextContent(msg.content);
    if (!text) continue;
    if (role === 'user' && text.startsWith('<command-name>')) continue;
    messages.push({ role, text: redactSecrets(text) });
  }

  return {
    ...(externalId !== undefined ? { externalId } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    messages,
  };
}

function collectJsonlFiles(rootDir: string, skipSubagents: boolean, maxFiles = 120): string[] {
  if (!fs.existsSync(rootDir)) return [];
  const results: string[] = [];
  const stack: string[] = [rootDir];
  while (stack.length > 0 && results.length < maxFiles) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skipSubagents && entry.name === 'subagents') continue;
        stack.push(full);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        results.push(full);
      }
    }
  }
  return results;
}

function deriveTitle(messages: readonly ParsedExternalMessage[], fallbackName: string): string {
  const firstUser = messages.find((m) => m.role === 'user')?.text;
  if (!firstUser) return fallbackName;
  const singleLine = firstUser.replace(/\s+/gu, ' ').trim();
  if (!singleLine) return fallbackName;
  return singleLine.length > 76 ? `${singleLine.slice(0, 75)}…` : singleLine;
}

function isoMtime(filePath: string, parsedIso?: string): string {
  if (parsedIso) {
    const parsedMs = Date.parse(parsedIso);
    if (Number.isFinite(parsedMs) && parsedMs > 0) {
      return new Date(parsedMs).toISOString();
    }
  }
  try {
    return fs.statSync(filePath).mtime.toISOString();
  } catch {
    return new Date(0).toISOString();
  }
}

interface ScannedExternalEntry {
  readonly summary: ExternalSessionSummary;
  readonly messages: ParsedExternalMessage[];
}

function scanAllExternalEntries(
  options: ExternalSessionsScanOptions & { readonly source?: ExternalSessionSource } = {},
): ScannedExternalEntry[] {
  const codexDir = options.codexSessionsDir ?? path.join(os.homedir(), '.codex', 'sessions');
  const claudeDir = options.claudeProjectsDir ?? path.join(os.homedir(), '.claude', 'projects');
  const entries: ScannedExternalEntry[] = [];

  if (!options.source || options.source === 'codex') {
    for (const filePath of collectJsonlFiles(codexDir, false)) {
      let raw: string;
      try {
        raw = fs.readFileSync(filePath, 'utf8');
      } catch {
        continue;
      }
      const parsed = parseCodexRolloutJsonl(raw);
      if (parsed.messages.length === 0) continue;
      const base = path.basename(filePath, '.jsonl');
      const externalId = parsed.externalId ?? base;
      entries.push({
        summary: {
          externalId,
          source: 'codex',
          title: deriveTitle(parsed.messages, base),
          ...(parsed.cwd !== undefined ? { cwd: parsed.cwd } : {}),
          updatedAt: isoMtime(filePath, parsed.updatedAt),
          messageCount: parsed.messages.length,
          filePath,
        },
        messages: parsed.messages,
      });
    }
  }

  if (!options.source || options.source === 'claude') {
    for (const filePath of collectJsonlFiles(claudeDir, true)) {
      let raw: string;
      try {
        raw = fs.readFileSync(filePath, 'utf8');
      } catch {
        continue;
      }
      const parsed = parseClaudeProjectJsonl(raw);
      if (parsed.messages.length === 0) continue;
      const base = path.basename(filePath, '.jsonl');
      const externalId = parsed.externalId ?? base;
      entries.push({
        summary: {
          externalId,
          source: 'claude',
          title: deriveTitle(parsed.messages, base),
          ...(parsed.cwd !== undefined ? { cwd: parsed.cwd } : {}),
          updatedAt: isoMtime(filePath, parsed.updatedAt),
          messageCount: parsed.messages.length,
          filePath,
        },
        messages: parsed.messages,
      });
    }
  }

  entries.sort((a, b) => Date.parse(b.summary.updatedAt) - Date.parse(a.summary.updatedAt));
  return entries;
}

export async function listExternalSessions(
  options: ExternalSessionsScanOptions & {
    readonly source?: ExternalSessionSource;
    readonly limit?: number;
  } = {},
): Promise<ExternalSessionSummary[]> {
  const limit = Math.max(1, Math.min(200, options.limit ?? 40));
  return scanAllExternalEntries(options)
    .slice(0, limit)
    .map((entry) => entry.summary);
}

export async function readExternalSessionTranscript(
  source: ExternalSessionSource,
  externalId: string,
  options: ExternalSessionsScanOptions = {},
): Promise<{
  readonly summary: ExternalSessionSummary;
  readonly messages: ParsedExternalMessage[];
} | null> {
  const entries = scanAllExternalEntries({ ...options, source });
  const match = entries.find((e) => e.summary.externalId === externalId);
  return match ?? null;
}
