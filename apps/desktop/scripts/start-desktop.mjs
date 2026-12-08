import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const desktopDir = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(desktopDir, '../..');
const mainEntry = path.join(desktopDir, 'dist', 'main', 'index.js');

if (!fs.existsSync(mainEntry)) {
  console.error(
    `Missing desktop build at ${mainEntry}. Run "pnpm build" from the repository root first.`,
  );
  process.exit(1);
}

const electronBinary = require('electron');
const ptyBinaryName = process.platform === 'win32' ? 'sapcode-pty-host.exe' : 'sapcode-pty-host';
const ptyBinary = path.join(repoRoot, 'native', 'pty-host', 'target', 'release', ptyBinaryName);

const childEnv = {
  ...process.env,
  SAPCODE_NODE_BIN: process.execPath,
  ...(fs.existsSync(ptyBinary) ? { SAPCODE_PTY_HOST_BIN: ptyBinary } : {}),
};

const child = spawn(String(electronBinary), [mainEntry, ...process.argv.slice(2)], {
  cwd: desktopDir,
  stdio: 'inherit',
  env: childEnv,
});

child.on('error', (err) => {
  console.error('Failed to launch SapCode Desktop:', err.message);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
