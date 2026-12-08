import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CreatePtyInput, PtyInfo } from '@sapcode/contracts';
import type { CommandOutputHub } from './command-output-hub.js';

export type PtyLiveEvent =
  | { readonly type: 'data'; readonly data: string }
  | { readonly type: 'exit'; readonly exitCode?: number };

export type PtyLiveListener = (event: PtyLiveEvent) => void;

export class PtyManagerError extends Error {
  readonly code: 'BINARY_NOT_FOUND' | 'PTY_NOT_FOUND' | 'PTY_EXITED' | 'HOST_UNAVAILABLE' | 'SPAWN_FAILED';

  constructor(
    code: 'BINARY_NOT_FOUND' | 'PTY_NOT_FOUND' | 'PTY_EXITED' | 'HOST_UNAVAILABLE' | 'SPAWN_FAILED',
    message: string,
  ) {
    super(message);
    this.name = 'PtyManagerError';
    this.code = code;
  }
}

interface HostEvent {
  readonly event: 'spawned' | 'data' | 'snapshot' | 'killed' | 'exit' | 'error';
  readonly id?: string;
  readonly data?: string;
  readonly code?: number;
  readonly message?: string;
}

interface ManagedPty {
  info: PtyInfo;
  readonly listeners: Set<PtyLiveListener>;
}

function findPtyHostBinary(explicitPath?: string): string {
  if (explicitPath && fs.existsSync(explicitPath)) {
    return explicitPath;
  }
  const envPath = process.env.SAPCODE_PTY_HOST_BIN;
  if (envPath && fs.existsSync(envPath)) {
    return envPath;
  }

  const exeName = process.platform === 'win32' ? 'sapcode-pty-host.exe' : 'sapcode-pty-host';
  let current = import.meta.dirname;
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.resolve(current, 'native/pty-host/target/release', exeName);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  throw new PtyManagerError(
    'BINARY_NOT_FOUND',
    'sapcode-pty-host release binary not found. Run `pnpm build:rust` or set SAPCODE_PTY_HOST_BIN.',
  );
}

