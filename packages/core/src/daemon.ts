import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InMemoryTestVault } from '@sapcode/security';
import { startCoreServer } from './server.js';

const dbPath =
  process.env.SAPCODE_DB_PATH ?? path.join(os.homedir(), '.sapcode', 'core.sqlite');
const port = Number(process.env.SAPCODE_PORT ?? '0');
const socketPath = process.env.SAPCODE_SOCKET_PATH;
const token = process.env.SAPCODE_CORE_TOKEN;
const ptyHostBinaryPath = process.env.SAPCODE_PTY_HOST_BIN;
const vault =
  process.env.SAPCODE_VAULT_MODE === 'in-memory-test' ? new InMemoryTestVault() : undefined;

if (dbPath !== ':memory:') {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
}

const handle = await startCoreServer({
  dbPath,
  port,
  ...(socketPath ? { socketPath } : {}),
  ...(token ? { token } : {}),
  ...(ptyHostBinaryPath ? { ptyHostBinaryPath } : {}),
  ...(vault !== undefined ? { vault } : {}),
});

const readyPayload = {
  ready: true,
  pid: process.pid,
  baseUrl: handle.baseUrl,
  wsBaseUrl: handle.wsBaseUrl,
  port: handle.port ?? null,
  socketPath: handle.socketPath ?? null,
  token: handle.token,
};

if (process.send) {
  process.send(readyPayload);
} else {
  console.log(JSON.stringify(readyPayload));
}

const shutdown = async (): Promise<void> => {
  await handle.close();
  process.exit(0);
};

process.on('SIGTERM', () => {
  void shutdown();
});
process.on('SIGINT', () => {
  void shutdown();
});
