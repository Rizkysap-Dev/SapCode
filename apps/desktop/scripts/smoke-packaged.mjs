import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const pkgJson = JSON.parse(fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8'));
const version = typeof pkgJson.version === 'string' && pkgJson.version.length > 0 ? pkgJson.version : '0.2.1';
const arch = process.arch;

function resolvePackagedBinary() {
  if (process.platform === 'darwin') {
    return path.join(desktopRoot, 'release/SapCode.app/Contents/MacOS/SapCode');
  }
  if (process.platform === 'linux') {
    return path.join(desktopRoot, `release/SapCode-${version}-linux-${arch}/sapcode`);
  }
  if (process.platform === 'win32') {
    return path.join(desktopRoot, `release/SapCode-${version}-win-${arch}/SapCode.exe`);
  }
  throw new Error(`Unsupported platform for packaged smoke test: ${process.platform}`);
}

const packagedBin = resolvePackagedBinary();
const tmpBase = os.tmpdir();
const dbPath = path.join(tmpBase, 'sapcode-packaged-smoke.sqlite');
const tempRepo = path.join(tmpBase, 'sapcode-packaged-smoke-repo');

if (!fs.existsSync(packagedBin)) {
  console.error(`Packaged binary not found: ${packagedBin}\nRun the platform packager (package:mac / package:linux / package:win) first.`);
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
const linuxCiNoSandboxArgs =
  process.platform === 'linux' && (process.env.CI === 'true' || process.env.SAPCODE_ELECTRON_NO_SANDBOX === '1')
    ? ['--no-sandbox']
    : [];
try {
  const smokeInfo = await new Promise((resolve, reject) => {
    // Strip external node from PATH to prove bundled Electron-as-Node & Core runtime work standalone
    const minimalPath =
      process.platform === 'win32'
        ? `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32`
        : '/usr/bin:/bin:/usr/sbin:/sbin';
    const minimalEnv = {
      ...process.env,
      PATH: minimalPath,
    };
    const child = spawn(packagedBin, [...linuxCiNoSandboxArgs, `--db-path=${dbPath}`, '--smoke-exit'], {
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
