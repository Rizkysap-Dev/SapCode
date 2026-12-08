import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertPathWithinRoot,
  buildSandboxedSpawn,
  computeActionDigest,
  createDefaultVault,
  detectOsSandboxCapabilities,
  enforceCeiling,
  evaluatePolicy,
  FailClosedUnavailableVault,
  InMemoryTestVault,
  PathSecurityError,
  redactSecrets,
  redactUnknown,
  SandboxUnavailableError,
  validateDelegationCeiling,
  VaultUnavailableError,
  verifyApprovalBinding,
} from '../index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('@sapcode/security policy engine', () => {
  it('enforces deny precedence across scopes and parent ceilings', () => {
    const res = evaluatePolicy('trusted', 'process.exec', [
      { scope: 'project', category: 'process.exec', effect: 'allow' },
      { scope: 'session', category: 'process.exec', effect: 'deny', reason: 'Read-only review session' },
    ]);
    expect(res.effect).toBe('deny');
    expect(res.decidedByScope).toBe('session');

    const capped = evaluatePolicy('unrestricted', 'file.write', [], 'ask');
    expect(capped.effect).toBe('ask');
    expect(enforceCeiling('ask', 'allow')).toBe('ask');
    expect(enforceCeiling('deny', 'allow')).toBe('deny');
  });

  it('binds approval digests to exact session, arguments, and expiry', () => {
    const digest = computeActionDigest({
      sessionId: 'ses_1',
      category: 'git.push',
      target: 'origin/main',
      args: { force: false, branch: 'main' },
    });
    const reorderedDigest = computeActionDigest({
      sessionId: 'ses_1',
      category: 'git.push',
      target: 'origin/main',
      args: { branch: 'main', force: false },
    });
    expect(digest).toBe(reorderedDigest);

    const ok = verifyApprovalBinding(
      {
        approvalId: 'apr_1',
        sessionId: 'ses_1',
        actionDigest: digest,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        decision: 'allow',
        decidedBy: 'user',
      },
      'ses_1',
      digest,
    );
    expect(ok).toEqual({ ok: true });

    const tampered = verifyApprovalBinding(
      {
        approvalId: 'apr_1',
        sessionId: 'ses_1',
        actionDigest: digest,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        decision: 'allow',
        decidedBy: 'user',
      },
      'ses_1',
      '0'.repeat(64),
    );
    expect(tampered).toEqual({ ok: false, reason: 'APPROVAL_DIGEST_MISMATCH' });
  });

  it('rejects delegated child permission profiles that escalate past parent profile ceilings', () => {
    expect(validateDelegationCeiling('balanced', 'strict')).toEqual({ ok: true });
    expect(validateDelegationCeiling('balanced', 'balanced')).toEqual({ ok: true });

    const strictToBalanced = validateDelegationCeiling('strict', 'balanced');
    expect(strictToBalanced.ok).toBe(false);
    if (!strictToBalanced.ok) {
      expect(strictToBalanced.escalatedCategories).toContain('process.exec');
    }

    const balancedToTrusted = validateDelegationCeiling('balanced', 'trusted');
    expect(balancedToTrusted.ok).toBe(false);
    if (!balancedToTrusted.ok) {
      expect(balancedToTrusted.escalatedCategories).toContain('file.write');
    }

    const trustedToUnrestricted = validateDelegationCeiling('trusted', 'unrestricted');
    expect(trustedToUnrestricted.ok).toBe(false);
    if (!trustedToUnrestricted.ok) {
      expect(trustedToUnrestricted.escalatedCategories).toContain('git.push');
    }
  });
});