export class PtyManager {
  readonly #outputHub: CommandOutputHub;
  readonly #explicitBinaryPath?: string;
  readonly #ptys = new Map<string, ManagedPty>();
  readonly #pendingSpawns = new Map<
    string,
    { resolve: () => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  readonly #pendingSnapshots = new Map<
    string,
    { resolve: (data: string) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  #host: ChildProcessWithoutNullStreams | null = null;
  #stdoutBuffer = '';
  #closed = false;

  constructor(options: { readonly outputHub: CommandOutputHub; readonly binaryPath?: string }) {
    this.#outputHub = options.outputHub;
    if (options.binaryPath !== undefined) {
      this.#explicitBinaryPath = options.binaryPath;
    }
  }

  async spawnPty(input: CreatePtyInput & { readonly resolvedCwd: string }): Promise<PtyInfo> {
    if (this.#closed) {
      throw new PtyManagerError('HOST_UNAVAILABLE', 'PTY manager is closed');
    }
    const host = this.#ensureHost();
    const ptyId = `pty_${crypto.randomUUID()}`;
    const cmd = input.cmd ?? process.env.SHELL ?? (process.platform === 'win32' ? 'cmd.exe' : '/bin/zsh');

    const info: PtyInfo = {
      ptyId,
      cwd: input.resolvedCwd,
      cmd,
      cols: input.cols,
      rows: input.rows,
      running: true,
      createdAt: new Date().toISOString(),
    };
    this.#ptys.set(ptyId, { info, listeners: new Set() });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pendingSpawns.delete(ptyId);
        this.#ptys.delete(ptyId);
        reject(new PtyManagerError('SPAWN_FAILED', `Timed out waiting for PTY ${ptyId} spawn`));
      }, 5_000);

      this.#pendingSpawns.set(ptyId, { resolve, reject, timer });
      const payload = JSON.stringify({
        op: 'spawn',
        id: ptyId,
        cmd,
        cwd: input.resolvedCwd,
        cols: input.cols,
        rows: input.rows,
      });
      host.stdin.write(`${payload}\n`);
    });

    const created = this.#ptys.get(ptyId);
    return created ? created.info : info;
  }

  listPtys(): PtyInfo[] {
    return Array.from(this.#ptys.values(), (item) => item.info);
  }

  getPty(ptyId: string): PtyInfo | null {
    return this.#ptys.get(ptyId)?.info ?? null;
  }

  write(ptyId: string, data: string): void {
    const entry = this.#ptys.get(ptyId);
    if (!entry) {
      throw new PtyManagerError('PTY_NOT_FOUND', `PTY not found: ${ptyId}`);
    }
    if (!entry.info.running || !this.#host) {
      throw new PtyManagerError('PTY_EXITED', `PTY is no longer running: ${ptyId}`);
    }
    this.#host.stdin.write(`${JSON.stringify({ op: 'write', id: ptyId, data })}\n`);
  }

  resize(ptyId: string, cols: number, rows: number): void {
    const entry = this.#ptys.get(ptyId);
    if (!entry) {
      throw new PtyManagerError('PTY_NOT_FOUND', `PTY not found: ${ptyId}`);
    }
    entry.info = { ...entry.info, cols, rows };
    if (entry.info.running && this.#host) {
      this.#host.stdin.write(`${JSON.stringify({ op: 'resize', id: ptyId, cols, rows })}\n`);
    }
  }

  async getSnapshot(ptyId: string): Promise<string> {
    const entry = this.#ptys.get(ptyId);
    if (!entry) {
      throw new PtyManagerError('PTY_NOT_FOUND', `PTY not found: ${ptyId}`);
    }
    const streamTail = this.#outputHub.getTail(`pty:${ptyId}`);
    if (!entry.info.running || !this.#host) {
      return streamTail;
    }

    const host = this.#host;
    try {
      return await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.#pendingSnapshots.delete(ptyId);
          resolve(streamTail);
        }, 3_000);
        this.#pendingSnapshots.set(ptyId, { resolve, reject, timer });
        host.stdin.write(`${JSON.stringify({ op: 'snapshot', id: ptyId })}\n`);
      });
    } catch {
      return streamTail;
    }
  }

  subscribe(ptyId: string, listener: PtyLiveListener): () => void {
    const entry = this.#ptys.get(ptyId);
    if (!entry) {
      throw new PtyManagerError('PTY_NOT_FOUND', `PTY not found: ${ptyId}`);
    }
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }

  async kill(ptyId: string): Promise<boolean> {
    const entry = this.#ptys.get(ptyId);
    if (!entry) {
      return false;
    }
    if (entry.info.running && this.#host) {
      this.#host.stdin.write(`${JSON.stringify({ op: 'kill_tree', id: ptyId })}\n`);
      entry.info = { ...entry.info, running: false };
      for (const listener of entry.listeners) {
        listener({ type: 'exit' });
      }
    }
    return true;
  }

  async killAll(): Promise<void> {
    const ids = Array.from(this.#ptys.keys());
    await Promise.all(ids.map((id) => this.kill(id)));
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.killAll();

    for (const pending of this.#pendingSpawns.values()) {
      clearTimeout(pending.timer);
      pending.reject(new PtyManagerError('HOST_UNAVAILABLE', 'PTY manager closed'));
    }
    this.#pendingSpawns.clear();

    for (const pending of this.#pendingSnapshots.values()) {
      clearTimeout(pending.timer);
      pending.resolve('');
    }
    this.#pendingSnapshots.clear();

    const host = this.#host;
    this.#host = null;
    if (!host) return;

    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => {
        host.kill('SIGKILL');
        resolve();
      }, 2_000);
      host.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
      host.stdin.end();
      host.kill('SIGTERM');
    });
  }

  #ensureHost(): ChildProcessWithoutNullStreams {
    if (this.#host && this.#host.exitCode === null) {
      return this.#host;
    }

    const binaryPath = findPtyHostBinary(this.#explicitBinaryPath);
    const child = spawn(binaryPath, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    });

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.#stdoutBuffer += chunk;
      let newlineIdx = this.#stdoutBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = this.#stdoutBuffer.slice(0, newlineIdx).trim();
        this.#stdoutBuffer = this.#stdoutBuffer.slice(newlineIdx + 1);
        if (line.length > 0) {
          this.#handleHostLine(line);
        }
        newlineIdx = this.#stdoutBuffer.indexOf('\n');
      }
    });

    child.once('exit', () => {
      if (this.#host === child) {
        this.#host = null;
      }
      for (const [id, entry] of this.#ptys.entries()) {
        if (entry.info.running) {
          entry.info = { ...entry.info, running: false };
          for (const listener of entry.listeners) {
            listener({ type: 'exit' });
          }
        }
        const spawnPending = this.#pendingSpawns.get(id);
        if (spawnPending) {
          clearTimeout(spawnPending.timer);
          this.#pendingSpawns.delete(id);
          spawnPending.reject(new PtyManagerError('HOST_UNAVAILABLE', 'PTY host exited unexpectedly'));
        }
      }
    });

    this.#host = child;
    return child;
  }

  #handleHostLine(line: string): void {
    let parsed: HostEvent;
    try {
      parsed = JSON.parse(line) as HostEvent;
    } catch {
      return;
    }

    const id = parsed.id;
    switch (parsed.event) {
      case 'spawned': {
        if (!id) return;
        const pending = this.#pendingSpawns.get(id);
        if (pending) {
          clearTimeout(pending.timer);
          this.#pendingSpawns.delete(id);
          pending.resolve();
        }
        break;
      }
      case 'data': {
        if (!id || typeof parsed.data !== 'string') return;
        this.#outputHub.append(`pty:${id}`, parsed.data);
        const entry = this.#ptys.get(id);
        if (entry) {
          for (const listener of entry.listeners) {
            listener({ type: 'data', data: parsed.data });
          }
        }
        break;
      }
      case 'snapshot': {
        if (!id) return;
        const pending = this.#pendingSnapshots.get(id);
        if (pending) {
          clearTimeout(pending.timer);
          this.#pendingSnapshots.delete(id);
          pending.resolve(typeof parsed.data === 'string' ? parsed.data : '');
        }
        break;
      }
      case 'exit':
      case 'killed': {
        if (!id) return;
        const entry = this.#ptys.get(id);
        if (entry) {
          entry.info = {
            ...entry.info,
            running: false,
            ...(typeof parsed.code === 'number' ? { exitCode: parsed.code } : {}),
          };
          for (const listener of entry.listeners) {
            listener({
              type: 'exit',
              ...(typeof parsed.code === 'number' ? { exitCode: parsed.code } : {}),
            });
          }
        }
        break;
      }
      case 'error': {
        const message = parsed.message ?? 'Unknown PTY host error';
        if (id) {
          const pendingSpawn = this.#pendingSpawns.get(id);
          if (pendingSpawn) {
            clearTimeout(pendingSpawn.timer);
            this.#pendingSpawns.delete(id);
            pendingSpawn.reject(new PtyManagerError('SPAWN_FAILED', message));
          }
          const pendingSnapshot = this.#pendingSnapshots.get(id);
          if (pendingSnapshot) {
            clearTimeout(pendingSnapshot.timer);
            this.#pendingSnapshots.delete(id);
            pendingSnapshot.reject(new PtyManagerError('PTY_NOT_FOUND', message));
          }
        }
        break;
      }
    }
  }
}
