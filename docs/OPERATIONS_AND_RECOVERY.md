# SapCode Operations, Migration Safety & Disaster Recovery (`v0.2.0`)

This document describes installation, verification, SQLite schema migration safety, diagnostics export, telemetry privacy guarantees, and clean uninstallation for **SapCode**.

---

## 1. Fresh Install & Full Local Verification

Prerequisites:
- **Node.js:** `>= 22.16.0`
- **pnpm:** `12.16.1`
- **Rust Toolchain:** `rustc` / `cargo` (required for `native/pty-host`)

```bash
pnpm install
pnpm check
pnpm check:release
pnpm --filter @sapcode/desktop smoke
pnpm package:mac
pnpm package:linux
pnpm package:win
pnpm smoke:packaged
```

- `pnpm check` validates repo boundaries, `oxlint --deny-warnings`, Strict TypeScript builds & `tsc --noEmit` across all workspace packages/apps, Rust unit tests + release binary build, and all Vitest suites.
- `pnpm check:release` validates public governance notices, `Apache-2.0` package metadata and workspace version consistency, compiled workspace artifacts, and computes SHA-256 digests for key release outputs.
- `pnpm --filter @sapcode/desktop smoke` launches the Electron shell, verifies Core daemon detachment across Electron exit, and validates health, projects, agents, context, FTS5 memory, custom agents, OS sandboxing, node pairing/revocation, deterministic workflows, and redacted system diagnostics.
- `pnpm package:mac` builds a standalone macOS application bundle (`apps/desktop/release/SapCode.app`), compressed installer image (`apps/desktop/release/SapCode-0.2.0-<arch>.dmg`), and `apps/desktop/release/SHA256SUMS.txt` containing the bundled `core-runtime` and native `sapcode-pty-host` binary. By default builds are ad-hoc signed for local distribution; set `APPLE_SIGNING_IDENTITY` (plus `APPLE_KEYCHAIN_PROFILE` or `APPLE_ID` / `APPLE_APP_PASSWORD` / `APPLE_TEAM_ID`) for hardened-runtime Developer ID signing, notarization, and ticket stapling using `apps/desktop/assets/entitlements.mac.plist`.
- `pnpm package:linux` builds a standalone Linux bundle (`apps/desktop/release/SapCode-0.2.0-linux-<arch>.tar.gz`) with a `.desktop` launcher entry and `SHA256SUMS.txt`.
- `pnpm package:win` builds a standalone Windows archive (`apps/desktop/release/SapCode-0.2.0-win-<arch>.zip`) with optional Authenticode signing via `WIN_SIGNTOOL_CMD`, `WIN_CSC_FILE`, and `WIN_CSC_PASSWORD`, plus `SHA256SUMS.txt`.
- `pnpm smoke:packaged` launches the platform's packaged executable directly (with system `node` stripped from `PATH`) to verify standalone Electron-as-Node daemon spawning, bundled `sapcode-pty-host` execution, SQLite schema v8, and redacted diagnostics.

---

## 2. Clean Uninstallation

SapCode runs purely locally without background OS service installers or hidden telemetry agents:
1. Terminate any running `sapcode-core` daemon or desktop instance via the Desktop UI or `POST /v1/emergency-stop`.
2. Remove local runtime state stored under your chosen `--db` directory / platform app data directory (e.g., `core.sqlite*` and `<dbPath>.snapshots/`).
3. Remove the repository or built application bundle.

---

## 3. SQLite Schema Migrations & Rollback Safety

SapCode stores local state in `node:sqlite` (`WAL` mode) inside an isolated worker thread (`packages/storage`), currently spanning schema versions **`1` through `8`**:
- `001_foundation` (`projects`, `sessions`, `events`, `outbox_jobs`, `approvals`, `audit_events`)
- `002_project_context` (`project_context_entries`)
- `003_memory_fts` (`memory_entries`, FTS5 `memory_entries_fts`, `session_handoffs`)
- `004_custom_agents_and_orchestration` (`custom_agents`, `orchestration_runs`, `orchestration_tasks`)
- `005_extensions` (`mcp_servers`, `skills_registry`)
- `006_paired_nodes` (`paired_nodes`, storing `token_sha256` hashes only)
- `007_workflows` (`workflow_definitions`, `workflow_runs`, `workflow_step_runs`)
- `008_system_settings` (`system_settings`)

### Built-In Protections
1. **Forward-Version Guard (`SchemaVersionTooNewError`):** Opening a database created by a newer SapCode release fails closed (`SCHEMA_VERSION_TOO_NEW`) rather than silently corrupting or downgrading tables.
2. **Pre-Migration Snapshots:** Before applying pending migrations, SapCode copies `.sqlite`, `-wal`, and `-shm` files into `<dbPath>.snapshots/pre-v<N>-<timestamp>/`.
3. **Automatic Transactional Rollback:** Each migration runs inside `BEGIN IMMEDIATE` / `COMMIT`. On any error, SQLite rolls back the transaction and `applyMigrations()` restores the pre-migration snapshot via `restoreDatabaseSnapshot()`.

### Manual Recovery from Snapshot
If you ever need to revert manually after closing all SapCode processes:
1. Stop `sapcode-core` completely.
2. Inspect `<dbPath>.snapshots/pre-v<N>-<timestamp>/`.
3. Remove the current `<dbPath>`, `<dbPath>-wal`, and `<dbPath>-shm`.
4. Copy the snapshot backup files back to `<dbPath>` (and `-wal` / `-shm` if present in the snapshot folder).

---

## 4. Redacted Diagnostics & Zero-Default Telemetry

- **Zero Default Telemetry (`GOV-01`):** Telemetry (`enabled`) and crash reporting (`crashReports`) default strictly to `false` in `system_settings`. Turning `enabled` off automatically forces `crashReports: false`.
  - Endpoints: `GET /v1/system/telemetry` and `PATCH /v1/system/telemetry` (owner-only).
  - UI: Desktop **Settings & Vault -> Privacy & Telemetry** and **Diagnostics**.
- **Redacted Diagnostics Bundle (`DIST-01`):**
  - Endpoint: `GET /v1/system/diagnostics` (owner-only; paired companion nodes receive `403 OWNER_ONLY`).
  - Always passes through recursive secret redaction (`redactUnknown`) and explicitly marks `redacted: true`. Raw bearer tokens, node tokens, and provider keys are never included.

---

## 5. Governance & Security Policies

- Licensed under [Apache License 2.0](../LICENSE). See [NOTICE](../NOTICE), [TRADEMARK.md](../TRADEMARK.md), [SECURITY.md](../SECURITY.md), [CONTRIBUTING.md](../CONTRIBUTING.md), and [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md).
- All commits require DCO sign-off (`git commit -s`).
