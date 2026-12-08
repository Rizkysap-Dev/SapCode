import crypto from 'node:crypto';

export function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader) return false;
  const expected = `Bearer ${expectedToken}`;
  const a = Buffer.from(authHeader);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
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
}

export class WsTicketManager {
  readonly #tickets = new Map<string, TicketEntry>();
  readonly #ttlMs: number;

  constructor(ttlMs = 30_000) {
    this.#ttlMs = ttlMs;
  }

  issue(nowMs = Date.now()): { readonly ticket: string; readonly expiresAt: string } {
    this.#pruneExpired(nowMs);
    const ticket = crypto.randomBytes(24).toString('hex');
    const expiresAtMs = nowMs + this.#ttlMs;
    this.#tickets.set(ticket, { expiresAtMs });
    return {
      ticket,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  consume(ticket: string | undefined, nowMs = Date.now()): boolean {
    if (!ticket) return false;
    const entry = this.#tickets.get(ticket);
    this.#tickets.delete(ticket);
    if (!entry) return false;
    return entry.expiresAtMs > nowMs;
  }

  #pruneExpired(nowMs: number): void {
    for (const [k, v] of this.#tickets.entries()) {
      if (v.expiresAtMs <= nowMs) {
        this.#tickets.delete(k);
      }
    }
  }
}
