import { spawn } from 'node:child_process';

export interface ShortCommandResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

/**
 * Non-blocking short-lived command runner used by provider adapters to inspect CLI auth status,
 * model catalogs, and usage limits without blocking on stdin.
 */
export function runShortCommand(
  command: string,
  args: readonly string[],
  options: {
    readonly timeoutMs?: number;
    readonly env?: Record<string, string | undefined>;
    readonly cwd?: string;
  } = {},
): Promise<ShortCommandResult> {
  const timeoutMs = options.timeoutMs ?? 4_000;
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;

    const child = spawn(command, [...args], {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...(options.env ?? {}) },
      ...(process.platform === 'win32' && /\.(cmd|bat)$/iu.test(command) ? { shell: true } : {}),
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      resolve({
        exitCode: null,
        signal: 'SIGKILL',
        stdout,
        stderr,
        errorCode: 'ETIMEDOUT',
        errorMessage: `Command timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: null,
        signal: null,
        stdout,
        stderr,
        ...(err.code ? { errorCode: err.code } : {}),
        errorMessage: err.message,
      });
    });

    child.on('exit', (exitCode, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode,
        signal,
        stdout,
        stderr,
      });
    });
  });
}
