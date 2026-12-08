import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain } from 'electron';

interface CoreConnectionInfo {
  readonly ready: true;
  readonly pid: number;
  readonly baseUrl: string;
  readonly wsBaseUrl: string;
  readonly port: number | null;
  readonly socketPath: string | null;
  readonly token: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const smokeExit = process.argv.includes('--smoke-exit');
const dbArg = process.argv.find((arg) => arg.startsWith('--db-path='));
const dbPath = dbArg ? dbArg.slice('--db-path='.length) : path.join(os.homedir(), '.sapcode', 'core.sqlite');

function resolveCoreDaemonPath(): string {
  const coreEntry = fileURLToPath(import.meta.resolve('@sapcode/core'));
  const daemonPath = path.join(path.dirname(coreEntry), 'daemon.js');
  if (!fs.existsSync(daemonPath)) {
    throw new Error(`Detached core daemon not found at ${daemonPath}`);
  }
  return daemonPath;
}

function spawnDetachedCore(targetDbPath: string): Promise<CoreConnectionInfo> {
  const daemonPath = resolveCoreDaemonPath();
  const nodeBin = process.env.SAPCODE_NODE_BIN ?? 'node';

  const child = spawn(nodeBin, [daemonPath], {
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: {
      ...process.env,
      SAPCODE_DB_PATH: targetDbPath,
      SAPCODE_PORT: '0',
    },
  });

  let stderrBuf = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrBuf += chunk.toString('utf8');
  });

  return new Promise<CoreConnectionInfo>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for SapCode Core daemon. stderr=${stderrBuf}`));
    }, 10_000);

    child.once('message', (msg) => {
      clearTimeout(timeout);
      child.disconnect();
      child.unref();
      resolve(msg as CoreConnectionInfo);
    });

    child.once('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });

    child.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`SapCode Core exited prematurely (code=${code ?? 'null'}): ${stderrBuf}`));
    });
  });
}

async function boot(): Promise<void> {
  await app.whenReady();
  const core = await spawnDetachedCore(dbPath);

  ipcMain.handle('sapcode:get-core-connection', () => ({
    baseUrl: core.baseUrl,
    wsBaseUrl: core.wsBaseUrl,
    token: core.token,
    corePid: core.pid,
  }));

  const win = new BrowserWindow({
    width: 1240,
    height: 820,
    show: false,
    title: 'SapCode',
    webPreferences: {
      preload: path.resolve(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once('ready-to-show', () => {
    if (!smokeExit) {
      win.show();
    }
  });

  ipcMain.once('sapcode:ready', (_event, payload: { readonly healthOk: boolean }) => {
    if (smokeExit) {
      console.log(
        'DESKTOP_SMOKE_OK:' +
          JSON.stringify({
            corePid: core.pid,
            baseUrl: core.baseUrl,
            token: core.token,
            healthOk: payload.healthOk,
          }),
      );
      app.quit();
    }
  });

  await win.loadFile(path.resolve(__dirname, '../renderer/index.html'));
}

void boot().catch((err) => {
  console.error('Desktop boot failed:', err);
  app.exit(1);
});

app.on('window-all-closed', () => {
  // Closing desktop shell intentionally leaves detached headless core alive (SES-01).
  app.quit();
});
