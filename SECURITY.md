# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `0.2.x` | Yes       |
| `< 0.2` | No        |

## Reporting a Vulnerability

Please report security issues **privately** before disclosing them publicly. Do **not** open public GitHub issues for exploitable vulnerabilities, credential leaks, or sandbox escapes.

- **Preferred:** Open a private advisory via [GitHub Security Advisories](https://github.com/Rizkysap-Dev/SapCode/security/advisories/new).
- Include reproduction steps, affected SapCode version, OS/runtime details, and redacted logs only. Never send raw API keys or personal tokens.
- Maintainers aim to acknowledge private reports within **72 hours** and coordinate remediation before public disclosure.

## Security Model & Honest Guarantees

SapCode is designed around **explicit trust boundaries**:

1. **Headless Local API & IPC:** Local endpoints bind strictly to `127.0.0.1` or `0600` Unix Domain Sockets, require per-launch cryptographic Bearer tokens, validate `Origin` headers, and mint single-use tickets for WebSocket upgrades.
2. **Path & Git Safety:** File writes are canonicalized (`realpath`) and confined to approved workspace roots, blocking symlink escapes and `.git` metadata tampering.
3. **Credential Hygiene:** Secrets are stored via OS Keychain / encrypted vault adapters. SapCode fails closed (`VAULT_UNAVAILABLE`) rather than silently falling back to plaintext files, and redacts secret patterns from events and logs.
4. **Honest Isolation Grading:** SapCode distinguishes between:
   - `os_sandboxed`: OS kernel confinement (`sandbox-exec` / `bubblewrap`+Landlock / AppContainer) active around child execution.
   - `protocol_gated`: Tool approvals gated via official structured agent protocol without full OS kernel confinement.
   - `unconfined`: Direct shell/CLI execution with OS-user privileges.
5. **Privacy by Default:** Core execution works locally with zero mandatory accounts and **zero default telemetry**.
