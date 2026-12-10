import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ActionCategory, IsolationTier, PermissionProfile } from '@sapcode/contracts';
import {
  assertPathWithinRoot,
  buildSandboxedSpawn,
  detectOsSandboxCapabilities,
  PathSecurityError,
  redactSecrets,
  SandboxUnavailableError,
} from '@sapcode/security';

export interface NativeToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly category: ActionCategory;
}

export interface NativeExternalToolSpec {
  readonly name: string;
  readonly serverId: string;
  readonly toolName: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly category: ActionCategory;
}

export interface NativeMcpToolBridge {
  listTools(projectId: string): Promise<readonly NativeExternalToolSpec[]>;
  callTool(
    projectId: string,
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<unknown>;
}

export interface NativeSubAgentBridge {
  spawnSubAgent(input: {
    readonly parentSessionId: string;
    readonly presetId?: string;
    readonly role?: string;
    readonly prompt: string;
    readonly runtimeId?: string;
    readonly useIsolatedWorktree?: boolean;
  }): Promise<{
    readonly subAgentId: string;
    readonly childSessionId: string;
    readonly runtimeId: string;
    readonly status: string;
    readonly summary: string;
    readonly error?: string;
  }>;
}

export type SessionPolicyResolver = (
  sessionId: string,
) => Promise<PermissionProfile | undefined>;

export interface NativeToolExecutionContext {
  readonly cwd: string;
  readonly isolationTier: IsolationTier;
  readonly signal?: AbortSignal;
  readonly sessionId?: string;
  readonly projectId?: string;
  readonly mcpBridge?: NativeMcpToolBridge;
  readonly subAgentBridge?: NativeSubAgentBridge;
}

export interface NativeToolExecutionResult {
  readonly ok: boolean;
  readonly summary: string;
  readonly output: unknown;
}

const SKIPPED_DIRS = new Set(['.git', 'node_modules', 'dist']);
const MAX_READ_BYTES = 64 * 1024;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
const MAX_CMD_OUTPUT_BYTES = 32 * 1024;

export const BUILTIN_NATIVE_TOOLS: readonly NativeToolDefinition[] = [
  {
    name: 'list_files',
    description: 'List files and directories inside a relative workspace path.',
    category: 'file.read',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative workspace path (default ".")' },
        maxEntries: { type: 'number', description: 'Maximum entries to return (default 100, max 200)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_file',
    description: 'Read UTF-8 text content from a workspace file with optional 1-based line range.',
    category: 'file.read',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to file' },
        startLine: { type: 'number', description: 'Optional 1-based start line' },
        endLine: { type: 'number', description: 'Optional 1-based end line' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_files',
    description: 'Search text lines inside workspace files matching a literal substring.',
    category: 'file.read',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Substring to match' },
        path: { type: 'string', description: 'Relative directory or file path (default ".")' },
        maxMatches: { type: 'number', description: 'Maximum matching lines to return (default 30, max 50)' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a UTF-8 file inside the workspace.',
    category: 'file.write',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path to write' },
        content: { type: 'string', description: 'Full UTF-8 file content' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'patch_file',
    description: 'Replace an exact text occurrence inside an existing workspace file.',
    category: 'file.write',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path to edit' },
        target: { type: 'string', description: 'Exact existing text to replace' },
        replacement: { type: 'string', description: 'Replacement text' },
      },
      required: ['path', 'target', 'replacement'],
      additionalProperties: false,
    },
  },
  {
    name: 'run_command',
    description: 'Execute a workspace command inside the OS sandbox (no shell interpolation).',
    category: 'process.exec',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Executable name or path' },
        args: { type: 'array', items: { type: 'string' }, description: 'Argument vector' },
        timeoutMs: { type: 'number', description: 'Timeout in ms (default 30000, max 120000)' },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
];

export const SPAWN_SUBAGENT_TOOL_DEFINITION: NativeToolDefinition = {
  name: 'spawn_subagent',
  description:
    'Delegate a focused subtask or codebase research to an isolated specialist sub-agent (can target a different runtime/model) and receive its summarized findings.',
  category: 'file.read',
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Clear task or question for the sub-agent' },
      presetId: {
        type: 'string',
        enum: ['researcher', 'reviewer', 'security', 'tester'],
        description: 'Specialist preset role (default researcher)',
      },
      role: { type: 'string', description: 'Optional custom role label' },
      runtimeId: {
        type: 'string',
        description: 'Optional target runtime ID (e.g. gemini, codex, claude, ollama-local)',
      },
      useIsolatedWorktree: {
        type: 'boolean',
        description: 'Run sub-agent inside an isolated Git worktree if it edits files',
      },
    },
    required: ['prompt'],
    additionalProperties: false,
  },
};

export function formatToolsForOpenAi(
  tools: readonly Pick<NativeToolDefinition, 'name' | 'description' | 'parameters'>[],
): Array<{
  readonly type: 'function';
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}> {
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

export function formatToolsForAnthropic(
  tools: readonly Pick<NativeToolDefinition, 'name' | 'description' | 'parameters'>[],
): Array<{
  readonly name: string;
  readonly description: string;
  readonly input_schema: Record<string, unknown>;
}> {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));
}

export function extractToolTarget(toolName: string, args: Record<string, unknown>): string {
  if (toolName === 'run_command') {
    const cmd = typeof args.command === 'string' ? args.command : '';
    const argList = Array.isArray(args.args)
      ? args.args.filter((item): item is string => typeof item === 'string')
      : [];
    return [cmd, ...argList].filter(Boolean).join(' ') || 'run_command';
  }
  if (typeof args.path === 'string' && args.path.trim().length > 0) {
    return args.path.trim();
  }
  if (typeof args.query === 'string' && args.query.trim().length > 0) {
    return args.query.trim();
  }
  return toolName;
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(raw)));
}

