import { spawn } from 'node:child_process';
import type { AgentHealth } from '@sapcode/contracts';

/**
 * Passive, non-blocking binary probe that detects missing binaries (`ENOENT`),
 * OS-killed / corrupted binaries (`SIGKILL` etc.), and timeouts without triggering interactive logins.
 */
export function probeBinary(
  runtimeId: string,
  command: string,
  args: readonly string[] = ['--version'],
  timeoutMs = 3_000,
): Promise<AgentHealth> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;

    const child = spawn(command, [...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      resolve({
        runtimeId,
        status: 'error',
        binaryPath: command,
        diagnostic: `Binary probe timed out after ${timeoutMs}ms`,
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
      if (err.code === 'ENOENT') {
        resolve({
          runtimeId,
          status: 'missing_binary',
          binaryPath: command,
          diagnostic: `Executable "${command}" not found on PATH`,
        });
        return;
      }
      resolve({
        runtimeId,
        status: 'error',
        binaryPath: command,
        diagnostic: err.message,
      });
    });

    child.on('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      if (signal) {
        resolve({
          runtimeId,
          status: 'binary_crashed',
          binaryPath: command,
          diagnostic: `Binary exited via signal ${signal}`,
        });
        return;
      }

      if (code === 0) {
        const versionLine = stdout.trim().split(/\r?\n/)[0]?.trim();
        resolve({
          runtimeId,
          status: 'ready',
          binaryPath: command,
          ...(versionLine ? { version: versionLine } : {}),
        });
        return;
      }

      resolve({
        runtimeId,
        status: 'error',
        binaryPath: command,
        diagnostic: (stderr || stdout || `Exited with code ${code ?? 'unknown'}`).trim(),
      });
    });
  });
}
