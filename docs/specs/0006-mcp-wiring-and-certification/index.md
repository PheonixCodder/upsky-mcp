# 0006. Multi-Harness MCP Wiring, Live Verification & Certification

**Date**: 2026-11-25
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #7 (Slice 5)
**Decision Record**: [rationale.md](./rationale.md)
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-02`, `CONST-SEC-03`, `CONST-SEC-04`, `CONST-SEC-05`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/core.ts`, `src/remote.ts`, `src/server.ts`, `src/index.ts`, `src/playbook.ts`
- `.mcp.json`, `.gemini/settings.json`, `.agents/plugins/upsky-workspace/*`, `docs/INDEX.md`, `docs/scope/scope.md`, `docs/journal/*`

---

## Summary

Wires all 9 MCP tools (`upsky_status`, `upsky_wait`, `upsky_packages_search`, `upsky_packages_compare`, `upsky_package_details`, `upsky_package_poster`, `upsky_tickets_search`, `upsky_format_quote`, `upsky_export_alramlah`) + `upsky://playbook` across `LocalCore`, `RemoteCore`, `server.ts`, and `index.ts`, certifies live execution against `https://upsky.pk`, and reconciles all CDD/SDD governance gates (`8/8` in `npm run cdd:check`).

---

## Requirements & Acceptance Criteria (EARS)

**Acceptance criteria**:
- **AC-1 (Complete Tool & Coordinator Parity)**: Every `Core` method shall be Zod-validated in `shapes` (`src/core.ts`), proxied identically in `RemoteCore` (`src/remote.ts`), exposed on the localhost owner HTTP API (`src/server.ts`), and wrapped with `patient()` in `src/index.ts`.
- **AC-2 (Live End-to-End Portal Verification)**: Live verification against `https://upsky.pk` shall prove `upsky_status`, `upsky_packages_search` (`tab="both"`), `upsky_packages_compare`, `upsky_tickets_search`, `upsky_package_poster`, and `upsky_format_quote` return real portal inventory with `0` booking mutations (`CONST-SEC-01`).
- **AC-3 (8-Gate CDD/SDD & Hermetic Certification)**: `npm run cdd:check`, `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` shall all exit `0` with `100%` synchronized scope, spec statuses, capability atlas links, and prompt ledger entries (`CONST-CDD-01`).

---

## Decision & Implementation Skills

**Chosen option**: Option 1 — Full `LocalCore`/`RemoteCore` Parity + 8-Gate Deterministic Certification (`OD-05`, `OD-06`).

**Implementation skills**: `develop` · `check` · `test` · `sync` · `prompt-ledger`

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `upsky_*` MCP tool responses | JSON content blocks (`text`) | `LocalCore` (owner) or `RemoteCore` (`127.0.0.1:8788` proxy) |
| `npm run cdd:check` | `8/8` PASS summary | `scripts/verify-cdd.mjs` |

---

## Build Plan

- [x] **Milestone 1**: Wire all 9 MCP tools across `core.ts`, `remote.ts`, `server.ts`, and `index.ts` — satisfies **AC-1**
- [x] **Milestone 2**: Execute live `/check verify` runs against `upsky.pk` — satisfies **AC-2**
- [x] **Milestone 3**: Synchronize `AGENTS.md`, `INDEX.md`, `scope.md`, and `PROMPT_LEDGER.md` and pass all 5 build/quality/CDD commands — satisfies **AC-3**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1** | `CONST-SEC-04`, `CONST-SEC-05` | `tests/coordinator/owner-and-timeout.test.ts` | `npm test` |
| **AC-2**, **AC-3** | `CONST-SEC-01`..`05`, `CONST-CDD-01` | Full Vitest suite (`tests/**/*.test.ts`) | `npm run cdd:check && npm run typecheck && npm run lint && npm test && npm run build` |
