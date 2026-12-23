<p align="center">
  <img src="./docs/assets/sapcode-icon.png" width="96" height="96" alt="SapCode icon" />
</p>

<h1 align="center">SapCode</h1>

<p align="center">
  <strong>Your agents. Your code. Your workspace.</strong><br />
  Independent, open-source (<code>Apache-2.0</code>), local-first, agent- and provider-agnostic AI Software Engineering Platform.
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="Apache-2.0 License" /></a>
  <a href="https://github.com/Rizkysap-Dev/SapCode/actions/workflows/ci.yml"><img src="https://github.com/Rizkysap-Dev/SapCode/actions/workflows/ci.yml/badge.svg" alt="CI Status" /></a>
  <img src="https://img.shields.io/badge/version-v0.2.0-111111.svg" alt="Version v0.2.0" />
  <img src="https://img.shields.io/badge/node-%3E%3D22.16-339933.svg" alt="Node >= 22.16" />
  <img src="https://img.shields.io/badge/rust-pty--host-DEA584.svg" alt="Rust PTY Host" />
</p>

---

**SapCode** unifies multiple AI coding agents, subscription CLIs, and direct API providers inside a hardened, local-first desktop IDE powered by a detached Core daemon, SQLite v8 worker storage, isolated Git worktrees, OS kernel sandboxing, and a native Rust PTY host.

No mandatory accounts. No vendor lock-in. **Zero default telemetry.**

## Key Capabilities

| Capability | What SapCode Gives You |
| :--- | :--- |
| **Multi-Runtime & Subscription Accounts** | 8 built-in runtimes (`antigravity`, `codex`, `claude`, `cursor`, `gemini`, `opencode`, `kiro`, `copilot`), custom **ACP** CLI providers, native HTTP providers (**OpenAI**, **Anthropic**, **Ollama**, **vLLM**, **LM Studio**), **Multi-Account CLI Profiles**, live quota windows, and model discovery. |
| **Smart AI Auto-Failover** | Ordered fallback chains across providers, models, and accounts with automatic cooldowns, rate-limit/quota detection (`429` / `503` / `529`), seamless auto-continue or confirm-first switching, and inline timeline switch pills. |
| **Cross-Provider Sub-Agents** | Spawn specialist sub-agents (`spawn_subagent` tool or chat drawer) across **different** runtimes with parent policy-ceiling guards, depth limits, and optional isolated Git worktrees. |
| **Multi-Agent Compare Arena** | Run one prompt across 2 runtimes simultaneously in isolated Git worktrees, inspect live status & side-by-side diffs, and click **Apply Winner** with automatic hidden-ref checkpointing. |
| **Daily Driver & `sapcode.json`** | Visual `sapcode.json` editor (copy files, setup commands, quick scripts), 1-click script pills launched into the Rust PTY dock, auto-generated thread titles, pin/filter, `@file` autocomplete, vision attachments, mid-turn steering, turn rewind, session fork, CodeMirror 6, and localhost preview sandbox. |
| **Git Workbench & GitHub Context** | Branch switcher, commit log, hunk staging/reverting, smart commit messages, PR draft workbench, and GitHub Issues/PRs importer via `gh`. |
| **Scoped Memory & Workflows DAG** | FTS5-indexed project memory with stale-source detection, cross-agent handoff, deterministic DAG workflows with approvals, and remote node pairing with SHA-256 revocable tokens. |
| **Global Usage & Quota Dashboard** | Per-runtime and per-project SQLite token/turn/latency tracking alongside live subscription CLI quota windows. |
| **Obsidian & Porcelain UI** | Calm monochrome dark (**Obsidian**) and light (**Porcelain**) themes with crisp hairline dividers, bespoke agent marks, and zero clutter. |

## Screenshots

### Main Workspace (Obsidian Graphite Dark) — Sub-Agent, 429 Auto-Failover, Syntax Diff & Rust PTY
![SapCode Workspace with Cross-Provider Sub-Agent and Live Auto-Failover](./docs/assets/workspace-subagent-failover.png)

### Main Workspace (Sunlit Porcelain Light)
![SapCode Main Workspace in Sunlit Porcelain Light Mode](./docs/assets/workspace-light.png)

### CodeMirror 6 Editor, Explorer & Live Web Preview
![SapCode CodeMirror 6 Code Editor, Explorer and Live Web Preview](./docs/assets/editor-preview.png)

### Multi-Agent Compare Arena (Isolated Worktrees)
![SapCode Multi-Agent Compare Arena](./docs/assets/compare-arena.png)

### Visual Workflows DAG Studio
![SapCode Visual Workflows DAG Studio](./docs/assets/workflows-dag.png)

### Scoped Memory & Context Center
![SapCode Scoped Memory and Context Center](./docs/assets/memory-center.png)

### Global Usage & Quota Dashboard (Porcelain Light)
![SapCode Global Usage and Quota Dashboard in Light Porcelain Theme](./docs/assets/usage-dashboard-light.png)

