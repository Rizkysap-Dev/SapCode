import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export class VaultUnavailableError extends Error {
  readonly code = 'VAULT_UNAVAILABLE' as const;

  constructor(message: string) {
    super(message);
    this.name = 'VaultUnavailableError';
  }
}

export interface CredentialVault {
  readonly backendName: string;
  readonly diagnostic?: string;
  setSecret(accountRef: string, secretValue: string): Promise<void>;
  getSecret(accountRef: string): Promise<string | null>;
  deleteSecret(accountRef: string): Promise<boolean>;
}

export interface VaultCommandRunner {
  exec(
    command: string,
    args: readonly string[],
    options?: { readonly input?: string; readonly env?: NodeJS.ProcessEnv },
  ): string;
}

const DEFAULT_RUNNER: VaultCommandRunner = {
  exec(command, args, options) {
    const out = execFileSync(command, [...args], {
      encoding: 'utf8',
      stdio: [options?.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      ...(options?.input !== undefined ? { input: options.input } : {}),
      ...(options?.env !== undefined ? { env: options.env } : {}),
    });
    return typeof out === 'string' ? out : '';
  },
};

const KEYCHAIN_SERVICE = 'dev.sapcode.vault';

function assertValidAccountRef(accountRef: string): void {
  if (!accountRef || /[\r\n\0]/u.test(accountRef)) {
    throw new VaultUnavailableError('Invalid credential account reference');
  }
}

export function findExecutableInPath(
  names: readonly string[],
  envPath: string = process.env.PATH ?? '',
): string | null {
  for (const name of names) {
    if (path.isAbsolute(name)) {
      try {
        fs.accessSync(name, fs.constants.X_OK);
        return name;
      } catch {
        continue;
      }
    }
    for (const dir of envPath.split(path.delimiter)) {
      if (!dir) continue;
      const candidate = path.join(dir, name);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // Continue search
      }
    }
  }
  return null;
}

export interface CliVaultOptions {
  readonly binaryPath?: string;
  readonly runner?: VaultCommandRunner;
  readonly platform?: NodeJS.Platform;
}

/**
 * macOS Keychain vault using `/usr/bin/security` via `execFileSync` (no shell interpolation).
 * Never falls back to plaintext files on failure.
 */
export class MacOsKeychainVault implements CredentialVault {
  readonly backendName = 'macos-keychain';
  readonly diagnostic: string;
  readonly #binaryPath: string;
  readonly #runner: VaultCommandRunner;
  readonly #platform: NodeJS.Platform;

  constructor(options: CliVaultOptions = {}) {
    this.#binaryPath = options.binaryPath ?? '/usr/bin/security';
    this.#runner = options.runner ?? DEFAULT_RUNNER;
    this.#platform = options.platform ?? process.platform;
    this.diagnostic = `macOS Keychain (${this.#binaryPath}) active`;
  }

  async setSecret(accountRef: string, secretValue: string): Promise<void> {
    assertValidAccountRef(accountRef);
    if (this.#platform !== 'darwin') {
      throw new VaultUnavailableError('macOS Keychain is only available on darwin');
    }
    try {
      this.#runner.exec(this.#binaryPath, [
        'add-generic-password',
        '-U',
        '-a',
        accountRef,
        '-s',
        KEYCHAIN_SERVICE,
        '-w',
        secretValue,
      ]);
    } catch (err) {
      throw new VaultUnavailableError(
        err instanceof Error ? `macOS Keychain write failed: ${err.message}` : 'macOS Keychain write failed',
      );
    }
  }

  async getSecret(accountRef: string): Promise<string | null> {
    assertValidAccountRef(accountRef);
    if (this.#platform !== 'darwin') {
      throw new VaultUnavailableError('macOS Keychain is only available on darwin');
    }
    try {
      const value = this.#runner.exec(this.#binaryPath, [
        'find-generic-password',
        '-a',
        accountRef,
        '-s',
        KEYCHAIN_SERVICE,
        '-w',
      ]);
      return value.replace(/\r?\n$/, '');
    } catch {
      return null;
    }
  }

  async deleteSecret(accountRef: string): Promise<boolean> {
    assertValidAccountRef(accountRef);
    if (this.#platform !== 'darwin') {
      throw new VaultUnavailableError('macOS Keychain is only available on darwin');
    }
    try {
      this.#runner.exec(this.#binaryPath, [
        'delete-generic-password',
        '-a',
        accountRef,
        '-s',
        KEYCHAIN_SERVICE,
      ]);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Linux Secret Service vault using `secret-tool` (`libsecret`).
 * Passes secrets strictly via stdin rather than argv to avoid `ps` exposure.
 */
