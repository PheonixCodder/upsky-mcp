# 0001. Stack, Single-Owner Coordinator & MCP Timeout Shield

**Date**: 2026-11-25
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #2 (Foundation)
**Decision Record**: [rationale.md](./rationale.md)
**Constitutional Invariants**: `CONST-SEC-02`, `CONST-SEC-04`, `CONST-SEC-05`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `package.json`, `tsconfig.json`, `eslint.config.mjs`, `vitest.config.ts`
- `src/platform.ts`, `src/logger.ts`, `src/chrome.ts`, `src/auth-vault.ts`, `src/server.ts`, `src/remote.ts`, `src/core.ts`, `src/playbook.ts`, `src/index.ts`
- `tests/coordinator/owner-and-timeout.test.ts`, `tests/security/logger-and-vault.test.ts`

---

## Summary

Establishes the foundational TypeScript ESM runtime for `upsky-mcp` modeled on `services/flow-mcp`: an isolated Chrome CDP launcher (`127.0.0.1:9334`), a single-owner localhost coordinator (`127.0.0.1:8788` with `X-Upsky-Token`) so multiple AI agent processes share one Chrome session and inventory cache, a 45-second `patient()` timeout shield (`upsky_wait`), and a PII/credential-redacting stderr logger.

---

## Requirements & Acceptance Criteria (EARS)

**User stories**:
- As an **Al Ramlah Travels operator running Antigravity or Claude Code**, I want `upsky-mcp` to coordinate multiple MCP processes over one Chrome session without colliding with `flow-mcp` or timing out on slow portal refreshes.

**Acceptance criteria**:
- **AC-1 (Non-Colliding Isolated Chrome & Home Paths)**: `src/chrome.ts` and `src/server.ts` shall default `HOME_DIR` to `~/.upsky-mcp`, `PROFILE_DIR` to `~/.upsky-mcp/chrome-profile`, `CDP_PORT` to `9334` (`UPSKY_MCP_CDP_PORT`), and `PORT` to `8788` (`UPSKY_MCP_PORT`) so `upsky-mcp` and `flow-mcp` (`9333` / `8787`) coexist with zero conflict (`CONST-SEC-05`).
- **AC-2 (Single-Owner Election & Token-Authenticated `RemoteCore`)**: The first `upsky-mcp` process binding `127.0.0.1:8788` shall write a 24-byte CSPRNG hex token to `~/.upsky-mcp/token` (`mode: 0o600`), reject requests outside `127.0.0.1:<port>` / `localhost:<port>` (`403`) or lacking constant-time matching `x-upsky-token` (`401`), and any subsequent `upsky-mcp` process detecting `/api/health` (`{ name: "upsky-mcp" }`) shall route calls via `RemoteCore` (`CONST-SEC-05`).
- **AC-3 (45s `patient()` Timeout Shield & `upsky_wait`)**: When a wrapped tool exceeds `PATIENCE_MS` (`45,000ms` default, configurable via `UPSKY_MCP_PATIENCE_MS`), `src/index.ts` shall return `{ still_working: true, task_id, note }` before the MCP client's 60s timeout and resolve the finished payload via `upsky_wait`.
- **AC-4 (Secret Vault Isolation & Clean Stdio Redaction)**: `src/auth-vault.ts` shall load optional `UPSKY_AGENT_CODE`, `UPSKY_EMAIL`, and `UPSKY_PASSWORD` strictly from `~/.upsky-mcp/.env` (or `UPSKY_MCP_CREDENTIALS_FILE`), `src/logger.ts` shall write exclusively to `process.stderr` while scrubbing passwords, emails, `PHPSESSID`, and bearer/upsky tokens (`CONST-SEC-02`), and `tsc --noEmit` + `eslint` shall pass with `0` `any` or suppressions (`CONST-SEC-04`).

---

## Decision & Implementation Skills

**Chosen option**: Option 1 — TypeScript ESM + `@modelcontextprotocol/sdk` + `playwright-core` CDP (`:9334`) + `node:http` Single-Owner Coordinator (`:8788`) + `zod`.

**Implementation skills**: `architect` · `develop` · `test` · `upsky-portal-dom` · `prompt-ledger`

---

## Feature Design & Value Sourcing

### API / MCP Tool Surface
| Tool / Endpoint | Inputs (Zod) | Outputs | Guards |
| :--- | :--- | :--- | :--- |
| `upsky_status` | `{ detailed?: boolean }` | `{ signedIn, inPortal, agencyName, currentUrl, autoLoginConfigured, cache, coordinatorRole, playbook }` | Read-only (`CONST-SEC-01`) |
| `upsky_wait` | `{ task_ids?: string[], timeout_seconds?: number }` | `{ finished: boolean, tasks: Task[] }` | Read-only |
| `GET /api/health` | None | `{ name: "upsky-mcp", version: "0.1.0" }` | `Host` allowlist (`CONST-SEC-05`) |
| `POST /api/:method` | `shapes[method]` | JSON result from `LocalCore[method]` | `Host` allowlist + `x-upsky-token` (`401`/`403`) |

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `upsky_status.autoLoginConfigured` | `boolean` (never raw secrets) | `hasAutoLoginCredentials()` in `src/auth-vault.ts` checking non-empty `UPSKY_AGENT_CODE`, `UPSKY_EMAIL`, `UPSKY_PASSWORD` in `~/.upsky-mcp/.env` |
| `upsky_status.coordinatorRole` | `"owner" \| "client" \| "none"` | `startCoordinatorServer()` port election result in `src/server.ts` |
| `upsky_status.playbook` | Agent workflow & domain rules | `PLAYBOOK` constant in `src/playbook.ts` |
| `fetchedAtPkt` | `YYYY-MM-DD HH:mm:ss PKT` | `Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", ... })` in `src/platform.ts` |

### Security & Redaction Check
- Enforces `CONST-SEC-02` (credentials never returned in `upsky_status`, scrubbed in `logger.ts`), `CONST-SEC-04` (Zod validation on both MCP tools and `/api/:method`, zero `any`, clean `stdout`), and `CONST-SEC-05` (`timingSafeEqual` token check + `127.0.0.1` bind).

---

## Build Plan

- [x] **Milestone 1**: Create `package.json`, `tsconfig.json`, `eslint.config.mjs`, `vitest.config.ts`, `src/platform.ts`, and `src/logger.ts` — satisfies **AC-1**, **AC-4**
- [x] **Milestone 2**: Implement `src/chrome.ts` (`:9334` CDP) and `src/auth-vault.ts` (`~/.upsky-mcp/.env` parser) — satisfies **AC-1**, **AC-4**
- [x] **Milestone 3**: Implement `src/server.ts` (`:8788` coordinator), `src/remote.ts`, `src/core.ts`, `src/playbook.ts`, and `src/index.ts` (`patient()` + `upsky_status` + `upsky_wait`), plus unit tests — satisfies **AC-2**, **AC-3**, **AC-4**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**, **AC-4** | `CONST-SEC-02`, `CONST-SEC-04`, `CONST-SEC-05` | `tests/security/logger-and-vault.test.ts` | `npm test` + `npm run typecheck` + `npm run lint` |
| **AC-2**, **AC-3** | `CONST-SEC-05` | `tests/coordinator/owner-and-timeout.test.ts` | `npm test` + `npm run cdd:check` |
