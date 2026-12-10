# SapCode

**Your agents. Your code. Your workspace.**

SapCode is an independent, fully open-source (`Apache-2.0`), local-first, agent- and provider-agnostic AI Software Engineering Platform.

> **Current Status:** `v0.1.0` Milestone — Full local-first runtime (Headless Core daemon, SQLite v8 worker storage, Git/Worktree isolation, Agent Adapters, Parallel Multi-Agent Orchestrator, MCP/Skills/OS Kernel Sandbox, Connected Node Pairing, Deterministic Workflow Engine, Redacted Diagnostics & Zero-Default Telemetry, Rust PTY Host, and hardened Electron Desktop shell).

## Architecture Overview

- **Headless Core (`packages/core`):** Detached Node.js + Strict TypeScript daemon (`Fastify` + WebSocket) owning project/session/event state, authenticated local IPC (`0600` UDS / `127.0.0.1` + Bearer + `Origin` + WS tickets), remote node pairing & SHA-256 revocable tokens, `WorkflowEngine` (quality gates, bounded retries, cron triggers, approvals), MCP & `SKILL.md` managers, multi-agent DAG orchestrator, and redacted diagnostics.
- **Durable Storage (`packages/storage`):** Built-in `node:sqlite` running in a dedicated `worker_threads` worker (`WAL`), FTS5 memory indexing, transactional outbox commits, schema v1–v8 forward-version guards, and automatic pre-migration snapshots/rollback.
- **Security & Contracts (`packages/contracts`, `packages/security`):** Zod runtime schemas, multi-scope deny-precedence policy engine, parent-ceiling delegation guards, canonical path containment, secret redaction, OS-level kernel sandboxing (macOS Seatbelt / Linux `bwrap`), and fail-closed OS keychain/vault interfaces.
- **Agent Runtimes & Git (`packages/agent-core`, `packages/agent-adapters`, `packages/git`):** Official-protocol adapters (Codex App Server, Claude Code CLI `stream-json`, Gemini CLI / OpenCode ACP), live capability probing, worktree isolation, and hidden-ref checkpoints.
- **Thin Rust PTY Host (`native/pty-host`):** Lightweight Rust binary (`portable-pty`) owning OS pseudo-terminals, bounded UTF-8 snapshot rings, and process-group tree termination.
- **Desktop Shell (`apps/desktop`):** Hardened thin Electron UI (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`) with React 19, CodeMirror 6, Context/Memory/Agents/Workflows/MCP/Skills/Nodes/System panels, and interactive PTY terminal.

## Prerequisites & Verification

- Node.js `>= 22.16.0` (verified on `v22.23.4`)
- `pnpm` (`12.16.1`)
- Rust toolchain (`rustc` / `cargo` `1.100.1` for `native/pty-host`)

```bash
pnpm install
pnpm check
pnpm check:release
pnpm --filter @sapcode/desktop smoke
pnpm test:e2e
pnpm package:mac
pnpm smoke:packaged
```

On macOS, `pnpm package:mac` produces `apps/desktop/release/SapCode.app`, `apps/desktop/release/SapCode-0.1.0-<arch>.dmg`, and `SHA256SUMS.txt` with standalone bundled Core daemon and native Rust PTY host.

See [docs/OPERATIONS_AND_RECOVERY.md](./docs/OPERATIONS_AND_RECOVERY.md) for installation, SQLite migration rollback/recovery, redacted diagnostics export, and opt-in telemetry guarantees.

## License

Licensed under the [Apache License 2.0](./LICENSE). See [NOTICE](./NOTICE), [TRADEMARK.md](./TRADEMARK.md), [SECURITY.md](./SECURITY.md), [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md), and [CONTRIBUTING.md](./CONTRIBUTING.md).
