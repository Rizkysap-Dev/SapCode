# SapCode — Public Contributor & Agent Instructions

> **Status:** `v0.2.0` Local-First Platform (Core contracts, security & OS sandbox, SQLite v8 worker storage, Git/Worktree isolation, 8 built-in runtimes + Custom ACP + Native HTTP providers, Multi-Account CLI profiles, Smart AI Auto-Failover, Cross-Provider Sub-Agents, Compare Arena, `sapcode.json` visual config, Usage & Quota Dashboard, detached Fastify+WS daemon, MCP/Skills, remote node pairing, deterministic workflow engine, redacted diagnostics, Rust PTY host, cross-platform packaging, and Obsidian & Porcelain Electron shell).

## 1. Project Overview

**SapCode** is an independent, fully open-source (`Apache-2.0`), local-first, agent-agnostic AI Software Engineering Platform.

- **Tagline:** *Your agents. Your code. Your workspace.*
- **Core Principles:** Open-source, user-owned, local-first, self-hostable, cloud-optional, agent/provider-agnostic, secure by default, zero default telemetry.

## 2. Repository Structure

```text
sapcode/
├── apps/
│   └── desktop/          # Thin Electron shell (Strict TS main, preload, React + CodeMirror 6 renderer)
├── packages/
│   ├── contracts/        # Versioned Zod RPC, Event v1, Workflow, Node, System & Policy schemas (zero I/O)
│   ├── security/         # Policy precedence, OS sandbox wrappers, path containment, secret redaction, vault
│   ├── storage/          # node:sqlite worker thread, WAL, FTS5, outbox, schema v1-v8 snapshot/rollback
│   ├── git/              # Worktree lifecycle, hidden-ref checkpoints, repo status & diff
│   ├── agent-core/       # Adapter contracts, capability probing, adapter registry, ReplayFixtureAdapter
│   ├── agent-adapters/   # Official protocol adapters (Codex, Claude Code, ACP)
│   └── core/             # Detached Fastify + WS daemon, Orchestrator, WorkflowEngine, MCP/Skills, Node auth
├── native/
│   └── pty-host/         # Thin Rust binary (portable-pty, snapshot ring buffer, kill_tree)
├── docs/
│   └── OPERATIONS_AND_RECOVERY.md
└── scripts/
    ├── check-boundaries.mjs
    └── verify-release-readiness.mjs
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
pnpm check:release
pnpm --filter @sapcode/desktop smoke
pnpm test:e2e
pnpm package:mac     # macOS .app + .dmg
pnpm package:linux   # Linux .tar.gz + .desktop
pnpm package:win     # Windows .zip
pnpm smoke:packaged
# Or run all static + TS + Rust checks together:
pnpm check
```

## 5. Security & Contribution Guidelines

- **Official Integrations Only:** External AI agents and providers must use official CLIs, SDKs, or protocols (ACP, JSON-RPC, official MCP SDK).
- **Credential Hygiene:** Never commit secrets or `.env` files, and never log raw tokens.
- **DCO Sign-off:** All commits must carry `Signed-off-by` (`git commit -s`). Do not commit or push without review/approval per repository governance.
