import { execFileSync } from 'node:child_process';

export class VaultUnavailableError extends Error {
  readonly code = 'VAULT_UNAVAILABLE' as const;

  constructor(message: string) {
    super(message);
    this.name = 'VaultUnavailableError';
  }
}

export interface CredentialVault {
  readonly backendName: string;
  setSecret(accountRef: string, secretValue: string): Promise<void>;
  getSecret(accountRef: string): Promise<string | null>;
  deleteSecret(accountRef: string): Promise<boolean>;
}

const KEYCHAIN_SERVICE = 'dev.sapcode.vault';

/**
 * macOS Keychain vault using `/usr/bin/security` via `execFileSync` (no shell interpolation).
 * Never falls back to plaintext files on failure.
 */
export class MacOsKeychainVault implements CredentialVault {
  readonly backendName = 'macos-keychain';

  async setSecret(accountRef: string, secretValue: string): Promise<void> {
    if (process.platform !== 'darwin') {
      throw new VaultUnavailableError('macOS Keychain is only available on darwin');
    }
    execFileSync(
      '/usr/bin/security',
      ['add-generic-password', '-U', '-a', accountRef, '-s', KEYCHAIN_SERVICE, '-w', secretValue],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
  }

  async getSecret(accountRef: string): Promise<string | null> {
    if (process.platform !== 'darwin') {
      throw new VaultUnavailableError('macOS Keychain is only available on darwin');
    }
    try {
      const value = execFileSync(
        '/usr/bin/security',
        ['find-generic-password', '-a', accountRef, '-s', KEYCHAIN_SERVICE, '-w'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
      return value.replace(/\r?\n$/, '');
    } catch {
      return null;
    }
  }

  async deleteSecret(accountRef: string): Promise<boolean> {
    if (process.platform !== 'darwin') {
      throw new VaultUnavailableError('macOS Keychain is only available on darwin');
    }
    try {
      execFileSync(
        '/usr/bin/security',
        ['delete-generic-password', '-a', accountRef, '-s', KEYCHAIN_SERVICE],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      return true;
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
  readonly #reason: string;

  constructor(reason = 'No OS keychain or encrypted credential vault configured for this platform') {
    this.#reason = reason;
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

export function createDefaultVault(platform: NodeJS.Platform = process.platform): CredentialVault {
  if (platform === 'darwin') {
    return new MacOsKeychainVault();
  }
  return new FailClosedUnavailableVault(
    `OS keychain adapter for "${platform}" is not yet configured; refusing plaintext fallback`,
  );
}