export class LinuxSecretServiceVault implements CredentialVault {
  readonly backendName = 'linux-secret-service';
  readonly diagnostic: string;
  readonly #binaryPath: string;
  readonly #runner: VaultCommandRunner;
  readonly #platform: NodeJS.Platform;

  constructor(options: CliVaultOptions = {}) {
    this.#binaryPath = options.binaryPath ?? 'secret-tool';
    this.#runner = options.runner ?? DEFAULT_RUNNER;
    this.#platform = options.platform ?? process.platform;
    this.diagnostic = `Linux Secret Service (${this.#binaryPath}) active`;
  }

  async setSecret(accountRef: string, secretValue: string): Promise<void> {
    assertValidAccountRef(accountRef);
    if (this.#platform !== 'linux') {
      throw new VaultUnavailableError('Linux Secret Service is only available on linux');
    }
    try {
      this.#runner.exec(
        this.#binaryPath,
        [
          'store',
          `--label=SapCode Vault (${accountRef})`,
          'service',
          KEYCHAIN_SERVICE,
          'account',
          accountRef,
        ],
        { input: secretValue },
      );
    } catch (err) {
      throw new VaultUnavailableError(
        err instanceof Error
          ? `Linux Secret Service write failed (verify keyring is unlocked): ${err.message}`
          : 'Linux Secret Service write failed',
      );
    }
  }

  async getSecret(accountRef: string): Promise<string | null> {
    assertValidAccountRef(accountRef);
    if (this.#platform !== 'linux') {
      throw new VaultUnavailableError('Linux Secret Service is only available on linux');
    }
    try {
      const value = this.#runner.exec(this.#binaryPath, [
        'lookup',
        'service',
        KEYCHAIN_SERVICE,
        'account',
        accountRef,
      ]);
      const cleaned = value.replace(/\r?\n$/, '');
      return cleaned.length > 0 ? cleaned : null;
    } catch {
      return null;
    }
  }

  async deleteSecret(accountRef: string): Promise<boolean> {
    assertValidAccountRef(accountRef);
    if (this.#platform !== 'linux') {
      throw new VaultUnavailableError('Linux Secret Service is only available on linux');
    }
    const existing = await this.getSecret(accountRef);
    if (existing === null) {
      return false;
    }
    try {
      this.#runner.exec(this.#binaryPath, [
        'clear',
        'service',
        KEYCHAIN_SERVICE,
        'account',
        accountRef,
      ]);
      return true;
    } catch {
      return false;
    }
  }
}

const WIN_CRED_HELPER_CS = `
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class SapCodeWinCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredWriteW(ref CREDENTIAL userCredential, uint flags);

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredReadW(string target, uint type, uint reservedFlag, out IntPtr credentialPtr);

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredDeleteW(string target, uint type, uint flags);

  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern void CredFree(IntPtr cred);

  public static void Write(string target, string account, string secret) {
    byte[] bytes = Encoding.UTF8.GetBytes(secret);
    IntPtr blob = Marshal.AllocCoTaskMem(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, blob, bytes.Length);
      CREDENTIAL cred = new CREDENTIAL();
      cred.Type = 1;
      cred.TargetName = target;
      cred.UserName = account;
      cred.CredentialBlobSize = (uint)bytes.Length;
      cred.CredentialBlob = blob;
      cred.Persist = 2;
      if (!CredWriteW(ref cred, 0)) {
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      }
    } finally {
      Marshal.FreeCoTaskMem(blob);
    }
  }

  public static string ReadBase64(string target) {
    IntPtr credPtr;
    if (!CredReadW(target, 1, 0, out credPtr)) return "";
    try {
      CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(credPtr, typeof(CREDENTIAL));
      if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize == 0) return "";
      byte[] bytes = new byte[cred.CredentialBlobSize];
      Marshal.Copy(cred.CredentialBlob, bytes, 0, (int)cred.CredentialBlobSize);
      return Convert.ToBase64String(bytes);
    } finally {
      CredFree(credPtr);
    }
  }

  public static bool Delete(string target) {
    return CredDeleteW(target, 1, 0);
  }
}
`;