function listFilesTool(cwd: string, args: Record<string, unknown>): NativeToolExecutionResult {
  const relPath = typeof args.path === 'string' && args.path.trim().length > 0 ? args.path.trim() : '.';
  const maxEntries = clampInt(args.maxEntries, 100, 1, 200);
  const absDir = assertPathWithinRoot(cwd, relPath, { allowGitMetadata: false });
  const stat = fs.statSync(absDir);
  if (!stat.isDirectory()) {
    return {
      ok: true,
      summary: `Single file: ${relPath}`,
      output: { ok: true, entries: [relPath], truncated: false },
    };
  }

  const canonicalRoot = fs.realpathSync(cwd);
  const entries: string[] = [];
  let truncated = false;
  const queue: string[] = [absDir];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const dirents = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of dirents) {
      if (SKIPPED_DIRS.has(dirent.name)) continue;
      const full = path.join(current, dirent.name);
      const rel = path.relative(canonicalRoot, full) || '.';
      entries.push(dirent.isDirectory() ? `${rel}/` : rel);
      if (entries.length >= maxEntries) {
        truncated = true;
        break;
      }
      if (dirent.isDirectory()) {
        queue.push(full);
      }
    }
    if (truncated) break;
  }

  return {
    ok: true,
    summary: `Listed ${entries.length} entries in ${relPath}`,
    output: { ok: true, entries, truncated },
  };
}

function readFileTool(cwd: string, args: Record<string, unknown>): NativeToolExecutionResult {
  const relPath = typeof args.path === 'string' ? args.path.trim() : '';
  if (!relPath) {
    return { ok: false, summary: 'Missing path argument', output: { ok: false, error: 'Missing path' } };
  }
  const absPath = assertPathWithinRoot(cwd, relPath, { allowGitMetadata: false });
  const raw = fs.readFileSync(absPath, 'utf8');
  const lines = raw.split('\n');
  const startLine = clampInt(args.startLine, 1, 1, Math.max(1, lines.length));
  const endLine = clampInt(args.endLine, lines.length, startLine, lines.length);
  const slice = lines.slice(startLine - 1, endLine).join('\n');
  const truncated = slice.length > MAX_READ_BYTES;
  const content = redactSecrets(truncated ? slice.slice(0, MAX_READ_BYTES) : slice);

  return {
    ok: true,
    summary: `Read ${relPath} (${startLine}-${endLine})`,
    output: { ok: true, path: relPath, startLine, endLine, totalLines: lines.length, truncated, content },
  };
}

