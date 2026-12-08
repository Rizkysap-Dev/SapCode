import { describe, expect, it } from 'vitest';
import {
  CreateProjectInputSchema,
  CreateSessionInputSchema,
  EventEnvelopeV1Schema,
  IsolationTierSchema,
  PermissionProfileSchema,
  SessionStatusSchema,
} from '../index.js';

describe('@sapcode/contracts', () => {
  it('validates normalized EventEnvelopeV1', () => {
    const parsed = EventEnvelopeV1Schema.parse({
      schemaVersion: '1.0',
      eventId: 'evt_1',
      seq: 1,
      correlationId: 'cor_1',
      sessionId: 'ses_1',
      runId: 'run_1',
      timestamp: new Date().toISOString(),
      type: 'tool.started',
      payload: { tool: 'git.status' },
    });
    expect(parsed.seq).toBe(1);
    expect(parsed.type).toBe('tool.started');
  });

  it('supports all 9 required session states and 3 isolation tiers', () => {
    const states = [
      'queued',
      'running',
      'awaiting_approval',
      'paused',
      'succeeded',
      'failed',
      'cancelled',
      'disconnected',
      'interrupted_unknown',
    ];
    for (const s of states) {
      expect(SessionStatusSchema.parse(s)).toBe(s);
    }
    expect(IsolationTierSchema.parse('os_sandboxed')).toBe('os_sandboxed');
    expect(IsolationTierSchema.parse('protocol_gated')).toBe('protocol_gated');
    expect(IsolationTierSchema.parse('unconfined')).toBe('unconfined');
    expect(PermissionProfileSchema.parse('balanced')).toBe('balanced');
  });

  it('defaults session creation to balanced + protocol_gated and rejects empty project path', () => {
    const sessionInput = CreateSessionInputSchema.parse({ title: 'Test Session' });
    expect(sessionInput.policyProfile).toBe('balanced');
    expect(sessionInput.isolationTier).toBe('protocol_gated');

    const badProject = CreateProjectInputSchema.safeParse({ name: 'Repo', rootPath: '' });
    expect(badProject.success).toBe(false);
  });
});
