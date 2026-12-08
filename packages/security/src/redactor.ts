const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  /([A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD)\s*=\s*)([^\s"';]+|"[^"]*"|'[^']*')/gi,
];

const SENSITIVE_KEY_PATTERN = /(api[-_]?key|secret|token|password|private[-_]?key|authorization)/i;

export function redactSecrets(input: string): string {
  let out = input;
  for (let i = 0; i < SECRET_PATTERNS.length; i++) {
    const pattern = SECRET_PATTERNS[i];
    if (!pattern) continue;
    if (i === SECRET_PATTERNS.length - 1) {
      out = out.replace(pattern, '$1[REDACTED]');
    } else if (i === 5) {
      out = out.replace(pattern, 'Bearer [REDACTED]');
    } else {
      out = out.replace(pattern, '[REDACTED]');
    }
  }
  return out;
}

export function redactUnknown(value: unknown, depth = 0): unknown {
  if (depth > 16) return '[MAX_DEPTH]';
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map((item) => redactUnknown(item, depth + 1));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key) && typeof val === 'string' && val.length > 0) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactUnknown(val, depth + 1);
      }
    }
    return out;
  }
  return value;
}