function buildWindowsPowerShellScript(op: 'set' | 'get' | 'delete'): string {
  const action =
    op === 'set'
      ? '[SapCodeWinCred]::Write($env:SAPCODE_VAULT_TARGET, $env:SAPCODE_VAULT_ACCOUNT, $env:SAPCODE_VAULT_SECRET)'
      : op === 'get'
        ? '[Console]::Write([SapCodeWinCred]::ReadBase64($env:SAPCODE_VAULT_TARGET))'
        : 'if ([SapCodeWinCred]::Delete($env:SAPCODE_VAULT_TARGET)) { [Console]::Write("1") } else { [Console]::Write("0") }';
  return `$ErrorActionPreference = 'Stop'; Add-Type -TypeDefinition @'\n${WIN_CRED_HELPER_CS}\n'@; ${action}`;
}

/**
 * Windows Credential Manager vault via Win32 `advapi32.dll` (`CredWriteW` / `CredReadW` / `CredDeleteW`).
 * Secrets are passed strictly via child process environment variables (`SAPCODE_VAULT_SECRET`), never in argv.
 */
export class WindowsCredentialManagerVault implements CredentialVault {
  readonly backendName = 'windows-credential-manager';
  readonly diagnostic: string;
  readonly #binaryPath: string;
  readonly #runner: VaultCommandRunner;
  readonly #platform: NodeJS.Platform;

  constructor(options: CliVaultOptions = {}) {
    this.#binaryPath = options.binaryPath ?? 'powershell.exe';
    this.#runner = options.runner ?? DEFAULT_RUNNER;
    this.#platform = options.platform ?? process.platform;
    this.diagnostic = `Windows Credential Manager (${this.#binaryPath}) active`;
  }

  async setSecret(accountRef: string, secretValue: string): Promise<void> {
    assertValidAccountRef(accountRef);
    if (this.#platform !== 'win32') {
      throw new VaultUnavailableError('Windows Credential Manager is only available on win32');
    }
    try {
      this.#runner.exec(
        this.#binaryPath,
        ['-NoProfile', '-NonInteractive', '-Command', buildWindowsPowerShellScript('set')],
        {
          env: {
            ...process.env,
            SAPCODE_VAULT_TARGET: `${KEYCHAIN_SERVICE}:${accountRef}`,
            SAPCODE_VAULT_ACCOUNT: accountRef,
            SAPCODE_VAULT_SECRET: secretValue,
          },
        },
      );
    } catch (err) {
      throw new VaultUnavailableError(
        err instanceof Error
          ? `Windows Credential Manager write failed: ${err.message}`
          : 'Windows Credential Manager write failed',
      );
    }
  }

  async getSecret(accountRef: string): Promise<string | null> {
    assertValidAccountRef(accountRef);
    if (this.#platform !== 'win32') {
      throw new VaultUnavailableError('Windows Credential Manager is only available on win32');
    }
    try {
      const b64 = this.#runner
        .exec(
          this.#binaryPath,
          ['-NoProfile', '-NonInteractive', '-Command', buildWindowsPowerShellScript('get')],
          {
            env: {
              ...process.env,
              SAPCODE_VAULT_TARGET: `${KEYCHAIN_SERVICE}:${accountRef}`,
            },
          },
        )
        .trim();
      if (!b64) return null;
      return Buffer.from(b64, 'base64').toString('utf8');
    } catch {
      return null;
    }
  }

  async deleteSecret(accountRef: string): Promise<boolean> {
    assertValidAccountRef(accountRef);
    if (this.#platform !== 'win32') {
      throw new VaultUnavailableError('Windows Credential Manager is only available on win32');
    }
    try {
      const out = this.#runner
        .exec(
          this.#binaryPath,
          ['-NoProfile', '-NonInteractive', '-Command', buildWindowsPowerShellScript('delete')],
          {
            env: {
              ...process.env,
              SAPCODE_VAULT_TARGET: `${KEYCHAIN_SERVICE}:${accountRef}`,
            },
          },
        )
        .trim();
      return out === '1';
    } catch {
      return false;
    }
  }
}

