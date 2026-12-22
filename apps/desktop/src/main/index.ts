import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, screen, shell, type MenuItemConstructorOptions } from 'electron';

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
const isAutomatedRun =
  smokeExit || process.argv.some((arg) => arg.startsWith('--remote-debugging-port='));
const dbArg = process.argv.find((arg) => arg.startsWith('--db-path='));
const dbPath = dbArg ? dbArg.slice('--db-path='.length) : path.join(os.homedir(), '.sapcode', 'core.sqlite');
const windowStatePath = path.join(os.homedir(), '.sapcode', 'window-state.json');

interface WindowState {
  readonly width: number;
  readonly height: number;
  readonly x?: number;
  readonly y?: number;
  readonly maximized?: boolean;
}

function loadWindowState(): WindowState {
  const defaults: WindowState = { width: 1440, height: 900 };
  if (isAutomatedRun) return defaults;
  try {
    if (!fs.existsSync(windowStatePath)) return defaults;
    const raw = JSON.parse(fs.readFileSync(windowStatePath, 'utf8')) as Partial<WindowState>;
    const width = typeof raw.width === 'number' && Number.isFinite(raw.width) ? Math.max(1024, Math.round(raw.width)) : 1440;
    const height = typeof raw.height === 'number' && Number.isFinite(raw.height) ? Math.max(680, Math.round(raw.height)) : 900;
    const x = typeof raw.x === 'number' && Number.isFinite(raw.x) ? Math.round(raw.x) : undefined;
    const y = typeof raw.y === 'number' && Number.isFinite(raw.y) ? Math.round(raw.y) : undefined;
    const maximized = raw.maximized === true;
    if (x !== undefined && y !== undefined) {
      const displays = screen.getAllDisplays();
      const visibleOnDisplay = displays.some((d) => {
        const b = d.workArea;
        return x + width > b.x + 64 && x < b.x + b.width - 64 && y + height > b.y + 64 && y < b.y + b.height - 64;
      });
      if (visibleOnDisplay) {
        return { width, height, x, y, maximized };
      }
    }
    return { width, height, maximized };
  } catch {
    return defaults;
  }
}

function saveWindowState(win: BrowserWindow): void {
  if (isAutomatedRun || win.isDestroyed()) return;
  try {
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    const nextState: WindowState = {
      width: Math.max(1024, bounds.width),
      height: Math.max(680, bounds.height),
      x: bounds.x,
      y: bounds.y,
      maximized,
    };
    fs.mkdirSync(path.dirname(windowStatePath), { recursive: true });
    fs.writeFileSync(windowStatePath, JSON.stringify(nextState, null, 2), 'utf8');
  } catch {
    // Non-fatal UI bounds write failure
  }
}

