import { describe, expect, it } from 'vitest';
import type { EventEnvelopeV1 } from '@sapcode/contracts';
import { AgentRegistry, probeBinary, ReplayFixtureAdapter } from '../index.js';

describe('@sapcode/agent-core probe, registry & replay adapter', () => {
  it('distinguishes ready, missing_binary, and signal-killed binaries safely', async () => {
    const nodeProbe = await probeBinary('node-check', process.execPath, ['--version']);
    expect(nodeProbe.status).toBe('ready');
    expect(nodeProbe.version).toContain('v');

    const missing = await probeBinary('missing-cli', 'sapcode-definitely-nonexistent-cli-xyz');
    expect(missing.status).toBe('missing_binary');

    const crashed = await probeBinary(
      'crash-cli',
      process.execPath,
      process.platform === 'win32'
        ? ['-e', 'process.exit(0xC0000005)']
        : ['-e', 'process.kill(process.pid, "SIGKILL")'],
    );
    expect(crashed.status).toBe('binary_crashed');
  });

  it('registers adapters and verifies ReplayFixtureAdapter approval binding', async () => {
    const adapter = new ReplayFixtureAdapter({
      events: [
        {
          correlationId: 'cor_1',
          runId: 'run_1',
          type: 'message.delta',
          payload: { text: 'Inspecting files...' },
        },
      ],
      pendingApproval: {
        approvalId: 'apr_1',
        target: 'git status',
        args: { dryRun: false },
      },
    });

    const registry = new AgentRegistry();
    registry.register(adapter);
    const descriptors = await registry.listDescriptors();
    expect(descriptors).toHaveLength(1);
    expect(descriptors[0]?.protocol).toBe('replay-fixture');

    await adapter.createSession({
      sessionId: 'ses_replay',
      cwd: process.cwd(),
      policyProfile: 'balanced',
    });

    const received: EventEnvelopeV1[] = [];
    let resolvedReject = false;
    const sendPromise = adapter.sendMessage('ses_replay', 'Run check', (ev) => {
      received.push(ev);
      if (ev.type === 'approval.requested') {
        const digest = String(ev.payload.actionDigest);
        void adapter
          .respondToApproval('ses_replay', {
            approvalId: 'apr_1',
            actionDigest: 'f'.repeat(64),
            decision: 'allow',
            decidedBy: 'user',
          })
          .catch(() => {
            resolvedReject = true;
            void adapter.respondToApproval('ses_replay', {
              approvalId: 'apr_1',
              actionDigest: digest,
              decision: 'allow',
              decidedBy: 'user',
            });
          });
      }
    });

    await sendPromise;
    expect(resolvedReject).toBe(true);
    expect(received.map((e) => e.type)).toEqual([
      'message.delta',
      'approval.requested',
      'approval.resolved',
    ]);
  });
});
