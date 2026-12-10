import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  console.error('smoke-packaged.mjs is for macOS packaged SapCode.app.');
  process.exit(1);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const packagedBin = path.join(desktopRoot, 'release/SapCode.app/Contents/MacOS/SapCode');
const dbPath = '/tmp/sapcode-packaged-smoke.sqlite';
const tempRepo = '/tmp/sapcode-packaged-smoke-repo';

if (!fs.existsSync(packagedBin)) {
  console.error(`Packaged binary not found: ${packagedBin}\nRun \`pnpm package:mac\` first.`);
  process.exit(1);
}

function cleanup() {
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(dbPath + suffix, { force: true });
  }
  fs.rmSync(tempRepo, { recursive: true, force: true });
}
cleanup();
fs.mkdirSync(tempRepo, { recursive: true });

let corePid = null;
try {
  const smokeInfo = await new Promise((resolve, reject) => {
    // Strip external node from PATH to prove bundled Electron-as-Node & Core runtime work standalone
    const minimalEnv = {
      ...process.env,
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    };
    const child = spawn(packagedBin, [`--db-path=${dbPath}`, '--smoke-exit'], {
      cwd: desktopRoot,
      env: minimalEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const t = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Packaged smoke timed out. stdout=${out} stderr=${err}`));
    }, 25_000);

    child.stdout.on('data', (d) => {
      out += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      err += d.toString('utf8');
    });
    child.on('exit', (code) => {
      clearTimeout(t);
      const line = out.split('\n').find((l) => l.startsWith('DESKTOP_SMOKE_OK:'));
      if (!line || code !== 0) {
        return reject(
          new Error(`Packaged smoke failed code=${code}. stdout=${out} stderr=${err}`),
        );
      }
      resolve(JSON.parse(line.slice('DESKTOP_SMOKE_OK:'.length)));
    });
  });

  corePid = smokeInfo.corePid;
  assert.equal(smokeInfo.healthOk, true, 'Packaged renderer must report healthy core connection');
  assert.equal(smokeInfo.packaged, true, 'app.isPackaged must be true inside SapCode.app');

  const headers = {
    authorization: `Bearer ${smokeInfo.token}`,
    'content-type': 'application/json',
  };

  const healthRes = await fetch(`${smokeInfo.baseUrl}/v1/health`, {
    headers: { authorization: headers.authorization },
  });
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.ok, true);

  const projRes = await fetch(`${smokeInfo.baseUrl}/v1/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'Packaged Smoke Repo', rootPath: tempRepo }),
  });
  assert.equal(projRes.status, 201);
  const projJson = await projRes.json();

  const agentsRes = await fetch(`${smokeInfo.baseUrl}/v1/agents`, {
    headers: { authorization: headers.authorization },
  });
  assert.equal(agentsRes.status, 200);
  const agents = await agentsRes.json();
  assert.ok(Array.isArray(agents) && agents.length >= 1, 'Expected agent descriptors');

  // Verify bundled Rust pty-host inside SapCode.app/Contents/Resources/bin spawns a live PTY
  const ptyRes = await fetch(`${smokeInfo.baseUrl}/v1/pty`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ projectId: projJson.id, cols: 80, rows: 24 }),
  });
  assert.equal(ptyRes.status, 201);
  const ptyJson = await ptyRes.json();
  assert.ok(ptyJson.ptyId, 'Expected live PTY ID from packaged sapcode-pty-host');
  await fetch(`${smokeInfo.baseUrl}/v1/pty/${encodeURIComponent(ptyJson.ptyId)}`, {
    method: 'DELETE',
    headers: { authorization: headers.authorization },
  });

  const diagRes = await fetch(`${smokeInfo.baseUrl}/v1/system/diagnostics`, {
    headers: { authorization: headers.authorization },
  });
  assert.equal(diagRes.status, 200);
  const diagJson = await diagRes.json();
  assert.equal(diagJson.redacted, true);
  assert.equal(diagJson.storage.schemaVersion, 8);

  console.log(
    `PACKAGED SMOKE PASS: packaged=${smokeInfo.packaged}, corePid=${corePid}, healthOk=${healthJson.ok}, agents=${agents.length}, ptyId=${ptyJson.ptyId}, schemaV=${diagJson.storage.schemaVersion}`,
  );
} finally {
  if (typeof corePid === 'number' && corePid > 0) {
    try {
      process.kill(corePid, 'SIGTERM');
    } catch {
      // Ignore if already exited
    }
  }
  cleanup();
}