function installApplicationMenu(): void {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

let mainWindow: BrowserWindow | null = null;
const hasSingleInstance = isAutomatedRun || app.requestSingleInstanceLock();
if (!hasSingleInstance) {
  app.quit();
} else if (!isAutomatedRun) {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

function resolveCoreDaemonPath(): string {
  const envDaemon = process.env.SAPCODE_CORE_DAEMON_PATH;
  if (envDaemon && fs.existsSync(envDaemon)) {
    return envDaemon;
  }
  if (app.isPackaged) {
    const packagedDaemon = path.join(process.resourcesPath, 'core-runtime', 'dist', 'daemon.js');
    if (!fs.existsSync(packagedDaemon)) {
      throw new Error(`Packaged Core daemon not found at ${packagedDaemon}`);
    }
    return packagedDaemon;
  }
  const coreEntry = fileURLToPath(import.meta.resolve('@sapcode/core'));
  const daemonPath = path.join(path.dirname(coreEntry), 'daemon.js');
  if (!fs.existsSync(daemonPath)) {
    throw new Error(`Detached core daemon not found at ${daemonPath}`);
  }
  return daemonPath;
}

function resolvePtyHostPath(): string | undefined {
  const envBin = process.env.SAPCODE_PTY_HOST_BIN;
  if (envBin && fs.existsSync(envBin)) {
    return envBin;
  }
  if (app.isPackaged) {
    const exeName = process.platform === 'win32' ? 'sapcode-pty-host.exe' : 'sapcode-pty-host';
    const packagedBin = path.join(process.resourcesPath, 'bin', exeName);
    if (fs.existsSync(packagedBin)) {
      return packagedBin;
    }
  }
  return undefined;
}

function spawnDetachedCore(targetDbPath: string): Promise<CoreConnectionInfo> {
  if (targetDbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(targetDbPath), { recursive: true });
  }
  const daemonPath = resolveCoreDaemonPath();
  const ptyHostPath = resolvePtyHostPath();
  const explicitNode = process.env.SAPCODE_NODE_BIN;
  const usePackagedElectronNode = !explicitNode && app.isPackaged;
  const nodeBin = explicitNode ?? (app.isPackaged ? process.execPath : 'node');

  const child = spawn(nodeBin, [daemonPath], {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: {
      ...process.env,
      ...(usePackagedElectronNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      ...(ptyHostPath ? { SAPCODE_PTY_HOST_BIN: ptyHostPath } : {}),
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
  installApplicationMenu();
  const iconPath = path.resolve(__dirname, '../../assets/icon.png');
  const appIcon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : undefined;
  if (process.platform === 'darwin' && appIcon && !appIcon.isEmpty()) {
    app.dock?.setIcon(appIcon);
  }
  const core = await spawnDetachedCore(dbPath);

  ipcMain.handle('sapcode:get-core-connection', () => ({
    baseUrl: core.baseUrl,
    wsBaseUrl: core.wsBaseUrl,
    token: core.token,
    corePid: core.pid,
    platform: process.platform,
  }));

  ipcMain.handle('sapcode:pick-directory', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Open Workspace Folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0 || !result.filePaths[0]) {
      return { canceled: true, path: null, name: null };
    }
    const chosen = result.filePaths[0];
    return { canceled: false, path: chosen, name: path.basename(chosen) };
  });

  ipcMain.handle(
    'sapcode:open-external-ide',
    async (
      _event,
      payload: { readonly targetPath: string; readonly ide: 'code' | 'cursor' | 'zed' | 'default' },
    ): Promise<{ readonly ok: boolean; readonly error?: string }> => {
      if (!payload || typeof payload.targetPath !== 'string' || !fs.existsSync(payload.targetPath)) {
        return { ok: false, error: 'PATH_NOT_FOUND' };
      }
      if (payload.ide === 'default') {
        const result = await shell.openPath(payload.targetPath);
        return result === '' ? { ok: true } : { ok: false, error: result };
      }
      const allowedBinaries: Record<'code' | 'cursor' | 'zed', string> = {
        code: 'code',
        cursor: 'cursor',
        zed: 'zed',
      };
      const bin = allowedBinaries[payload.ide];
      return new Promise((resolve) => {
        execFile(bin, [payload.targetPath], (err) => {
          if (err) {
            resolve({ ok: false, error: err.message });
          } else {
            resolve({ ok: true });
          }
        });
      });
    },
  );

  const initialBounds = loadWindowState();
  const win = new BrowserWindow({
    width: initialBounds.width,
    height: initialBounds.height,
    ...(initialBounds.x !== undefined && initialBounds.y !== undefined
      ? { x: initialBounds.x, y: initialBounds.y }
      : {}),
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: 'SapCode Studio',
    backgroundColor: '#09090b',
    ...(appIcon && !appIcon.isEmpty() ? { icon: appIcon } : {}),
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 12 },
        }
      : {}),
    webPreferences: {
      preload: path.resolve(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = win;

  let saveBoundsTimer: NodeJS.Timeout | null = null;
  const scheduleSaveBounds = () => {
    if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
    saveBoundsTimer = setTimeout(() => {
      saveWindowState(win);
    }, 250);
  };
  win.on('resize', scheduleSaveBounds);
  win.on('move', scheduleSaveBounds);
  win.on('close', () => {
    if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
    saveWindowState(win);
  });

  win.once('ready-to-show', () => {
    if (!smokeExit) {
      if (initialBounds.maximized) {
        win.maximize();
      }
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
            packaged: app.isPackaged,
          }),
      );
      app.quit();
    }
  });

  await win.loadFile(path.resolve(__dirname, '../renderer/index.html'));
}

if (hasSingleInstance) {
  void boot().catch((err) => {
    console.error('Desktop boot failed:', err);
    app.exit(1);
  });
}

app.on('window-all-closed', () => {
  // Closing desktop shell intentionally leaves detached headless core alive (SES-01).
  app.quit();
});
