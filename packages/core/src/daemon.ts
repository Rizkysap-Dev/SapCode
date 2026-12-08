import os from 'node:os';
import path from 'node:path';
import { startCoreServer } from './server.js';

const dbPath =
  process.env.SAPCODE_DB_PATH ?? path.join(os.homedir(), '.sapcode', 'core.sqlite');
const port = Number(process.env.SAPCODE_PORT ?? '0');
const socketPath = process.env.SAPCODE_SOCKET_PATH;
const token = process.env.SAPCODE_CORE_TOKEN;

const handle = await startCoreServer({
  dbPath,
  port,
  ...(socketPath ? { socketPath } : {}),
  ...(token ? { token } : {}),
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