## Quick Start

### Prerequisites

- **Node.js** `>= 22.16.0`
- **pnpm** `12.16.1`
- **Rust toolchain** (`rustc` / `cargo`, used to build `native/pty-host`)

### Install, Run & Verify

```bash
git clone https://github.com/Rizkysap-Dev/SapCode.git
cd SapCode
pnpm install
pnpm check
pnpm check:release
pnpm start:desktop
```

Additional test suites:

```bash
pnpm --filter @sapcode/desktop smoke   # Electron + detached Core smoke check
pnpm test:e2e                          # Full Electron CDP E2E test suite
```

## Cross-Platform Packaging

Every platform bundle ships with the standalone **Core daemon runtime** and native **Rust `sapcode-pty-host` binary** — end users do not need Node.js or Rust installed.

```bash
pnpm package:mac       # macOS: SapCode.app + SapCode-0.2.0-<arch>.dmg + SHA256SUMS.txt
pnpm package:linux     # Linux: SapCode-0.2.0-linux-<arch>.tar.gz + .desktop + SHA256SUMS.txt
pnpm package:win       # Windows: SapCode-0.2.0-win-<arch>.zip + SHA256SUMS.txt
pnpm smoke:packaged    # Launches the packaged binary with external node stripped from PATH
```

- **macOS Signing & Notarization:** By default `pnpm package:mac` applies ad-hoc signing for local builds. For public distribution, set `APPLE_SIGNING_IDENTITY` (plus `APPLE_KEYCHAIN_PROFILE` or `APPLE_ID` / `APPLE_APP_PASSWORD` / `APPLE_TEAM_ID`) to sign with hardened runtime entitlements (`apps/desktop/assets/entitlements.mac.plist`), notarize via `xcrun notarytool`, and staple the ticket.
- **Automated Releases:** Pushing a version tag (`v*`) triggers [`.github/workflows/release.yml`](./.github/workflows/release.yml), building, smoke-testing, checksumming, and publishing macOS, Linux, and Windows release artifacts.

## Architecture

```text
sapcode/
├── apps/
│   └── desktop/          # Hardened Electron shell (React 19, CodeMirror 6, xterm.js)
├── packages/
│   ├── contracts/        # Versioned Zod RPC, Event v1, Workflow, Node & Policy schemas (zero I/O)
│   ├── security/         # Deny-precedence policy, Seatbelt/bwrap sandbox, redaction, OS keychain vaults
│   ├── storage/          # node:sqlite worker thread, WAL, FTS5, outbox, schema v1–v8 snapshots/rollback
│   ├── git/              # Worktree lifecycle, hidden-ref checkpoints, repo status, diff & hunk ops
│   ├── agent-core/       # Adapter contracts, capability probing, registry & ReplayFixtureAdapter
│   ├── agent-adapters/   # Official-protocol adapters (Codex App Server, Claude CLI, ACP, Native HTTP)
│   └── core/             # Detached Fastify + WS daemon, Orchestrator, Sub-Agents, Failover, Workflows
├── native/
│   └── pty-host/         # Thin Rust binary (portable-pty, snapshot ring buffer, kill_tree)
└── docs/
    └── OPERATIONS_AND_RECOVERY.md
```

## Security, Privacy & Honest Isolation

- **Local Auth & IPC:** Binds strictly to `127.0.0.1` or `0600` Unix Domain Sockets with per-launch Bearer tokens, `Origin` validation, and single-use WebSocket tickets.
- **Keychain-Only Credentials:** Raw API keys stay in the host OS keychain (`vault:<key>` references); SapCode fails closed (`VAULT_UNAVAILABLE`) rather than storing secrets in plaintext.
- **Honest Isolation Grading:** Every session clearly labels whether execution is `os_sandboxed` (Seatbelt / `bubblewrap`+Landlock), `protocol_gated` (structured protocol approval gating), or `unconfined`.
- **Zero Default Telemetry:** Telemetry and crash reporting default strictly to `false`. Diagnostics exported via **Settings & Vault -> Diagnostics** are recursively redacted.

See [SECURITY.md](./SECURITY.md) for vulnerability reporting and [docs/OPERATIONS_AND_RECOVERY.md](./docs/OPERATIONS_AND_RECOVERY.md) for SQLite backup/rollback recovery.

## Roadmap toward `v1.0`

- Extended real-world protocol testing across long-running **Antigravity**, **Codex**, and **Claude Code** CLI sessions
- Signed & notarized public release binaries (macOS Developer ID, Windows Authenticode, Linux AppImage/`.deb`)
- Opt-in auto-updater with cryptographic release verification
- Plugin & custom tool marketplace SDK

## Contributing & License

Contributions are welcome! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md). All commits require DCO sign-off (`git commit -s`).

Licensed under the [Apache License 2.0](./LICENSE). See [NOTICE](./NOTICE) and [TRADEMARK.md](./TRADEMARK.md) for attribution and brand guidelines.
