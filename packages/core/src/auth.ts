import crypto from 'node:crypto';

export function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader) return false;
  const expected = `Bearer ${expectedToken}`;
  const a = Buffer.from(authHeader);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  if (!authHeader.startsWith('Bearer ')) return null;
  const raw = authHeader.slice('Bearer '.length).trim();
  return raw.length > 0 ? raw : null;
}

export function hashTokenSha256(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function isAllowedOrigin(
  originHeader: string | undefined,
  allowedOrigins: ReadonlySet<string>,
): boolean {
  if (!originHeader) {
    // Non-browser local CLI / Electron main / UDS clients often omit Origin
    return true;
  }
  if (originHeader === 'null' && allowedOrigins.has('file://')) {
    return true;
  }
  return allowedOrigins.has(originHeader);
}

interface TicketEntry {
  readonly expiresAtMs: number;
  readonly principalId: string;
}

export class WsTicketManager {
  readonly #tickets = new Map<string, TicketEntry>();
  readonly #ttlMs: number;

  constructor(ttlMs = 30_000) {
    this.#ttlMs = ttlMs;
  }

  issue(
    nowMs = Date.now(),
    principalId = 'local-owner',
  ): { readonly ticket: string; readonly expiresAt: string } {
    this.#pruneExpired(nowMs);
    const ticket = crypto.randomBytes(24).toString('hex');
    const expiresAtMs = nowMs + this.#ttlMs;
    this.#tickets.set(ticket, { expiresAtMs, principalId });
    return {
      ticket,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  consumeWithPrincipal(
    ticket: string | undefined,
    nowMs = Date.now(),
  ): { readonly valid: true; readonly principalId: string } | { readonly valid: false } {
    if (!ticket) return { valid: false };
    const entry = this.#tickets.get(ticket);
    this.#tickets.delete(ticket);
    if (!entry || entry.expiresAtMs <= nowMs) {
      return { valid: false };
    }
    return { valid: true, principalId: entry.principalId };
  }

  consume(ticket: string | undefined, nowMs = Date.now()): boolean {
    return this.consumeWithPrincipal(ticket, nowMs).valid;
  }

  revokePrincipal(principalId: string): void {
    for (const [k, v] of this.#tickets.entries()) {
      if (v.principalId === principalId) {
        this.#tickets.delete(k);
      }
    }
  }

  #pruneExpired(nowMs: number): void {
    for (const [k, v] of this.#tickets.entries()) {
      if (v.expiresAtMs <= nowMs) {
        this.#tickets.delete(k);
      }
    }
  }
}

interface PairingEntry {
  readonly expiresAtMs: number;
  readonly label?: string;
}

export class PairingTokenManager {
  readonly #tokens = new Map<string, PairingEntry>();

  issue(
    ttlSeconds = 300,
    label?: string,
    nowMs = Date.now(),
  ): { readonly pairingToken: string; readonly expiresAt: string } {
    this.#pruneExpired(nowMs);
    const pairingToken = `pair_${crypto.randomBytes(24).toString('hex')}`;
    const expiresAtMs = nowMs + ttlSeconds * 1_000;
    this.#tokens.set(hashTokenSha256(pairingToken), {
      expiresAtMs,
      ...(label !== undefined ? { label } : {}),
    });
    return {
      pairingToken,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  consume(
    rawToken: string | undefined,
    nowMs = Date.now(),
  ): { readonly ok: true; readonly label?: string } | { readonly ok: false } {
    if (!rawToken) return { ok: false };
    const digest = hashTokenSha256(rawToken);
    const entry = this.#tokens.get(digest);
    this.#tokens.delete(digest);
    if (!entry || entry.expiresAtMs <= nowMs) {
      return { ok: false };
    }
    return {
      ok: true,
      ...(entry.label !== undefined ? { label: entry.label } : {}),
    };
  }

  #pruneExpired(nowMs: number): void {
    for (const [k, v] of this.#tokens.entries()) {
      if (v.expiresAtMs <= nowMs) {
        this.#tokens.delete(k);
      }
    }
  }
}
