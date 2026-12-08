# SapCode

**Your agents. Your code. Your workspace.**

SapCode is an independent, fully open-source (Apache-2.0), local-first, agent- and provider-agnostic AI Software Engineering Platform.

> **Current Status:** Phase 01 Foundation (Headless Core, Security & Storage Primitives, Thin Rust PTY Host, and Electron Thin Shell). External agent adapters and full workspace features follow in Phase 02.

## Architecture Overview

- **Headless Core (`packages/core`):** Detached Node.js + Strict TypeScript daemon (`Fastify` + WebSocket) owning project/session/event state, authenticated local IPC (`0600` UDS / `127.0.0.1` + Bearer + `Origin` + WS tickets), and out-of-band `CommandOutputHub` streaming.
- **Durable Storage (`packages/storage`):** Built-in `node:sqlite` running in a dedicated `worker_threads` worker (`WAL`), transactional outbox commits, forward-version guards, and automatic pre-migration snapshots.
- **Security & Contracts (`packages/contracts`, `packages/security`):** Zod runtime schemas, multi-scope deny-precedence policy engine, canonical path containment, secret redaction, and fail-closed OS keychain/vault interfaces.
- **Thin Rust PTY Host (`native/pty-host`):** Lightweight Rust binary (`portable-pty`) owning OS pseudo-terminals, bounded UTF-8 snapshot rings, and process-group tree termination.
- **Desktop Shell (`apps/desktop`):** Hardened thin Electron UI (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`) with React 19 and CodeMirror 6.

## Prerequisites & Verification

- Node.js `>= 22.16.0` (verified on `v22.23.4`)
- `pnpm` (`12.16.1`)
- Rust toolchain (`rustc` / `cargo` `1.100.1` for `native/pty-host`)

```bash
pnpm install
pnpm check
```

## License

Licensed under the [Apache License 2.0](./LICENSE). See [NOTICE](./NOTICE), [TRADEMARK.md](./TRADEMARK.md), and [CONTRIBUTING.md](./CONTRIBUTING.md).
