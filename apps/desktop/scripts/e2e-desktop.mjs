import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const electronBin = path.join(desktopRoot, 'node_modules/.bin/electron');
const screenshotArg = process.argv.find((arg) => arg.startsWith('--screenshots-dir='));
const screenshotsDir = screenshotArg ? screenshotArg.slice('--screenshots-dir='.length) : null;

const E2E_SECRET = 'sk-e2e-secret-do-not-leak-999999';
const EXPECTED_CONTENT = "export const greeting = 'Hello from SapCode E2E';\n";

class CdpClient {
  #ws;
  #nextId = 1;
  #pending = new Map();
  exceptions = [];

  constructor(ws) {
    this.#ws = ws;
    ws.onclose = () => {
      for (const [, entry] of this.#pending) {
        entry.reject(new Error('CDP WebSocket closed unexpectedly'));
      }
      this.#pending.clear();
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.method === 'Runtime.exceptionThrown') {
        const desc =
          msg.params?.exceptionDetails?.exception?.description ??
          msg.params?.exceptionDetails?.text ??
          'Unknown Runtime exception';
        this.exceptions.push(String(desc));
      }
      if (msg.id && this.#pending.has(msg.id)) {
        const entry = this.#pending.get(msg.id);
        this.#pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          entry.resolve(msg.result);
        }
      }
    };
  }

  send(method, params = {}) {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJs(expr) {
    const res = await this.send('Runtime.evaluate', {
      expression: `(async () => { ${expr} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          JSON.stringify(res.exceptionDetails),
      );
    }
    return res.result?.value;
  }

  async waitFor(predicateJs, label, timeoutMs = 15_000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const val = await this.evalJs(`return Boolean(${predicateJs});`);
      if (val) return;
      await new Promise((r) => setTimeout(r, 120));
    }
    const snapshot = await this.evalJs('return document.body?.innerText?.slice(0, 600) ?? "";');
    throw new Error(`Timed out waiting for: ${label}. Body preview:\n${snapshot}`);
  }

  async snap(filename) {
    if (!screenshotsDir) return;
    fs.mkdirSync(screenshotsDir, { recursive: true });
    await new Promise((r) => setTimeout(r, 300));
    const shot = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(screenshotsDir, filename), Buffer.from(shot.data, 'base64'));
  }

  close() {
    this.#ws.close();
  }
}

async function getFreePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForCdpTarget(port, timeoutMs = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {
      // Retry until Electron starts CDP server
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for Electron CDP target on port ${port}`);
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sapcode-e2e-'));
const dbPath = path.join(tempRoot, 'core.sqlite');
const repoDir = path.join(tempRoot, 'repo');
fs.mkdirSync(repoDir, { recursive: true });
fs.writeFileSync(path.join(repoDir, 'README.md'), '# E2E Test Repo\n', 'utf8');
execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
execFileSync('git', ['config', 'user.email', 'e2e@sapcode.dev'], { cwd: repoDir, stdio: 'ignore' });
execFileSync('git', ['config', 'user.name', 'SapCode E2E'], { cwd: repoDir, stdio: 'ignore' });
execFileSync('git', ['add', 'README.md'], { cwd: repoDir, stdio: 'ignore' });
execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

const seenAuthHeaders = [];
let chatCallCount = 0;

const mockProvider = http.createServer((req, res) => {
  if (req.url === '/v1/models' && req.method === 'GET') {
    seenAuthHeaders.push(req.headers.authorization ?? '');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'e2e-coder-1' }] }));
    return;
  }
  if (req.url === '/v1/chat/completions' && req.method === 'POST') {
    seenAuthHeaders.push(req.headers.authorization ?? '');
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString('utf8');
    });
    req.on('end', () => {
      chatCallCount += 1;
      void body;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (chatCallCount === 1) {
        const argsStr = JSON.stringify({ path: 'hello.ts', content: EXPECTED_CONTENT });
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_e2e_write',
                      type: 'function',
                      function: { name: 'write_file', arguments: argsStr },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.write('data: {"choices":[{"delta":{"content":"Created hello.ts cleanly."}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
    return;
  }
  res.writeHead(404).end();
});

await new Promise((resolve) => mockProvider.listen(0, '127.0.0.1', resolve));
const mockAddr = mockProvider.address();
const mockBaseUrl = `http://127.0.0.1:${mockAddr.port}/v1`;
const cdpPort = await getFreePort();

const linuxCiNoSandboxArgs =
  process.platform === 'linux' && (process.env.CI === 'true' || process.env.SAPCODE_ELECTRON_NO_SANDBOX === '1')
    ? ['--no-sandbox']
    : [];

const electronProc = spawn(
  electronBin,
  [...linuxCiNoSandboxArgs, 'dist/main/index.js', `--remote-debugging-port=${cdpPort}`, `--db-path=${dbPath}`],
  {
    cwd: desktopRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      SAPCODE_VAULT_MODE: 'in-memory-test',
    },
  },
);

