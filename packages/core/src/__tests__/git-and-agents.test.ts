import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentRegistry, ReplayFixtureAdapter } from '@sapcode/agent-core';
import { runGit } from '@sapcode/git';
import { startCoreServer, type CoreServerHandle } from '../index.js';

const cleanupPaths: string[] = [];
const activeServers: CoreServerHandle[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupPaths.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) await srv.close();
  }
  while (cleanupPaths.length > 0) {
    const p = cleanupPaths.pop();
    if (p) {
      try {
        fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      } catch {
        // Ignore transient Windows handle release delay on temp directories
      }
    }
  }
});

describe('@sapcode/core Git & Agents HTTP APIs', () => {
  it('exposes /v1/agents descriptors and /v1/projects/:id/git/* lifecycle with dirty-worktree guard', async () => {
    const dir = makeTempDir('sapcode-core-git-');
    const repoDir = path.join(dir, 'repo');
    const wtDir = path.join(dir, 'wt-feature');
    fs.mkdirSync(repoDir);
    await runGit(repoDir, ['init', '-b', 'main']);
    await runGit(repoDir, ['config', 'core.autocrlf', 'false']);
    await runGit(repoDir, ['config', 'user.name', 'SapCode']);
    await runGit(repoDir, ['config', 'user.email', 'sapcode@local']);
    fs.writeFileSync(path.join(repoDir, 'index.ts'), 'export const a = 1;\n');
    await runGit(repoDir, ['add', '.']);
    await runGit(repoDir, ['commit', '-m', 'init']);

    const customRegistry = new AgentRegistry();
    customRegistry.register(new ReplayFixtureAdapter({ events: [] }));

    const srv = await startCoreServer({
      dbPath: path.join(dir, 'core.sqlite'),
      port: 0,
      agentRegistry: customRegistry,
    });
    activeServers.push(srv);

    const authHeaders = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    // 1. Agent discovery endpoint
    const agentsRes = await fetch(`${srv.baseUrl}/v1/agents`, { headers: authHeaders });
    expect(agentsRes.status).toBe(200);
    const agents = (await agentsRes.json()) as Array<{ runtimeId: string; health: { status: string } }>;
    expect(agents[0]?.runtimeId).toBe('replay-fixture');
    expect(agents[0]?.health.status).toBe('ready');

    // 2. Register project
    const projRes = await fetch(`${srv.baseUrl}/v1/projects`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Git Repo', rootPath: repoDir }),
    });
    const project = (await projRes.json()) as { id: string };

    // 3. Create worktree & make dirty change
    const wtRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/worktrees`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ branchName: 'feat/api', worktreePath: wtDir }),
    });
    expect(wtRes.status).toBe(201);

    fs.writeFileSync(path.join(wtDir, 'index.ts'), 'export const a = 2;\n');

    // Dirty worktree remove without force returns 409 Conflict
    const dirtyDel = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/worktrees`, {
      method: 'DELETE',
      headers: authHeaders,
      body: JSON.stringify({ worktreePath: wtDir, force: false }),
    });
    expect(dirtyDel.status).toBe(409);

    // Force delete succeeds
    const forceDel = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/worktrees`, {
      method: 'DELETE',
      headers: authHeaders,
      body: JSON.stringify({ worktreePath: wtDir, force: true }),
    });
    expect(forceDel.status).toBe(200);

    // 4. Hidden checkpoint endpoint
    const cpRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/checkpoints`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ id: 'cp-api-1' }),
    });
    expect(cpRes.status).toBe(201);

    // 5. Git status & diff endpoints
    fs.writeFileSync(path.join(repoDir, 'index.ts'), 'export const a = 99;\n');
    const statusRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/status`, {
      headers: authHeaders,
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { clean: boolean };
    expect(statusJson.clean).toBe(false);

    const diffRes = await fetch(
      `${srv.baseUrl}/v1/projects/${project.id}/git/diff?filePath=index.ts`,
      { headers: authHeaders },
    );
    expect(diffRes.status).toBe(200);
    const diffJson = (await diffRes.json()) as { diff: string };
    expect(diffJson.diff).toContain('+export const a = 99;');

    // 6. Stage, unstage, commit, discard, and recursive file index
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'src/helper.ts'), 'export const h = 1;\n');

    const indexRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/files/index`, {
      headers: authHeaders,
    });
    expect(indexRes.status).toBe(200);
    const indexJson = (await indexRes.json()) as { files: string[] };
    expect(indexJson.files).toContain('index.ts');
    expect(indexJson.files).toContain('src/helper.ts');

    const stageRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/stage`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ paths: ['index.ts'] }),
    });
    expect(stageRes.status).toBe(200);
    const stagedStatus = (await stageRes.json()) as { files: Array<{ path: string; indexStatus: string }> };
    expect(stagedStatus.files.find((f) => f.path === 'index.ts')?.indexStatus).toBe('M');

    const commitRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/commit`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ message: 'feat: stage and commit index.ts' }),
    });
    expect(commitRes.status).toBe(201);
    const commitJson = (await commitRes.json()) as { commitSha: string };
    expect(commitJson.commitSha.length).toBeGreaterThanOrEqual(7);

    fs.writeFileSync(path.join(repoDir, 'index.ts'), 'export const a = 123;\n');
    const discardRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/git/discard`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ paths: ['index.ts'] }),
    });
    expect(discardRes.status).toBe(200);
    expect(fs.readFileSync(path.join(repoDir, 'index.ts'), 'utf8')).toBe('export const a = 99;\n');
  });
});
