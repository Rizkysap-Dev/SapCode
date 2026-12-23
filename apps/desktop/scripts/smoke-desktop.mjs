import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const electronBin = path.join(desktopRoot, 'node_modules/.bin/electron');
const dbPath = '/tmp/sapcode-phase01-desktop-smoke.sqlite';
const tempRepo = '/tmp/sapcode-phase01-smoke-repo';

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
    const child = spawn(
      electronBin,
      [...linuxCiNoSandboxArgs, 'dist/main/index.js', `--db-path=${dbPath}`, '--smoke-exit'],
      { cwd: desktopRoot, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    const t = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Desktop smoke timed out. stdout=${out} stderr=${err}`));
    }, 20_000);

    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('exit', (code) => {
      clearTimeout(t);
      const line = out.split('\n').find((l) => l.startsWith('DESKTOP_SMOKE_OK:'));
      if (!line || code !== 0) {
        return reject(new Error(`Desktop smoke failed code=${code}. stdout=${out} stderr=${err}`));
      }
      resolve(JSON.parse(line.slice('DESKTOP_SMOKE_OK:'.length)));
    });
  });

  corePid = smokeInfo.corePid;
  assert.equal(smokeInfo.healthOk, true, 'Renderer must report healthy core connection');

  // Verify SES-01: detached Core daemon survived Electron exit and answers authenticated API
  const healthRes = await fetch(`${smokeInfo.baseUrl}/v1/health`, {
    headers: { authorization: `Bearer ${smokeInfo.token}` },
  });
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.ok, true);

  const projRes = await fetch(`${smokeInfo.baseUrl}/v1/projects`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${smokeInfo.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ name: 'Smoke Project', rootPath: tempRepo }),
  });
  assert.equal(projRes.status, 201);
  const projJson = await projRes.json();
  assert.equal(projJson.name, 'Smoke Project');

  const agentsRes = await fetch(`${smokeInfo.baseUrl}/v1/agents`, {
    headers: { authorization: `Bearer ${smokeInfo.token}` },
  });
  assert.equal(agentsRes.status, 200);
  const agents = await agentsRes.json();
  assert.ok(Array.isArray(agents) && agents.length >= 1, 'Expected registered agents list');

  fs.writeFileSync(path.join(tempRepo, 'README.md'), '# Smoke\n', 'utf8');
  const filesRes = await fetch(`${smokeInfo.baseUrl}/v1/projects/${projJson.id}/files`, {
    headers: { authorization: `Bearer ${smokeInfo.token}` },
  });
  assert.equal(filesRes.status, 200);
  const files = await filesRes.json();
  assert.ok(files.some((f) => f.name === 'README.md'), 'Expected workspace file listing');

  const createCtxRes = await fetch(`${smokeInfo.baseUrl}/v1/projects/${projJson.id}/context`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${smokeInfo.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      kind: 'fact',
      title: 'Smoke Rule',
      content: 'Strict TS enabled across monorepo.',
      pinned: true,
    }),
  });
  assert.equal(createCtxRes.status, 201);
  const listCtxRes = await fetch(`${smokeInfo.baseUrl}/v1/projects/${projJson.id}/context`, {
    headers: { authorization: `Bearer ${smokeInfo.token}` },
  });
  assert.equal(listCtxRes.status, 200);
  const ctxList = await listCtxRes.json();
  assert.equal(ctxList.length, 1);

  const createMemRes = await fetch(`${smokeInfo.baseUrl}/v1/projects/${projJson.id}/memory`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${smokeInfo.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      scope: 'project',
      kind: 'decision',
      title: 'Smoke FTS5 Memory',
      content: 'Porter stemming retrieves indexed architectural notes.',
      pinned: true,
    }),
  });
  assert.equal(createMemRes.status, 201);

  const searchMemRes = await fetch(`${smokeInfo.baseUrl}/v1/projects/${projJson.id}/memory/search`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${smokeInfo.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ query: 'retrieve' }),
  });
  assert.equal(searchMemRes.status, 200);
  const memHits = await searchMemRes.json();
  assert.equal(memHits.length, 1);

  const createCustomRes = await fetch(`${smokeInfo.baseUrl}/v1/custom-agents`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${smokeInfo.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      name: 'Smoke Reviewer',
      role: 'reviewer',
      instructions: 'Inspect boundaries carefully.',
      runtimeId: 'codex',
      policyProfile: 'strict',
    }),
  });
  assert.equal(createCustomRes.status, 201);

  const listCustomRes = await fetch(`${smokeInfo.baseUrl}/v1/custom-agents`, {
    headers: { authorization: `Bearer ${smokeInfo.token}` },
  });
  assert.equal(listCustomRes.status, 200);
  const customList = await listCustomRes.json();
  assert.equal(customList.length, 1);

  const sandboxRes = await fetch(`${smokeInfo.baseUrl}/v1/security/sandbox`, {
    headers: { authorization: `Bearer ${smokeInfo.token}` },
  });
  assert.equal(sandboxRes.status, 200);
  const sandboxCaps = await sandboxRes.json();
  assert.equal(sandboxCaps.platform, process.platform);

  const badMcpRes = await fetch(`${smokeInfo.baseUrl}/v1/projects/${projJson.id}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${smokeInfo.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      name: 'Rejected Secret MCP',
      transport: 'stdio',
      command: 'node',
      envRefs: { TOKEN: 'sk-raw-secret-token-123456' },
    }),
  });
  assert.equal(badMcpRes.status, 400);

  const okMcpRes = await fetch(`${smokeInfo.baseUrl}/v1/projects/${projJson.id}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${smokeInfo.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      name: 'Smoke Vault MCP',
      transport: 'stdio',
      command: process.execPath,
      envRefs: { TOKEN: 'vault:smoke_tok' },
      allowedTools: ['echo'],
    }),
  });
  assert.equal(okMcpRes.status, 201);

  const pairTokRes = await fetch(`${smokeInfo.baseUrl}/v1/nodes/pairing-token`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${smokeInfo.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ ttlSeconds: 120, label: 'smoke-companion' }),
  });
  assert.equal(pairTokRes.status, 201);
  const pairTokJson = await pairTokRes.json();

  const pairRes = await fetch(`${smokeInfo.baseUrl}/v1/nodes/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      pairingToken: pairTokJson.pairingToken,
      name: 'Smoke Companion',
      platform: 'cli-smoke',
      role: 'client',
      capabilities: ['events:read'],
    }),
  });
  assert.equal(pairRes.status, 201);
  const pairJson = await pairRes.json();

  const nodeHealthRes = await fetch(`${smokeInfo.baseUrl}/v1/health`, {
    headers: { authorization: `Bearer ${pairJson.nodeToken}` },
  });
  assert.equal(nodeHealthRes.status, 200);

  const revokeNodeRes = await fetch(
    `${smokeInfo.baseUrl}/v1/nodes/${pairJson.node.id}/revoke`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${smokeInfo.token}` },
    },
  );
  assert.equal(revokeNodeRes.status, 200);

  const revokedHealthRes = await fetch(`${smokeInfo.baseUrl}/v1/health`, {
    headers: { authorization: `Bearer ${pairJson.nodeToken}` },
  });
  assert.equal(revokedHealthRes.status, 401);

  const createWfRes = await fetch(`${smokeInfo.baseUrl}/v1/projects/${projJson.id}/workflows`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${smokeInfo.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      name: 'Smoke Quality Gate',
      triggers: [{ kind: 'manual' }],
      steps: [
        {
          stepKey: 'gate',
          name: 'Smoke Gate Check',
          kind: 'quality_gate',
          command: process.execPath,
          args: ['-e', 'process.exit(0)'],
        },
        {
          stepKey: 'finish',
          name: 'Post Gate Step',
          kind: 'command',
          dependsOn: ['gate'],
          condition: 'on_success',
          command: process.execPath,
          args: ['-e', 'console.log("smoke-flow-ok")'],
        },
      ],
    }),
  });
  assert.equal(createWfRes.status, 201);
  const wfJson = await createWfRes.json();

  const trigWf1Res = await fetch(`${smokeInfo.baseUrl}/v1/workflows/${wfJson.id}/runs`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${smokeInfo.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ triggerKind: 'manual', deduplicationKey: 'smoke-dedup-1' }),
  });
  assert.equal(trigWf1Res.status, 201);
  const wfRunJson = await trigWf1Res.json();
  assert.equal(wfRunJson.deduplicated, false);

  const trigWfDupRes = await fetch(`${smokeInfo.baseUrl}/v1/workflows/${wfJson.id}/runs`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${smokeInfo.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ triggerKind: 'manual', deduplicationKey: 'smoke-dedup-1' }),
  });
  assert.equal(trigWfDupRes.status, 200);
  const wfDupJson = await trigWfDupRes.json();
  assert.equal(wfDupJson.deduplicated, true);
  assert.equal(wfDupJson.run.id, wfRunJson.run.id);

  let finalWfRun = null;
  const wfDeadline = Date.now() + 5_000;
  while (Date.now() < wfDeadline) {
    const pollRes = await fetch(`${smokeInfo.baseUrl}/v1/workflow-runs/${wfRunJson.run.id}`, {
      headers: { authorization: `Bearer ${smokeInfo.token}` },
    });
    assert.equal(pollRes.status, 200);
    const candidate = await pollRes.json();
    if (candidate.status === 'completed' || candidate.status === 'failed') {
      finalWfRun = candidate;
      break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(finalWfRun, 'Workflow run did not finish within 5s');
  assert.equal(finalWfRun.status, 'completed');
  assert.equal(finalWfRun.steps.length, 2);
  assert.equal(finalWfRun.steps[0].status, 'completed');
  assert.equal(finalWfRun.steps[1].status, 'completed');

  const telRes = await fetch(`${smokeInfo.baseUrl}/v1/system/telemetry`, {
    headers: { authorization: `Bearer ${smokeInfo.token}` },
  });
  assert.equal(telRes.status, 200);
  const telJson = await telRes.json();
  assert.equal(telJson.enabled, false);
  assert.equal(telJson.crashReports, false);

  const diagRes = await fetch(`${smokeInfo.baseUrl}/v1/system/diagnostics`, {
    headers: { authorization: `Bearer ${smokeInfo.token}` },
  });
  assert.equal(diagRes.status, 200);
  const diagJson = await diagRes.json();
  assert.equal(diagJson.redacted, true);
  assert.equal(diagJson.storage.schemaVersion, 8);
  assert.equal(JSON.stringify(diagJson).includes(smokeInfo.token), false);

  console.log(
    `DESKTOP SMOKE PASS: corePid=${corePid} survived Electron quit, healthOk=true, projectId=${projJson.id}, agents=${agents.length}, contextEntries=${ctxList.length}, memoryHits=${memHits.length}, customAgents=${customList.length}, sandbox=${sandboxCaps.engine}, pairedNode=${pairJson.node.id}, workflowRun=${wfRunJson.run.id}, schemaV=${diagJson.storage.schemaVersion}, telemetryOff=${!telJson.enabled}`,
  );
} finally {
  if (corePid) {
    try { process.kill(corePid, 'SIGTERM'); } catch { /* already exited */ }
  }
  cleanup();
}