function searchFilesTool(cwd: string, args: Record<string, unknown>): NativeToolExecutionResult {
  const query = typeof args.query === 'string' ? args.query : '';
  if (!query) {
    return { ok: false, summary: 'Missing query argument', output: { ok: false, error: 'Missing query' } };
  }
  const relPath = typeof args.path === 'string' && args.path.trim().length > 0 ? args.path.trim() : '.';
  const maxMatches = clampInt(args.maxMatches, 30, 1, 50);
  const startAbs = assertPathWithinRoot(cwd, relPath, { allowGitMetadata: false });
  const canonicalRoot = fs.realpathSync(cwd);
  const matches: Array<{ readonly file: string; readonly line: number; readonly text: string }> = [];

  const stack: string[] = [startAbs];
  while (stack.length > 0 && matches.length < maxMatches) {
    const cur = stack.pop()!;
    const stat = fs.statSync(cur);
    if (stat.isDirectory()) {
      const dirents = fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (let i = dirents.length - 1; i >= 0; i -= 1) {
        const d = dirents[i]!;
        if (SKIPPED_DIRS.has(d.name)) continue;
        stack.push(path.join(cur, d.name));
      }
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_SEARCH_FILE_BYTES) continue;
    const buf = fs.readFileSync(cur);
    if (buf.includes(0)) continue;
    const rel = path.relative(canonicalRoot, cur);
    const fileLines = buf.toString('utf8').split('\n');
    for (let idx = 0; idx < fileLines.length; idx += 1) {
      const lineText = fileLines[idx] ?? '';
      if (lineText.includes(query)) {
        matches.push({
          file: rel,
          line: idx + 1,
          text: redactSecrets(lineText.slice(0, 300)),
        });
        if (matches.length >= maxMatches) break;
      }
    }
  }

  return {
    ok: true,
    summary: `Found ${matches.length} matches for "${query}"`,
    output: { ok: true, query, matches },
  };
}

function writeFileTool(cwd: string, args: Record<string, unknown>): NativeToolExecutionResult {
  const relPath = typeof args.path === 'string' ? args.path.trim() : '';
  const content = typeof args.content === 'string' ? args.content : undefined;
  if (!relPath || content === undefined) {
    return {
      ok: false,
      summary: 'Missing path or content',
      output: { ok: false, error: 'write_file requires string path and content' },
    };
  }
  const absPath = assertPathWithinRoot(cwd, relPath, { allowGitMetadata: false });
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, content, 'utf8');
  const bytesWritten = Buffer.byteLength(content, 'utf8');
  return {
    ok: true,
    summary: `Wrote ${relPath} (${bytesWritten} bytes)`,
    output: { ok: true, path: relPath, bytesWritten },
  };
}

function patchFileTool(cwd: string, args: Record<string, unknown>): NativeToolExecutionResult {
  const relPath = typeof args.path === 'string' ? args.path.trim() : '';
  const target = typeof args.target === 'string' ? args.target : undefined;
  const replacement = typeof args.replacement === 'string' ? args.replacement : undefined;
  if (!relPath || target === undefined || replacement === undefined || target.length === 0) {
    return {
      ok: false,
      summary: 'Missing path, target, or replacement',
      output: { ok: false, error: 'patch_file requires non-empty path, target, and replacement' },
    };
  }
  const absPath = assertPathWithinRoot(cwd, relPath, { allowGitMetadata: false });
  const existing = fs.readFileSync(absPath, 'utf8');
  const idx = existing.indexOf(target);
  if (idx === -1) {
    return {
      ok: false,
      summary: `Target text not found in ${relPath}`,
      output: { ok: false, error: 'Target text not found' },
    };
  }
  const updated = `${existing.slice(0, idx)}${replacement}${existing.slice(idx + target.length)}`;
  fs.writeFileSync(absPath, updated, 'utf8');
  return {
    ok: true,
    summary: `Patched ${relPath}`,
    output: { ok: true, path: relPath, bytesWritten: Buffer.byteLength(updated, 'utf8') },
  };
}

async function runCommandTool(
  args: Record<string, unknown>,
  ctx: NativeToolExecutionContext,
): Promise<NativeToolExecutionResult> {
  const command = typeof args.command === 'string' ? args.command.trim() : '';
  if (!command) {
    return { ok: false, summary: 'Missing command', output: { ok: false, error: 'Missing command' } };
  }
  const cmdArgs = Array.isArray(args.args)
    ? args.args.filter((item): item is string => typeof item === 'string')
    : [];
  const timeoutMs = clampInt(args.timeoutMs, 30_000, 500, 120_000);

  const caps = detectOsSandboxCapabilities();
  const mustSandbox = ctx.isolationTier === 'os_sandboxed' || caps.supported;

  let spawnCommand = command;
  let spawnArgs: readonly string[] = cmdArgs;
  let spawnCwd = assertPathWithinRoot(ctx.cwd, '.', { allowGitMetadata: true });
  let engine = 'none';
  let sandboxed = false;

  if (mustSandbox) {
    const wrapped = buildSandboxedSpawn({
      command,
      args: cmdArgs,
      cwd: ctx.cwd,
      allowNetwork: false,
    });
    spawnCommand = wrapped.command;
    spawnArgs = wrapped.args;
    spawnCwd = wrapped.canonicalCwd;
    engine = wrapped.engine;
    sandboxed = true;
  }

  return await new Promise<NativeToolExecutionResult>((resolve) => {
    const child = spawn(spawnCommand, [...spawnArgs], {
      cwd: spawnCwd,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });

    let stdout = '';
    let stderr = '';
    let finished = false;

    const killChild = () => {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
        }, 500).unref();
      }
    };

    const timer = setTimeout(killChild, timeoutMs);
    const onAbort = () => killChild();
    ctx.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_CMD_OUTPUT_BYTES) {
        stdout += chunk.toString('utf8').slice(0, MAX_CMD_OUTPUT_BYTES - stdout.length);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_CMD_OUTPUT_BYTES) {
        stderr += chunk.toString('utf8').slice(0, MAX_CMD_OUTPUT_BYTES - stderr.length);
      }
    });

    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      ctx.signal?.removeEventListener('abort', onAbort);
      const msg = redactSecrets(err.message);
      resolve({
        ok: false,
        summary: `Command failed: ${msg}`,
        output: { ok: false, error: msg, sandboxed, engine },
      });
    });

    child.on('exit', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      ctx.signal?.removeEventListener('abort', onAbort);
      const exitCode = code ?? -1;
      const safeStdout = redactSecrets(stdout);
      const safeStderr = redactSecrets(stderr);
      resolve({
        ok: exitCode === 0,
        summary: `Exited ${exitCode} (${engine})`,
        output: {
          ok: exitCode === 0,
          exitCode,
          stdout: safeStdout,
          stderr: safeStderr,
          sandboxed,
          engine,
        },
      });
    });
  });
}