let corePid = null;
let cdp = null;

try {
  const wsUrl = await waitForCdpTarget(cdpPort);
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  cdp = new CdpClient(ws);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });

  // Helper injected once inside Electron page
  await cdp.evalJs(`
    window.__e2e = {
      setField(selector, value) {
        const el = document.querySelector(selector);
        if (!el) throw new Error('Missing element: ' + selector);
        const proto = el.tagName === 'TEXTAREA'
          ? HTMLTextAreaElement.prototype
          : el.tagName === 'SELECT'
            ? HTMLSelectElement.prototype
            : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, value);
        else el.value = value;
        el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      },
      clickByText(selector, text) {
        const els = Array.from(document.querySelectorAll(selector));
        const match = els.find((el) => (el.textContent || '').includes(text));
        if (!match) throw new Error('Missing element ' + selector + ' matching "' + text + '"');
        match.click();
      }
    };
  `);

  // 1. Wait for Core health & normalize starting theme to dark for deterministic E2E runs
  await cdp.waitFor(
    `document.querySelector('.quiet-status-strip')?.textContent?.includes('(ready)') && document.querySelector('.quiet-status-strip')?.textContent?.includes('Telemetry: Off')`,
    'Daemon ready footer',
  );
  await cdp.evalJs(`
    if (document.documentElement.getAttribute('data-theme') === 'light') {
      document.querySelector('button[aria-label="Toggle color theme"]')?.click();
    }
  `);
  await cdp.waitFor(
    `document.documentElement.getAttribute('data-theme') !== 'light'`,
    'Dark Obsidian baseline theme',
  );
  const conn = await cdp.evalJs(`return await window.sapcodeDesktop.getCoreConnection();`);
  corePid = conn?.corePid ?? null;
  assert.ok(corePid, 'Core daemon PID must be reported');

  const initialOverflow = await cdp.evalJs(
    `return document.documentElement.scrollWidth > window.innerWidth + 1;`,
  );
  assert.equal(initialOverflow, false, 'Launchpad must have zero horizontal overflow');

  // 2. OS Keychain Vault UI (Settings -> Sandbox & Safety)
  await cdp.evalJs(`window.__e2e.clickByText('.quiet-nav-btn', 'Settings & Vault');`);
  await cdp.waitFor(
    `document.body.innerText.includes('OS Sandbox Capabilities') || document.querySelector('.settings-nav')`,
    'Settings navigation',
  );
  await cdp.evalJs(`window.__e2e.clickByText('.settings-nav-btn', 'Sandbox');`);
  await cdp.waitFor(`Boolean(document.querySelector('input[aria-label="Vault secret key"]'))`, 'Vault form');

  await cdp.evalJs(`
    window.__e2e.setField('input[aria-label="Vault secret key"]', 'e2e_openai_key');
    window.__e2e.setField('input[aria-label="Vault secret value"]', ${JSON.stringify(E2E_SECRET)});
  `);
  await cdp.evalJs(`window.__e2e.clickByText('button[type="submit"]', 'Store in Keychain');`);

  await cdp.waitFor(`document.body.innerText.includes('vault:e2e_openai_key')`, 'Vault reference chip');
  const bodyAfterVault = await cdp.evalJs(`return document.body.innerText;`);
  assert.equal(
    bodyAfterVault.includes(E2E_SECRET),
    false,
    'Raw secret must never be echoed in DOM after storing in vault',
  );

  // 3. Native Model Providers UI (Extensions -> Runtimes & Models)
  await cdp.evalJs(`window.__e2e.clickByText('.quiet-nav-btn', 'MCP & Models');`);
  await cdp.waitFor(`Boolean(document.querySelector('.segmented-tabs'))`, 'Extensions tabs');
  await cdp.evalJs(`window.__e2e.clickByText('.segmented-tabs .seg-btn', 'Runtimes');`);
  await cdp.waitFor(`Boolean(document.querySelector('input[aria-label="Provider ID"]'))`, 'Native provider form');

  await cdp.evalJs(`
    window.__e2e.clickByText('button', 'OpenAI API');
    window.__e2e.setField('input[aria-label="Provider ID"]', 'e2e-native');
    window.__e2e.setField('input[aria-label="Provider display name"]', 'E2E Native Coder');
    window.__e2e.setField('input[aria-label="Provider base URL"]', ${JSON.stringify(mockBaseUrl)});
    window.__e2e.setField('input[aria-label="Default model"]', 'e2e-coder-1');
    window.__e2e.setField('input[aria-label="Vault credential reference"]', 'vault:e2e_openai_key');
  `);
  await cdp.evalJs(`window.__e2e.clickByText('button[type="submit"]', 'Add Native Provider');`);

  await cdp.waitFor(
    `document.body.innerText.includes('E2E Native Coder') && document.body.innerText.includes('Runtimes & Models (9)') && document.body.innerText.includes('runtime: e2e-native')`,
    'Native provider registered and ready in runtime matrix',
  );
  await cdp.snap('e2e-01-native-provider.png');

  // 4. Create project & balanced thread with e2e-native via real Sidebar UI
  await cdp.evalJs(`document.querySelector('button[aria-label="Toggle manual project path entry"]')?.click();`);
  await cdp.waitFor(`Boolean(document.querySelector('input[aria-label="Project root path"]'))`, 'Manual project form');
  await cdp.evalJs(`
    window.__e2e.setField('input[aria-label="Project name"]', 'E2E Workspace');
    window.__e2e.setField('input[aria-label="Project root path"]', ${JSON.stringify(repoDir)});
  `);
  await cdp.evalJs(`window.__e2e.clickByText('button[type="submit"]', 'Add Workspace');`);
  await cdp.waitFor(
    `Boolean(document.querySelector('button[aria-label="Toggle custom new thread form"]')) && document.body.innerText.includes('Ready in E2E Workspace')`,
    'Project selected in sidebar and switched to workspace',
  );

  await cdp.evalJs(`document.querySelector('button[aria-label="Toggle custom new thread form"]')?.click();`);
  await cdp.waitFor(`Boolean(document.querySelector('select[aria-label="Agent runtime"]'))`, 'New thread form');
  await cdp.evalJs(`
    window.__e2e.setField('input[aria-label="Session title"]', 'E2E Agentic Turn');
    window.__e2e.setField('select[aria-label="Agent runtime"]', 'e2e-native');
  `);
  await cdp.evalJs(`window.__e2e.clickByText('.sb-nested-threads button[type="submit"]', 'Create');`);

  await cdp.waitFor(
    `Boolean(document.querySelector('textarea[aria-label="Agent prompt"]')) && document.querySelector('.thread-subbar')?.textContent?.includes('e2e-native')`,
    'Active native thread composer',
  );

  // 5. Submit prompt -> trigger write_file -> structured approval card -> allow -> write file + Git Split Diff + File Explorer
  await cdp.evalJs(`
    window.__e2e.setField('textarea[aria-label="Agent prompt"]', 'Create hello.ts');
    document.querySelector('form.zen-composer-dock button[type="submit"]')?.click();
  `);

  await cdp.waitFor(
    `document.querySelector('.approval-card')?.textContent?.includes('write_file') && document.querySelector('.approval-card')?.textContent?.includes('hello.ts')`,
    'Structured approval card for write_file',
    15_000,
  );
  assert.equal(
    fs.existsSync(path.join(repoDir, 'hello.ts')),
    false,
    'File must NOT exist on disk before user clicks Allow',
  );
  await cdp.snap('e2e-02-approval-card.png');

  await cdp.evalJs(`window.__e2e.clickByText('.approval-card button', 'Allow');`);

  await cdp.waitFor(
    `document.body.innerText.includes('Created hello.ts cleanly.') && document.querySelector('.tool-card')?.textContent?.includes('hello.ts')`,
    'Completed tool call and assistant final response',
    15_000,
  );

  assert.equal(
    fs.readFileSync(path.join(repoDir, 'hello.ts'), 'utf8'),
    EXPECTED_CONTENT,
    'Agent write_file tool must create exact expected file contents',
  );
  assert.ok(
    seenAuthHeaders.some((h) => h === `Bearer ${E2E_SECRET}`),
    'Mock model endpoint must receive bearer token decrypted from keychain vault',
  );

  // Verify live Git Diff counter & Split Diff view
  await cdp.waitFor(
    `document.querySelector('.sheet-hdr-right')?.textContent?.includes('Diff (1)')`,
    'Live Diff (1) counter update after tool completion',
  );
  await cdp.evalJs(`window.__e2e.clickByText('.sheet-hdr-right .seg-btn', 'Diff');`);
  await cdp.waitFor(`Boolean(document.querySelector('.git-workbench'))`, 'Git workbench opened');
  await cdp.evalJs(`document.querySelector('button[title="Switch to Side-by-Side Split Diff"]')?.click();`);
  await cdp.waitFor(
    `document.querySelector('.git-workbench')?.textContent?.includes('hello.ts')`,
    'hello.ts visible in Git workbench',
  );
  await cdp.snap('e2e-03-split-diff.png');

  // Verify File Explorer & CodeMirror 6 renders hello.ts
  await cdp.evalJs(`window.__e2e.clickByText('.sheet-hdr-right .seg-btn', 'Files');`);
  await cdp.waitFor(`Boolean(document.querySelector('.explorer-editor-split'))`, 'File explorer opened');
  await cdp.evalJs(`document.querySelector('button[aria-label="Refresh file tree"]')?.click();`);
  await cdp.waitFor(
    `Array.from(document.querySelectorAll('.tree-node-btn')).some((b) => b.textContent.includes('hello.ts'))`,
    'hello.ts listed in file explorer tree',
  );
  await cdp.evalJs(`window.__e2e.clickByText('.tree-node-btn', 'hello.ts');`);
  await cdp.waitFor(
    `document.querySelector('.cm-editor')?.textContent?.includes('Hello from SapCode E2E')`,
    'CodeMirror 6 displays hello.ts content',
  );

  // 6. Web Preview external origin block guardrail
  await cdp.evalJs(`window.__e2e.clickByText('.sheet-hdr-right .seg-btn', 'Preview');`);
  await cdp.waitFor(`Boolean(document.querySelector('input[aria-label="Localhost preview URL"]'))`, 'Preview panel');
  await cdp.evalJs(`
    window.__e2e.setField('input[aria-label="Localhost preview URL"]', 'https://example.com');
    window.__e2e.clickByText('.preview-url-form button[type="submit"]', 'Go');
  `);
  await cdp.waitFor(
    `document.querySelector('.preview-blocked')?.textContent?.includes('External Origin Blocked')`,
    'External preview origin blocked guardrail',
  );

  // 7. Workflows DAG + Bots & Swarm + Light Porcelain Theme + Vault Delete
  await cdp.evalJs(`window.__e2e.clickByText('.quiet-nav-btn', 'Workflows');`);
  await cdp.waitFor(`Boolean(document.querySelector('.wf-svg-layer'))`, 'Workflow DAG SVG canvas');

  await cdp.evalJs(`window.__e2e.clickByText('.quiet-nav-btn', 'Bots & Swarm');`);
  await cdp.waitFor(
    `document.body.innerText.includes('Parallel Swarm') || document.body.innerText.includes('Swarm')`,
    'Swarm & Custom Agents studio',
  );

  await cdp.evalJs(`
    if (document.documentElement.getAttribute('data-theme') !== 'light') {
      document.querySelector('button[aria-label="Toggle color theme"]')?.click();
    }
  `);
  await cdp.waitFor(
    `document.documentElement.getAttribute('data-theme') === 'light'`,
    'Light Porcelain theme activated',
  );
  const lightOverflow = await cdp.evalJs(
    `return document.documentElement.scrollWidth > window.innerWidth + 1;`,
  );
  assert.equal(lightOverflow, false, 'Light theme view must have zero horizontal overflow');

  await cdp.evalJs(`window.__e2e.clickByText('.quiet-nav-btn', 'Settings & Vault');`);
  await cdp.evalJs(`window.__e2e.clickByText('.settings-nav-btn', 'Sandbox');`);
  await cdp.waitFor(
    `Boolean(document.querySelector('button[aria-label="Delete vault:e2e_openai_key"]'))`,
    'Vault delete button visible',
  );
  await cdp.snap('e2e-04-light-settings.png');
  await cdp.evalJs(`document.querySelector('button[aria-label="Delete vault:e2e_openai_key"]')?.click();`);
  await cdp.waitFor(
    `!document.body.innerText.includes('vault:e2e_openai_key')`,
    'Vault reference removed from UI after deletion',
  );

  // 8. Verify redacted diagnostics and zero uncaught renderer errors
  const diag = await cdp.evalJs(`
    const c = await window.sapcodeDesktop.getCoreConnection();
    const res = await fetch(c.baseUrl + '/v1/system/diagnostics', {
      headers: { authorization: 'Bearer ' + c.token }
    });
    return await res.text();
  `);
  assert.equal(diag.includes(E2E_SECRET), false, 'Diagnostics export must never contain raw secret');
  assert.equal(
    cdp.exceptions.length,
    0,
    `Expected 0 uncaught renderer exceptions, got: ${cdp.exceptions.join('; ')}`,
  );

  console.log(
    `DESKTOP E2E PASS: corePid=${corePid}, cdpPort=${cdpPort}, vault=in-memory-test, approvalFlow=allow, fileCreated=hello.ts, diffUpdated=true, lightThemeOverflow=false, exceptions=0`,
  );
} finally {
  if (cdp) cdp.close();
  if (electronProc.exitCode === null) {
    electronProc.kill('SIGTERM');
  }
  if (corePid) {
    try {
      process.kill(corePid, 'SIGTERM');
    } catch {
      // Already exited
    }
  }
  mockProvider.closeAllConnections?.();
  mockProvider.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
