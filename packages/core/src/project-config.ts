import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  SapCodeProjectConfigSchema,
  type ProjectConfigResponse,
  type SapCodeProjectConfig,
} from '@sapcode/contracts';
import { assertPathWithinRoot, redactSecrets } from '@sapcode/security';

export const SAPCODE_PROJECT_CONFIG_FILE = 'sapcode.json';

export function loadProjectConfig(projectRoot: string): ProjectConfigResponse {
  const configPath = path.join(projectRoot, SAPCODE_PROJECT_CONFIG_FILE);
  if (!fs.existsSync(configPath)) {
    return {
      exists: false,
      path: configPath,
      config: SapCodeProjectConfigSchema.parse({}),
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    return {
      exists: true,
      path: configPath,
      config: SapCodeProjectConfigSchema.parse({}),
    };
  }
  const parsed = SapCodeProjectConfigSchema.safeParse(raw);
  return {
    exists: true,
    path: configPath,
    config: parsed.success ? parsed.data : SapCodeProjectConfigSchema.parse({}),
  };
}

export function saveProjectConfig(
  projectRoot: string,
  input: SapCodeProjectConfig,
): ProjectConfigResponse {
  const validated = SapCodeProjectConfigSchema.parse(input);
  const configPath = path.join(projectRoot, SAPCODE_PROJECT_CONFIG_FILE);
  fs.writeFileSync(configPath, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
  return {
    exists: true,
    path: configPath,
    config: validated,
  };
}

function runShellSetupCommand(
  cwd: string,
  command: string,
  timeoutMs = 30_000,
): Promise<{ readonly command: string; readonly ok: boolean; readonly output: string }> {
  const shell = process.platform === 'win32' ? 'cmd' : '/bin/sh';
  const args = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', command];
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    const child = spawn(shell, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      resolve({
        command,
        ok: false,
        output: redactSecrets(`Setup command timed out after ${timeoutMs}ms\n${out}`).slice(0, 1000),
      });
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        command,
        ok: false,
        output: redactSecrets(err.message).slice(0, 1000),
      });
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        command,
        ok: code === 0,
        output: redactSecrets(out.trim()).slice(0, 1000),
      });
    });
  });
}

export async function applyWorktreeSetup(
  projectRoot: string,
  worktreePath: string,
  config: SapCodeProjectConfig,
): Promise<{
  readonly copiedFiles: string[];
  readonly commandsRun: Array<{ readonly command: string; readonly ok: boolean; readonly output: string }>;
}> {
  const copiedFiles: string[] = [];
  for (const rel of config.copyFiles) {
    try {
      const srcPath = assertPathWithinRoot(projectRoot, rel);
      const dstPath = assertPathWithinRoot(worktreePath, rel);
      if (!fs.existsSync(srcPath) || fs.statSync(srcPath).isDirectory()) continue;
      fs.mkdirSync(path.dirname(dstPath), { recursive: true });
      fs.copyFileSync(srcPath, dstPath);
      copiedFiles.push(rel);
    } catch {
      // Ignore out-of-bounds or unreadable optional copyFiles entries safely
    }
  }

  const commands = [
    ...config.worktreeSetupCommands,
    ...config.scripts.filter((s) => s.runOnWorktreeCreate).map((s) => s.command),
  ];
  const commandsRun: Array<{ readonly command: string; readonly ok: boolean; readonly output: string }> = [];
  for (const cmd of commands) {
    const res = await runShellSetupCommand(worktreePath, cmd);
    commandsRun.push(res);
  }
  return { copiedFiles, commandsRun };
}
