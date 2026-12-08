import fs from 'node:fs';
import path from 'node:path';
import type { OsSandboxCapabilities, OsSandboxEngine } from '@sapcode/contracts';
import { assertPathWithinRoot } from './path-guard.js';

export class SandboxUnavailableError extends Error {
  readonly code = 'OS_SANDBOX_UNAVAILABLE' as const;

  constructor(message: string) {
    super(message);
    this.name = 'SandboxUnavailableError';
  }
}

export interface SandboxedSpawnCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly engine: Exclude<OsSandboxEngine, 'none'>;
  readonly canonicalCwd: string;
}

function findBinaryInPath(name: string): string | null {
  const envPath = process.env.PATH ?? '';
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Keep searching
    }
  }
  return null;
}

export function detectOsSandboxCapabilities(
  platform: NodeJS.Platform = process.platform,
): OsSandboxCapabilities {
  if (platform === 'darwin') {
    const supported = fs.existsSync('/usr/bin/sandbox-exec');
    return {
      platform,
      supported,
      engine: supported ? 'macos-seatbelt' : 'none',
      diagnostic: supported
        ? 'macOS Seatbelt (/usr/bin/sandbox-exec) ready for write & network confinement'
        : '/usr/bin/sandbox-exec missing on macOS host',
    };
  }

  if (platform === 'linux') {
    const bwrapPath = fs.existsSync('/usr/bin/bwrap') ? '/usr/bin/bwrap' : findBinaryInPath('bwrap');
    return {
      platform,
      supported: bwrapPath !== null,
      engine: bwrapPath !== null ? 'linux-bwrap' : 'none',
      diagnostic:
        bwrapPath !== null
          ? `Linux bubblewrap ready at ${bwrapPath}`
          : 'bubblewrap (bwrap) binary not found; os_sandboxed fails closed',
    };
  }

  return {
    platform,
    supported: false,
    engine: 'none',
    diagnostic: `No supported kernel sandbox engine available on platform "${platform}"`,
  };
}

function escapeSbplString(value: string): string {
  return value.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"');
}

export function buildSandboxedSpawn(options: {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly allowNetwork?: boolean;
  readonly platform?: NodeJS.Platform;
}): SandboxedSpawnCommand {
  const platform = options.platform ?? process.platform;
  if (/[\r\n\0]/u.test(options.command) || options.args.some((a) => /[\r\n\0]/u.test(a))) {
    throw new SandboxUnavailableError('Command arguments contain invalid control characters');
  }

  const canonicalCwd = assertPathWithinRoot(options.cwd, '.', { allowGitMetadata: true });
  const allowNetwork = options.allowNetwork ?? false;

  if (platform === 'darwin') {
    if (!fs.existsSync('/usr/bin/sandbox-exec')) {
      throw new SandboxUnavailableError('/usr/bin/sandbox-exec not found on macOS');
    }
    const escapedCwd = escapeSbplString(canonicalCwd);
    const networkDirective = allowNetwork ? '' : '(deny network*)';
    const profile = `(version 1)(allow default)(deny file-write*)(allow file-write* (subpath "${escapedCwd}") (literal "/dev/null"))${networkDirective}`;

    return {
      command: '/usr/bin/sandbox-exec',
      args: ['-p', profile, options.command, ...options.args],
      engine: 'macos-seatbelt',
      canonicalCwd,
    };
  }

  if (platform === 'linux') {
    const bwrapPath = fs.existsSync('/usr/bin/bwrap') ? '/usr/bin/bwrap' : findBinaryInPath('bwrap');
    if (!bwrapPath) {
      throw new SandboxUnavailableError('Linux bwrap binary not found');
    }
    return {
      command: bwrapPath,
      args: [
        '--ro-bind',
        '/',
        '/',
        '--bind',
        canonicalCwd,
        canonicalCwd,
        '--tmpfs',
        '/tmp',
        '--unshare-pid',
        ...(allowNetwork ? [] : ['--unshare-net']),
        '--',
        options.command,
        ...options.args,
      ],
      engine: 'linux-bwrap',
      canonicalCwd,
    };
  }

  throw new SandboxUnavailableError(`OS sandboxing unavailable on platform "${platform}"`);
}