describe('@sapcode/security path guard', () => {
  it('allows canonical files inside workspace and blocks traversal, symlink escapes, and .git tampering', () => {
    const root = makeTempDir('sapcode-sec-root-');
    const outside = makeTempDir('sapcode-sec-outside-');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.symlinkSync(outside, path.join(root, 'escape-link'));

    const allowed = assertPathWithinRoot(root, 'src/new-file.ts');
    expect(allowed).toBe(path.join(fs.realpathSync(root), 'src/new-file.ts'));

    expect(() => assertPathWithinRoot(root, '../../etc/passwd')).toThrowError(PathSecurityError);
    expect(() => assertPathWithinRoot(root, 'escape-link/secret.txt')).toThrowError(
      expect.objectContaining({ code: 'SYMLINK_ESCAPE_BLOCKED' }),
    );
    expect(() => assertPathWithinRoot(root, '.git/hooks/pre-commit')).toThrowError(
      expect.objectContaining({ code: 'GIT_METADATA_BLOCKED' }),
    );
    expect(() => assertPathWithinRoot(root, 'GIT~1/config')).toThrowError(
      expect.objectContaining({ code: 'GIT_METADATA_BLOCKED' }),
    );
  });
});

describe('@sapcode/security redactor and fail-closed vault', () => {
  it('redacts common secret tokens and nested credential objects', () => {
    const raw = 'OPENAI_API_KEY=sk-testsecret1234567890abcd Authorization: Bearer abcdefghijklmnop1234';
    const clean = redactSecrets(raw);
    expect(clean).not.toContain('sk-testsecret1234567890abcd');
    expect(clean).not.toContain('abcdefghijklmnop1234');
    expect(clean).toContain('[REDACTED]');

    const obj = redactUnknown({ apiKey: 'sk-1234567890abcdef123456', nested: { note: 'ghp_1234567890abcdefghij1234567890' } });
    expect(obj).toEqual({ apiKey: '[REDACTED]', nested: { note: '[REDACTED]' } });
  });

  it('fails closed rather than falling back to plaintext when OS vault is unavailable', async () => {
    const unavailable = new FailClosedUnavailableVault();
    await expect(unavailable.setSecret('acc_1', 'sk-123')).rejects.toBeInstanceOf(VaultUnavailableError);
    await expect(createDefaultVault('linux').getSecret('acc_1')).rejects.toBeInstanceOf(VaultUnavailableError);

    const mem = new InMemoryTestVault();
    await mem.setSecret('acc_1', 'val_1');
    expect(await mem.getSecret('acc_1')).toBe('val_1');
    expect(await mem.deleteSecret('acc_1')).toBe(true);
  });
});

describe('@sapcode/security OS-level sandbox', () => {
  it('fails closed on unsupported platforms and confines writes via macOS Seatbelt when supported', () => {
    const root = makeTempDir('sapcode-sb-allowed-');
    const outside = makeTempDir('sapcode-sb-outside-');

    expect(() =>
      buildSandboxedSpawn({
        command: 'echo',
        args: ['hi'],
        cwd: root,
        platform: 'win32',
      }),
    ).toThrow(SandboxUnavailableError);

    const caps = detectOsSandboxCapabilities();
    if (caps.supported && caps.engine === 'macos-seatbelt') {
      const okCmd = buildSandboxedSpawn({
        command: '/bin/sh',
        args: ['-c', 'echo sandboxed > allowed.txt'],
        cwd: root,
      });
      const okRes = spawnSync(okCmd.command, [...okCmd.args], { cwd: okCmd.canonicalCwd });
      expect(okRes.status).toBe(0);
      expect(fs.existsSync(path.join(root, 'allowed.txt'))).toBe(true);

      const escapedTarget = path.join(outside, 'escape.txt');
      const denyCmd = buildSandboxedSpawn({
        command: '/bin/sh',
        args: ['-c', `echo nope > "${escapedTarget}"`],
        cwd: root,
      });
      const denyRes = spawnSync(denyCmd.command, [...denyCmd.args], { cwd: denyCmd.canonicalCwd });
      expect(denyRes.status).not.toBe(0);
      expect(fs.existsSync(escapedTarget)).toBe(false);
    }
  });
});
