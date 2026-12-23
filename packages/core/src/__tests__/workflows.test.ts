import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WorkflowRun } from '@sapcode/contracts';
import { startCoreServer, type CoreServerHandle } from '../index.js';

const cleanupPaths: string[] = [];
const activeServers: CoreServerHandle[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupPaths.push(dir);
  return dir;
}

async function pollWorkflowRun(
  baseUrl: string,
  token: string,
  runId: string,
  predicate: (run: WorkflowRun) => boolean,
  timeoutMs = 5_000,
): Promise<WorkflowRun> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/v1/workflow-runs/${runId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      const run = (await res.json()) as WorkflowRun;
      if (predicate(run)) return run;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for workflow run ${runId}`);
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

describe('@sapcode/core Phase 07 Deterministic Workflow Engine', () => {
  it('validates DAG cycles and cron syntax, enforces quality gates, retries with artifacts, approvals, deduplication, cancellation, and schedules', async () => {
    const dir = makeTempDir('sapcode-flow-');
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);

    const srv = await startCoreServer({ dbPath: path.join(dir, 'core.sqlite'), port: 0 });
    activeServers.push(srv);
    const headers = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    const projRes = await fetch(`${srv.baseUrl}/v1/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'FlowRepo', rootPath: repoDir }),
    });
    expect(projRes.status).toBe(201);
    const project = (await projRes.json()) as { id: string };

    // 1. Cycle & invalid cron validation
    const cyclicRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/workflows`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Cyclic Flow',
        steps: [
          { stepKey: 'a', name: 'A', kind: 'command', command: process.execPath, args: ['-e', '0'], dependsOn: ['b'] },
          { stepKey: 'b', name: 'B', kind: 'command', command: process.execPath, args: ['-e', '0'], dependsOn: ['a'] },
        ],
      }),
    });
    expect(cyclicRes.status).toBe(400);
    expect(((await cyclicRes.json()) as { error: string }).error).toBe('CYCLE_DETECTED');

    const badCronRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/workflows`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Bad Cron Flow',
        triggers: [{ kind: 'schedule', cron: '99 * * * *' }],
        steps: [
          { stepKey: 'ok', name: 'OK', kind: 'command', command: process.execPath, args: ['-e', '0'] },
        ],
      }),
    });
    expect(badCronRes.status).toBe(400);
    expect(((await badCronRes.json()) as { error: string }).error).toBe('INVALID_CRON');

    // 2. Bounded retry (maxRetries: 2) + artifact hashing
    const flakyScript = path.join(repoDir, 'flaky.mjs');
    fs.writeFileSync(
      flakyScript,
      `import fs from 'node:fs';
const cFile = 'attempt.txt';
const n = fs.existsSync(cFile) ? Number(fs.readFileSync(cFile, 'utf8')) + 1 : 1;
fs.writeFileSync(cFile, String(n));
if (n < 2) process.exit(1);
fs.writeFileSync('build-report.txt', 'artifact-ok\\n');
`,
      'utf8',
    );
    const retryWfRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/workflows`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Retry + Artifact Flow',
        steps: [
          {
            stepKey: 'build',
            name: 'Flaky Build',
            kind: 'command',
            command: process.execPath,
            args: ['flaky.mjs'],
            maxRetries: 2,
            artifactPaths: ['build-report.txt'],
          },
        ],
      }),
    });
    expect(retryWfRes.status).toBe(201);
    const retryWf = (await retryWfRes.json()) as { id: string };

    const trig1 = await fetch(`${srv.baseUrl}/v1/workflows/${retryWf.id}/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ triggerKind: 'event', deduplicationKey: 'ev_retry_1' }),
    });
    expect(trig1.status).toBe(201);
    const trig1Json = (await trig1.json()) as { run: WorkflowRun; deduplicated: boolean };
    expect(trig1Json.deduplicated).toBe(false);

    // 5. Event deduplication check
    const trigDup = await fetch(`${srv.baseUrl}/v1/workflows/${retryWf.id}/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ triggerKind: 'event', deduplicationKey: 'ev_retry_1' }),
    });
    expect(trigDup.status).toBe(200);
    const trigDupJson = (await trigDup.json()) as { run: WorkflowRun; deduplicated: boolean };
    expect(trigDupJson.deduplicated).toBe(true);
    expect(trigDupJson.run.id).toBe(trig1Json.run.id);

    const retryDone = await pollWorkflowRun(
      srv.baseUrl,
      srv.token,
      trig1Json.run.id,
      (r) => r.status === 'completed' || r.status === 'failed',
    );
    expect(retryDone.status).toBe('completed');
    expect(retryDone.steps[0]?.attempt).toBe(2);
    expect(retryDone.steps[0]?.artifacts).toHaveLength(1);
    expect(retryDone.steps[0]?.artifacts[0]?.bytes).toBe(12);
    expect(retryDone.steps[0]?.artifacts[0]?.sha256).toHaveLength(64);

    // 3. Quality gate failure blocks on_success release & triggers on_failure handler
    const gateWfRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/workflows`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Quality Gate Flow',
        steps: [
          {
            stepKey: 'test_gate',
            name: 'Unit Tests',
            kind: 'quality_gate',
            command: process.execPath,
            args: ['-e', 'process.exit(1)'],
          },
          {
            stepKey: 'release',
            name: 'Publish Release',
            kind: 'command',
            dependsOn: ['test_gate'],
            condition: 'on_success',
            command: process.execPath,
            args: ['-e', 'process.exit(0)'],
          },
          {
            stepKey: 'notify_failure',
            name: 'Notify Failure',
            kind: 'command',
            dependsOn: ['test_gate'],
            condition: 'on_failure',
            command: process.execPath,
            args: ['-e', 'console.log("notified")'],
          },
        ],
      }),
    });
    expect(gateWfRes.status).toBe(201);
    const gateWf = (await gateWfRes.json()) as { id: string };
    const gateTrig = await fetch(`${srv.baseUrl}/v1/workflows/${gateWf.id}/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(gateTrig.status).toBe(201);
    const gateRunInit = ((await gateTrig.json()) as { run: WorkflowRun }).run;
    const gateDone = await pollWorkflowRun(
      srv.baseUrl,
      srv.token,
      gateRunInit.id,
      (r) => r.status === 'failed' || r.status === 'completed',
    );
    expect(gateDone.status).toBe('failed');
    expect(gateDone.steps.find((s) => s.stepKey === 'test_gate')?.status).toBe('failed');
    expect(gateDone.steps.find((s) => s.stepKey === 'release')?.status).toBe('skipped');
    expect(gateDone.steps.find((s) => s.stepKey === 'notify_failure')?.status).toBe('completed');

    // 4 & 6. Manual approval + HTTP approve + Cancel awaiting run
    const apprWfRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/workflows`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Approval Flow',
        steps: [
          {
            stepKey: 'gate_human',
            name: 'Human Sign-off',
            kind: 'manual_approval',
            approvalMessage: 'Approve production deploy?',
          },
          {
            stepKey: 'deploy',
            name: 'Deploy',
            kind: 'command',
            dependsOn: ['gate_human'],
            command: process.execPath,
            args: ['-e', 'console.log("deployed")'],
          },
        ],
      }),
    });
    expect(apprWfRes.status).toBe(201);
    const apprWf = (await apprWfRes.json()) as { id: string };

    const apprTrig1 = await fetch(`${srv.baseUrl}/v1/workflows/${apprWf.id}/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    const apprRun1Id = ((await apprTrig1.json()) as { run: WorkflowRun }).run.id;
    await pollWorkflowRun(srv.baseUrl, srv.token, apprRun1Id, (r) => r.status === 'awaiting_approval');

    const approveRes = await fetch(
      `${srv.baseUrl}/v1/workflow-runs/${apprRun1Id}/steps/gate_human/approve`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ decision: 'approve', note: 'LGTM' }),
      },
    );
    expect(approveRes.status).toBe(200);

    const apprDone = await pollWorkflowRun(
      srv.baseUrl,
      srv.token,
      apprRun1Id,
      (r) => r.status === 'completed',
    );
    expect(apprDone.steps.find((s) => s.stepKey === 'deploy')?.status).toBe('completed');

    const apprTrig2 = await fetch(`${srv.baseUrl}/v1/workflows/${apprWf.id}/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    const apprRun2Id = ((await apprTrig2.json()) as { run: WorkflowRun }).run.id;
    await pollWorkflowRun(srv.baseUrl, srv.token, apprRun2Id, (r) => r.status === 'awaiting_approval');

    const cancelRes = await fetch(`${srv.baseUrl}/v1/workflow-runs/${apprRun2Id}/cancel`, {
      method: 'POST',
      headers: { authorization: `Bearer ${srv.token}` },
    });
    expect(cancelRes.status).toBe(200);
    const cancelledRun = (await cancelRes.json()) as WorkflowRun;
    expect(cancelledRun.status).toBe('cancelled');

    // 7. Cron schedule trigger & minute-bucket deduplication
    const schedWfRes = await fetch(`${srv.baseUrl}/v1/projects/${project.id}/workflows`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Scheduled Audit',
        triggers: [{ kind: 'schedule', cron: '15 10 * * *' }],
        steps: [
          {
            stepKey: 'ping',
            name: 'Cron Ping',
            kind: 'command',
            command: process.execPath,
            args: ['-e', 'process.exit(0)'],
          },
        ],
      }),
    });
    expect(schedWfRes.status).toBe(201);
    const targetTime = new Date('2026-12-09T10:15:00Z');
    const tick1 = await srv.workflowEngine.tickSchedules(targetTime);
    expect(tick1).toHaveLength(1);
    expect(tick1[0]?.deduplicated).toBe(false);

    const tick2 = await srv.workflowEngine.tickSchedules(targetTime);
    expect(tick2).toHaveLength(1);
    expect(tick2[0]?.deduplicated).toBe(true);
    expect(tick2[0]?.run.id).toBe(tick1[0]?.run.id);

    await pollWorkflowRun(
      srv.baseUrl,
      srv.token,
      tick1[0]!.run.id,
      (r) => r.status === 'completed',
    );
  });
});