export async function executeNativeTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: NativeToolExecutionContext,
  externalTools: readonly NativeExternalToolSpec[] = [],
): Promise<NativeToolExecutionResult> {
  try {
    switch (toolName) {
      case 'list_files':
        return listFilesTool(ctx.cwd, args);
      case 'read_file':
        return readFileTool(ctx.cwd, args);
      case 'search_files':
        return searchFilesTool(ctx.cwd, args);
      case 'write_file':
        return writeFileTool(ctx.cwd, args);
      case 'patch_file':
        return patchFileTool(ctx.cwd, args);
      case 'run_command':
        return await runCommandTool(args, ctx);
      case 'spawn_subagent': {
        if (!ctx.subAgentBridge || !ctx.sessionId) {
          return {
            ok: false,
            summary: 'Sub-agent bridge unavailable in this session',
            output: { ok: false, error: 'Sub-agent delegation unavailable in this session' },
          };
        }
        const subPrompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
        if (!subPrompt) {
          return {
            ok: false,
            summary: 'Missing sub-agent prompt',
            output: { ok: false, error: 'spawn_subagent requires a non-empty prompt' },
          };
        }
        const presetId = typeof args.presetId === 'string' && args.presetId.trim() ? args.presetId.trim() : undefined;
        const role = typeof args.role === 'string' && args.role.trim() ? args.role.trim() : undefined;
        const runtimeId = typeof args.runtimeId === 'string' && args.runtimeId.trim() ? args.runtimeId.trim() : undefined;
        const useIsolatedWorktree = args.useIsolatedWorktree === true;
        const spawned = await ctx.subAgentBridge.spawnSubAgent({
          parentSessionId: ctx.sessionId,
          prompt: subPrompt,
          ...(presetId !== undefined ? { presetId } : {}),
          ...(role !== undefined ? { role } : {}),
          ...(runtimeId !== undefined ? { runtimeId } : {}),
          ...(useIsolatedWorktree ? { useIsolatedWorktree } : {}),
        });
        const ok = spawned.status === 'succeeded';
        return {
          ok,
          summary: `Sub-agent (${spawned.runtimeId}) ${spawned.status}`,
          output: spawned,
        };
      }
      default: {
        const ext = externalTools.find((item) => item.name === toolName);
        if (!ext || !ctx.mcpBridge || !ctx.projectId) {
          return {
            ok: false,
            summary: `Unknown tool: ${toolName}`,
            output: { ok: false, error: `Unknown tool: ${toolName}` },
          };
        }
        const rawResult = await ctx.mcpBridge.callTool(
          ctx.projectId,
          ext.serverId,
          ext.toolName,
          args,
        );
        return {
          ok: true,
          summary: `MCP ${ext.toolName} completed`,
          output: { ok: true, result: rawResult },
        };
      }
    }
  } catch (err) {
    if (err instanceof PathSecurityError || err instanceof SandboxUnavailableError) {
      const msg = redactSecrets(err.message);
      return {
        ok: false,
        summary: `Security block: ${msg}`,
        output: { ok: false, error: msg, code: err.code },
      };
    }
    const msg = redactSecrets(err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      summary: `Tool error: ${msg}`,
      output: { ok: false, error: msg },
    };
  }
}
