import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DiagnosticsBundle, TelemetryPreferences } from '@sapcode/contracts';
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
    if (p) fs.rmSync(p, { recursive: true, force: true });
  }
});

describe('@sapcode/core Phase 08 System Diagnostics & Opt-In Telemetry', () => {
  it('defaults telemetry off, exports redacted diagnostics, and blocks paired nodes with 403 OWNER_ONLY', async () => {
    const dir = makeTempDir('sapcode-sys-');
    const srv = await startCoreServer({ dbPath: path.join(dir, 'core.sqlite'), port: 0 });
    activeServers.push(srv);

    const ownerHeaders = {
      authorization: `Bearer ${srv.token}`,
      'content-type': 'application/json',
    };

    const telInitRes = await fetch(`${srv.baseUrl}/v1/system/telemetry`, {
      headers: { authorization: `Bearer ${srv.token}` },
    });
    expect(telInitRes.status).toBe(200);
    const telInit = (await telInitRes.json()) as TelemetryPreferences;
    expect(telInit.enabled).toBe(false);
    expect(telInit.crashReports).toBe(false);

    const telPatchRes = await fetch(`${srv.baseUrl}/v1/system/telemetry`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ enabled: true, crashReports: true }),
    });
    expect(telPatchRes.status).toBe(200);
    const telUpdated = (await telPatchRes.json()) as TelemetryPreferences;
    expect(telUpdated.enabled).toBe(true);
    expect(telUpdated.crashReports).toBe(true);

    // Record an audit event containing a secret token to confirm diagnostics redaction
    await srv.storage.recordAudit({
      actor: 'local-owner',
      action: 'diag.probe',
      target: 'env:sk-1234567890abcdef123456',
      decision: 'allow',
      correlationId: 'corr_sys_1',
    });

    const diagRes = await fetch(`${srv.baseUrl}/v1/system/diagnostics`, {
      headers: { authorization: `Bearer ${srv.token}` },
    });
    expect(diagRes.status).toBe(200);
    const diag = (await diagRes.json()) as DiagnosticsBundle;
    expect(diag.redacted).toBe(true);
    expect(diag.storage.schemaVersion).toBe(8);
    expect(diag.telemetry.enabled).toBe(true);
    expect(diag.recentAuditEntries[0]?.target).toContain('[REDACTED]');
    expect(JSON.stringify(diag)).not.toContain(srv.token);

    // Pair a remote node and verify owner-only guard on diagnostics and telemetry PATCH
    const pairTokRes = await fetch(`${srv.baseUrl}/v1/nodes/pairing-token`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ ttlSeconds: 120 }),
    });
    const pairTok = (await pairTokRes.json()) as { pairingToken: string };
    const pairRes = await fetch(`${srv.baseUrl}/v1/nodes/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pairingToken: pairTok.pairingToken,
        name: 'Observer Node',
        platform: 'linux',
        role: 'client',
      }),
    });
    const paired = (await pairRes.json()) as { nodeToken: string };

    const nodeDiagRes = await fetch(`${srv.baseUrl}/v1/system/diagnostics`, {
      headers: { authorization: `Bearer ${paired.nodeToken}` },
    });
    expect(nodeDiagRes.status).toBe(403);
    expect(((await nodeDiagRes.json()) as { error: string }).error).toBe('OWNER_ONLY');

    const nodeTelPatch = await fetch(`${srv.baseUrl}/v1/system/telemetry`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${paired.nodeToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ enabled: false }),
    });
    expect(nodeTelPatch.status).toBe(403);
    expect(((await nodeTelPatch.json()) as { error: string }).error).toBe('OWNER_ONLY');
  });
});
