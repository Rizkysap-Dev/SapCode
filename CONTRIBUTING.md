# Contributing to SapCode

Thank you for contributing to **SapCode**! We welcome bug fixes, documentation improvements, official-protocol adapters, tests, and UX polish.

## License & Developer Certificate of Origin (DCO)

SapCode is licensed under the **Apache License 2.0** (see [LICENSE](./LICENSE)). Every commit must include a Developer Certificate of Origin sign-off (`git commit -s`):

```text
Signed-off-by: Your Name <you@example.com>
```

By signing off, you certify that you have the right to submit the work under the Apache-2.0 license (see [developercertificate.org](https://developercertificate.org/)).

Note that the Apache-2.0 license does not grant trademark rights to the SapCode name or logos; see [TRADEMARK.md](./TRADEMARK.md) for brand guidelines on forks and derivative builds.

## Local Development Setup

Prerequisites:
- **Node.js** `>= 22.16.0`
- **pnpm** `12.16.1`
- **Rust toolchain** (`rustc` / `cargo` for `native/pty-host`)

```bash
git clone https://github.com/Rizkysap-Dev/SapCode.git
cd SapCode
pnpm install
pnpm check
pnpm start:desktop
```

## Engineering Standards

- **Strict TypeScript:** All TypeScript code compiles with `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, and `verbatimModuleSyntax: true`. Do not use `any` across domain or IPC boundaries.
- **Module Boundaries:** `packages/*` must never import `electron`; `packages/contracts` must remain runtime-I/O-free; enforce boundaries with `pnpm check:boundaries`.
- **Official Integrations Only:** External AI agents and providers must use official CLIs, SDKs, or protocols (ACP, JSON-RPC, official MCP SDK). Never add credential scraping, unauthorized OAuth token harvesting, or closed binary wrappers.
- **Credential Hygiene:** Never commit secrets, `.env` files, or raw tokens. Always route API credentials through OS Keychain vault references (`vault:<key>`).
- **Tests & Verification:** Add deterministic unit or integration tests for every behavioral change and run the verification suite before opening a PR:

```bash
pnpm check
pnpm check:release
pnpm --filter @sapcode/desktop smoke
pnpm test:e2e
```