/**
 * Fail-closed vault used when no OS keychain / encrypted vault is configured.
 * Explicitly refuses silent plaintext fallback.
 */
export class FailClosedUnavailableVault implements CredentialVault {
  readonly backendName = 'unavailable-fail-closed';
  readonly diagnostic: string;
  readonly #reason: string;

  constructor(reason = 'No OS keychain or encrypted credential vault configured for this platform') {
    this.#reason = reason;
    this.diagnostic = reason;
  }

  async setSecret(_accountRef: string, _secretValue: string): Promise<never> {
    throw new VaultUnavailableError(this.#reason);
  }

  async getSecret(_accountRef: string): Promise<never> {
    throw new VaultUnavailableError(this.#reason);
  }

  async deleteSecret(_accountRef: string): Promise<never> {
    throw new VaultUnavailableError(this.#reason);
  }
}

/**
 * Ephemeral in-memory vault strictly for deterministic unit/integration tests.
 */
export class InMemoryTestVault implements CredentialVault {
  readonly backendName = 'in-memory-test';
  readonly diagnostic = 'In-memory ephemeral test vault';
  readonly #store = new Map<string, string>();

  async setSecret(accountRef: string, secretValue: string): Promise<void> {
    this.#store.set(accountRef, secretValue);
  }

  async getSecret(accountRef: string): Promise<string | null> {
    return this.#store.get(accountRef) ?? null;
  }

  async deleteSecret(accountRef: string): Promise<boolean> {
    return this.#store.delete(accountRef);
  }
}

export interface CreateDefaultVaultOptions {
  readonly envPath?: string;
  readonly runner?: VaultCommandRunner;
  readonly findBinary?: (names: readonly string[]) => string | null;
}

export function createDefaultVault(
  platform: NodeJS.Platform = process.platform,
  options: CreateDefaultVaultOptions = {},
): CredentialVault {
  const resolveBinary =
    options.findBinary ?? ((names: readonly string[]) => findExecutableInPath(names, options.envPath));

  if (platform === 'darwin') {
    const securityBin = resolveBinary(['/usr/bin/security', 'security']);
    if (securityBin) {
      return new MacOsKeychainVault({
        binaryPath: securityBin,
        platform,
        ...(options.runner !== undefined ? { runner: options.runner } : {}),
      });
    }
    return new FailClosedUnavailableVault('macOS /usr/bin/security binary not found; refusing plaintext fallback');
  }

  if (platform === 'linux') {
    const secretToolBin = resolveBinary(['secret-tool']);
    if (secretToolBin) {
      return new LinuxSecretServiceVault({
        binaryPath: secretToolBin,
        platform,
        ...(options.runner !== undefined ? { runner: options.runner } : {}),
      });
    }
    return new FailClosedUnavailableVault(
      'Linux secret-tool (libsecret-tools) not found; install libsecret-tools and unlock a Secret Service keyring (e.g. gnome-keyring). Refusing plaintext fallback.',
    );
  }

  if (platform === 'win32') {
    const pwshBin = resolveBinary(['pwsh.exe', 'powershell.exe', 'pwsh', 'powershell']);
    if (pwshBin) {
      return new WindowsCredentialManagerVault({
        binaryPath: pwshBin,
        platform,
        ...(options.runner !== undefined ? { runner: options.runner } : {}),
      });
    }
    return new FailClosedUnavailableVault(
      'Windows PowerShell not found for Windows Credential Manager access; refusing plaintext fallback.',
    );
  }

  return new FailClosedUnavailableVault(
    `OS keychain adapter for "${platform}" is not yet configured; refusing plaintext fallback`,
  );
}
