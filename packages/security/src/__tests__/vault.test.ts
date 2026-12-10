import { describe, expect, it } from 'vitest';
import {
  createDefaultVault,
  FailClosedUnavailableVault,
  LinuxSecretServiceVault,
  MacOsKeychainVault,
  VaultUnavailableError,
  WindowsCredentialManagerVault,
  type VaultCommandRunner,
} from '../vault.js';

describe('@sapcode/security SEC-02 Cross-Platform Keychain Vaults', () => {
  it('drives MacOsKeychainVault set/get/delete via injected runner and rejects invalid refs', async () => {
    const store = new Map<string, string>();
    const calls: Array<{ command: string; args: readonly string[] }> = [];

    const runner: VaultCommandRunner = {
      exec(command, args) {
        calls.push({ command, args });
        const op = args[0];
        const accIdx = args.indexOf('-a');
        const account = accIdx !== -1 ? (args[accIdx + 1] ?? '') : '';
        if (op === 'add-generic-password') {
          const valIdx = args.indexOf('-w');
          store.set(account, valIdx !== -1 ? (args[valIdx + 1] ?? '') : '');
          return '';
        }
        if (op === 'find-generic-password') {
          const val = store.get(account);
          if (val === undefined) throw new Error('SecKeychainSearchCopyNext: not found');
          return `${val}\n`;
        }
        if (op === 'delete-generic-password') {
          if (!store.delete(account)) throw new Error('not found');
          return '';
        }
        throw new Error(`Unexpected op ${op}`);
      },
    };

    const vault = new MacOsKeychainVault({
      binaryPath: '/usr/bin/security',
      platform: 'darwin',
      runner,
    });

    await vault.setSecret('openai_key', 'sk-macos-123456');
    expect(await vault.getSecret('openai_key')).toBe('sk-macos-123456');
    expect(await vault.deleteSecret('openai_key')).toBe(true);
    expect(await vault.getSecret('openai_key')).toBeNull();
    expect(await vault.deleteSecret('openai_key')).toBe(false);
    await expect(vault.setSecret('bad\nkey', 'val')).rejects.toBeInstanceOf(VaultUnavailableError);

    const wrongOs = new MacOsKeychainVault({ platform: 'linux', runner });
    await expect(wrongOs.getSecret('openai_key')).rejects.toBeInstanceOf(VaultUnavailableError);
  });

  it('drives LinuxSecretServiceVault with secret passed strictly via stdin (never argv)', async () => {
    const store = new Map<string, string>();
    const seenCalls: Array<{
      command: string;
      args: readonly string[];
      input?: string | undefined;
    }> = [];

    const runner: VaultCommandRunner = {
      exec(command, args, options) {
        seenCalls.push({ command, args, input: options?.input });
        const sub = args[0];
        const account = args[args.length - 1] ?? '';
        if (sub === 'store') {
          store.set(account, options?.input ?? '');
          return '';
        }
        if (sub === 'lookup') {
          const val = store.get(account);
          if (val === undefined) throw new Error('exit 1');
          return `${val}\n`;
        }
        if (sub === 'clear') {
          store.delete(account);
          return '';
        }
        throw new Error(`Unexpected Linux subcommand ${sub}`);
      },
    };

    const vault = new LinuxSecretServiceVault({
      binaryPath: '/usr/bin/secret-tool',
      platform: 'linux',
      runner,
    });

    const secret = 'sk-linux-stdin-only-987654';
    await vault.setSecret('anthropic_key', secret);

    const storeCall = seenCalls[0];
    expect(storeCall?.input).toBe(secret);
    expect(storeCall?.args.join(' ')).not.toContain(secret);

    expect(await vault.getSecret('anthropic_key')).toBe(secret);
    expect(await vault.deleteSecret('anthropic_key')).toBe(true);
    expect(await vault.deleteSecret('anthropic_key')).toBe(false);
    expect(await vault.getSecret('anthropic_key')).toBeNull();

    const wrongOs = new LinuxSecretServiceVault({ platform: 'darwin', runner });
    await expect(wrongOs.setSecret('a', 'b')).rejects.toBeInstanceOf(VaultUnavailableError);
  });

  it('drives WindowsCredentialManagerVault passing secrets via env vars (never argv)', async () => {
    const store = new Map<string, string>();
    const seenArgs: string[] = [];

    const runner: VaultCommandRunner = {
      exec(_command, args, options) {
        seenArgs.push(args.join(' '));
        const cmd = args[args.length - 1] ?? '';
        const target = options?.env?.SAPCODE_VAULT_TARGET ?? '';
        if (cmd.includes('::Write(') && options?.env?.SAPCODE_VAULT_SECRET !== undefined) {
          store.set(target, options.env.SAPCODE_VAULT_SECRET);
          return '';
        }
        if (cmd.includes('::ReadBase64(')) {
          const val = store.get(target);
          return val !== undefined ? Buffer.from(val, 'utf8').toString('base64') : '';
        }
        if (cmd.includes('::Delete(')) {
          return store.delete(target) ? '1' : '0';
        }
        throw new Error('Unexpected PowerShell call');
      },
    };

    const vault = new WindowsCredentialManagerVault({
      binaryPath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      platform: 'win32',
      runner,
    });

    const secret = 'sk-win-env-secret-654321';
    await vault.setSecret('openai_win', secret);
    expect(seenArgs.join(' ')).not.toContain(secret);

    expect(await vault.getSecret('openai_win')).toBe(secret);
    expect(await vault.deleteSecret('openai_win')).toBe(true);
    expect(await vault.deleteSecret('openai_win')).toBe(false);
    expect(await vault.getSecret('openai_win')).toBeNull();

    const wrongOs = new WindowsCredentialManagerVault({ platform: 'linux', runner });
    await expect(wrongOs.deleteSecret('openai_win')).rejects.toBeInstanceOf(VaultUnavailableError);
  });

  it('selects OS keychain backend dynamically and fails closed when binary is missing', () => {
    const dummyRunner: VaultCommandRunner = { exec: () => '' };

    const mac = createDefaultVault('darwin', {
      runner: dummyRunner,
      findBinary: () => '/usr/bin/security',
    });
    expect(mac.backendName).toBe('macos-keychain');

    const linOk = createDefaultVault('linux', {
      runner: dummyRunner,
      findBinary: (names) => (names.includes('secret-tool') ? '/usr/bin/secret-tool' : null),
    });
    expect(linOk.backendName).toBe('linux-secret-service');
    expect(linOk.diagnostic).toContain('secret-tool');

    const linMissing = createDefaultVault('linux', {
      findBinary: () => null,
    });
    expect(linMissing).toBeInstanceOf(FailClosedUnavailableVault);
    expect(linMissing.backendName).toBe('unavailable-fail-closed');

    const winOk = createDefaultVault('win32', {
      runner: dummyRunner,
      findBinary: () => 'powershell.exe',
    });
    expect(winOk.backendName).toBe('windows-credential-manager');

    const winMissing = createDefaultVault('win32', {
      findBinary: () => null,
    });
    expect(winMissing.backendName).toBe('unavailable-fail-closed');

    const other = createDefaultVault('freebsd');
    expect(other.backendName).toBe('unavailable-fail-closed');
  });
});
