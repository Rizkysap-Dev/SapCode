# SapCode — Public Contributor & Agent Instructions

> **Status:** Phase 01 (Foundation). Core contracts, security, SQLite worker storage, headless daemon, Rust PTY host, and Electron shell baseline.

## 1. Project Overview

**SapCode** is an independent, fully open-source (`Apache-2.0`), local-first, agent-agnostic AI Software Engineering Platform.

- **Tagline:** *Your agents. Your code. Your workspace.*
- **Core Principles:** Open-source, user-owned, local-first, self-hostable, cloud-optional, agent/provider-agnostic, secure by default, zero default telemetry.

## 2. Repository Structure (Phase 01 Foundation)

```text
sapcode/
├── apps/
│   └── desktop/          # Thin Electron shell (Strict TS main, preload, React + CodeMirror 6 renderer)
├── packages/
│   ├── contracts/        # Versioned Zod RPC, Event v1, Policy & Capability schemas (zero runtime I/O)
│   ├── security/         # Policy precedence, path canonicalization, secret redaction, fail-closed vault
│   ├── storage/          # node:sqlite worker thread, WAL, outbox, pre-migration snapshot/rollback
│   └── core/             # Detached Fastify + WS daemon, local IPC auth, CommandOutputHub
├── native/
│   └── pty-host/         # Thin Rust binary (portable-pty, snapshot ring buffer, kill_tree)
└── scripts/
    └── check-boundaries.mjs
```

## 3. Coding & Engineering Standards

- **Strict TypeScript:** All TypeScript packages compile with `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, and `verbatimModuleSyntax: true`. No `any` escape hatches across domain/IPC boundaries.
- **Clear Module Boundaries:** `packages/*` must never import `electron`; `packages/contracts` must not import I/O or DB APIs. Verified by `pnpm check:boundaries`.
- **Explicit Failure Handling:** Never swallow errors, fake successful outcomes, or fall back silently to plaintext secret storage.
- **Public Independence:** The public repository must remain completely self-contained.

## 4. Development Setup, Build & Testing Commands

```bash
pnpm install
pnpm check:boundaries
pnpm lint
pnpm typecheck
pnpm build
pnpm test
pnpm test:rust
pnpm build:rust
# Or run all static + TS + Rust checks together:
pnpm check
```

## 5. Security & Contribution Guidelines

- **Official Integrations Only:** External AI agents and providers must use official CLIs, SDKs, or protocols (ACP, JSON-RPC, official MCP SDK).
- **Credential Hygiene:** Never commit secrets or `.env` files, and never log raw tokens.
- **DCO Sign-off:** All commits must carry `Signed-off-by` (`git commit -s`). Do not commit or push without review/approval per repository governance.
