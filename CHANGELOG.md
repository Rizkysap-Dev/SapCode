# Changelog

All notable changes to **SapCode** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.1] — 2026-12-23

### Changed
- **SapCode v4.1 Master Suite UI/UX Redesign:** Complete visual and structural overhaul across all renderer views with **Obsidian Graphite Dark** and **Sunlit Porcelain Light** themes, inset rounded workspace stage, monochrome primary CTAs, Cobalt precision cues, and refreshed provider marks.
- **IDE Split & Compact Rail:** Full-stage 3-column IDE split (`Explorer + CodeMirror 6 + Live Preview`), `48px` compact icon rail when sidebar is collapsed, and editor breadcrumb bar (`.ed-crumb`).
- **Workflows DAG Live Run Trace Strip:** Added `.wf-trace-strip` below the DAG canvas displaying live step output/error or preflight fallback from `latestRunForSelected`.
- **Scoped Memory Split & Token Budget:** Added 4,000-token context budget bar (`.mem-budget-v4`) and 2-column list/detail inspector (`.mem-split-v4`).
- **Extensions Hub Runtime Matrix:** Upgraded built-in runtimes view to a 3-column hairline matrix (`.rt-grid-v4`).
- **Showcase Assets & Docs:** Refreshed `docs/assets/` screenshots (including new `memory-center.png`) and updated `README.md`.

## [0.2.0] — 2026-12-23

### Added
- **Multi-Runtime & Subscription Accounts:** 8 built-in runtimes (`antigravity`, `codex`, `claude`, `cursor`, `gemini`, `opencode`, `kiro`, `copilot`), custom ACP CLI providers, native HTTP providers (OpenAI-compatible, Anthropic, Ollama, vLLM, LM Studio), **Multi-Account CLI Subscription Profiles**, live quota inspection, live model discovery, and CLI session importer.
- **Smart AI Auto-Failover:** Configurable fallback chains across providers, models, and accounts with automatic cooldowns, rate-limit/quota detection (`429` / `503` / `529`), seamless auto-continue or confirm-first modes, composer status indicator, and inline timeline switch pills.
- **Cross-Provider In-Thread Sub-Agents:** 4 specialist presets, native `spawn_subagent` tool bridge, parent policy-ceiling and depth guards, isolated worktree execution option, and live sub-agent drawer & result strip in chat.
- **Multi-Agent Compare Arena:** Parallel 2-runtime runs in isolated Git worktrees with live status polling, side-by-side diff inspection, and safe `Apply Winner` with automatic hidden-ref checkpointing.
- **Workspace & Daily Driver Workflows:** Visual `sapcode.json` editor (worktree copy files, setup commands, quick scripts), header script launch pills directly into the Rust PTY dock, auto-generated thread titles, thread pinning & filtering, `@file` autocomplete, vision image paste/attach, mid-turn steering, turn checkpoint rewind, session fork, tool file jump into CodeMirror 6, and localhost web preview sandbox.
- **Git Workbench & GitHub Integration:** Branch switcher, commit log, hunk staging/reverting, smart commit message generation, PR draft workbench, and GitHub Issues/PRs context importer (`gh` CLI).
- **Global Usage & Quota Dashboard:** Aggregated SQLite session/turn/input/output token metrics and average latency broken down by runtime and project, plus live subscription quota windows.
- **Flagship Design System:** Obsidian (dark) and Porcelain (light) monochrome themes, bespoke agent marks, 1024px macOS icon, hairline layout polish, and zero-gradient clarity.
- **Cross-Platform Release Automation:** Standalone packagers for macOS (`.app`/`.dmg` with Developer ID hardened-runtime signing & notarization support), Linux (`.tar.gz` + `.desktop`), and Windows (`.zip` + optional `signtool`), unified cross-platform packaged smoke test, and tag-driven GitHub Actions Release workflow.

### Fixed
- **Active Orchestration Polling:** `SwarmBotsView` now polls active `queued` and `running` Swarm/Compare Arena runs every 400ms and safely resolves runtime selections against registered agents.
- **Assistant Usage Normalization:** `SessionRunner` now normalizes `message.completed` payloads with `role: 'assistant'` and `runtimeId`, and `/v1/usage/summary` attributes turns and token metrics accurately per runtime (including across mid-session Auto-Failover switches).

## [0.1.0] — 2026-12-09

### Added
- Initial local-first foundation: detached `Fastify` + WebSocket Core daemon (`packages/core`), SQLite v1–v8 worker storage with WAL/FTS5/snapshots (`packages/storage`), Zod contracts (`packages/contracts`), OS keychain vaults & Seatbelt/`bwrap` sandboxing (`packages/security`), Git worktree & hidden-ref checkpointing (`packages/git`), official-protocol agent adapters (`packages/agent-core`, `packages/agent-adapters`), thin Rust PTY host (`native/pty-host`), Electron desktop shell (`apps/desktop`), and core Apache-2.0 governance documentation.
