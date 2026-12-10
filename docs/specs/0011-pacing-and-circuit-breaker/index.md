# 0011. Anti-Burst Pacing, 60-Minute Circuit Breaker & Single-Page Ticket Default

**Date**: 2026-12-08
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #12 (Slice 10)
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-02`, `CONST-SEC-04`, `CONST-SYNC-02`, `CONST-CDD-01`
**Ratified Decisions**: `OD-02`, `OD-07`, `Al Ramlah Spec 0044 / OD-13`
**Owned Paths (Touch Boundary)**:
- `src/site/pacing.ts`, `src/site/session.ts`, `src/site/packages.ts`, `src/site/tickets.ts`, `src/site/hotels.ts`, `src/site/poster.ts`, `src/core.ts`
- `tests/pacing.test.ts`

---

## Summary

Hardens `upsky-mcp` to satisfy Al Ramlah `Spec 0044` (`CONST-SYNC-02` / `OD-13`) with strict `concurrency = 1` human-jittered pacing (`5,000–9,000ms` between consecutive PHP page loads), immediate zero-retry 60-minute persistent circuit breakers (`~/.upsky-mcp/cooldown.json`) on HTTP `429`/`403`/`502`/`503`/`504` or CAPTCHA/Turnstile challenges, and a single-page `groups=all` default on `upsky_export_alramlah` (`sweepAllTicketCategories: false` by default).

---

## Requirements & Acceptance Criteria (EARS)

**User stories**:
- As an **Al Ramlah Travels Operator**, I want `upsky-mcp` to pace consecutive PHP portal loads with randomized human jitter, immediately halt for 60 minutes on rate-limits or challenges with zero retries, and avoid unrequested 6-tab sweeps so our UpSky B2B portal account stays protected.

**Acceptance criteria**:
- **AC-1 (`5–9s` Jitter & `concurrency = 1` Pacing)**: `src/site/pacing.ts` shall export `UpskyCooldownError`, `assertUpskyCircuitClosed`, `tripUpskyCircuitBreaker`, `waitForUpskyPacingSlot`, and `readUpskyCooldownState`, persisting state in `join(HOME_DIR, "cooldown.json")` and enforcing `5,000..9,000ms` randomized jitter between consecutive `gotoAuthenticatedPortalUrl` page loads (`0ms` default under `VITEST` / `NODE_ENV === "test"` unless explicitly testing pacing).
- **AC-2 (Zero-Retry 60-Minute Circuit Breaker)**: When `page.goto()` returns HTTP `429`, `403`, `502`, `503`, or `504`, or when `SELECTORS.login.captchaFrame` is detected on `ensureAuthenticated` or post-navigation, `src/site/session.ts` shall trip the 60-minute circuit breaker (`status: number | "challenge"`), perform `0` retries (removing blind `.catch(() => page.goto(...))` fallback retries), and reject subsequent portal calls with `UpskyCooldownError` until expiry.
- **AC-3 (Single-Page `"all"` Ticket Default & Status Exposure)**: `exportAlramlahObject` in `src/core.ts` shall default `sweepAllTicketCategories` to `false`, making `1` single paced load to `groups-by-filter-new.php?groups=all` (with `compact_view.php` fallback only if empty) and sweeping all 6 category tabs only when `sweepAllTicketCategories === true`; `StatusResult` shall expose optional `cooldown?: ReturnType<typeof readUpskyCooldownState>` without probing `upsky.pk` when cooled down.
- **AC-4 (Hermetic Verification)**: `tests/pacing.test.ts` shall verify 5–9s jitter spacing, 60-minute circuit breaker trips on HTTP `429` and `"challenge"`, single-page `"all"` vs 6-tab sweep behavior, and `StatusResult.cooldown` exposure hermetically with `0` live network or Chrome launches.

---

## Decision & Implementation Skills

**Chosen option**: Option 1 — Dual-layer `src/site/pacing.ts` + `session.ts` navigation gate + `sweepAllTicketCategories` opt-in (`CONST-SYNC-02` / `OD-13`).

**Implementation skills**: `architect` · `develop` · `test` · `sync` · `prompt-ledger`

---

## Feature Design & Value Sourcing

### API / MCP Tool Surface
| Tool / Module | Inputs (Zod) | Outputs | Errors / Guards |
| :--- | :--- | :--- | :--- |
| `src/site/pacing.ts` | `UpskyPacingOptions`, `cooldownFilePath` | `UpskyCooldownState \| null`, waited `ms` | `UpskyCooldownError` on open 60m circuit |
| `upsky_export_alramlah` | `sweepAllTicketCategories` (`default(false)`) | `AlRamlahVendorSyncPayloadV2` | `1` load (`groups=all`) unless `sweepAllTicketCategories: true` |
| `upsky_status` | `{ detailed?: boolean }` | `StatusResult` (`+ cooldown?`) | Returns cached `cooldown` without launching Chrome when open |

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `cooldown.json` | Persisted `status`, `reason`, `trippedAtIso`, `cooldownUntilIso` | `join(HOME_DIR, "cooldown.json")` via `src/site/pacing.ts` |
| `StatusResult.cooldown` | `{ active, status, reason, trippedAtIso, cooldownUntilIso, remainingSeconds } \| null` | `readUpskyCooldownState()` |
| Pacing Interval | `5_000..9_000ms` (`0ms` under test env unless pacing test) | `waitForUpskyPacingSlot()` |

### Security & Redaction Check
- Confirm `CONST-SEC-01` (zero booking/topup mutations), `CONST-SEC-02` (`redactSecrets` applied to `cooldown.json` reasons and stderr logs), `CONST-SEC-04` (100% Zod + strict TS, zero `any`/`@ts-ignore`/`eslint-disable`, zero `console.log`), and `CONST-SYNC-02` (zero retries on `429/403/5xx/CAPTCHA`).

---

## Build Plan

- [x] **Milestone 1**: Implement `src/site/pacing.ts` (`UpskyCooldownError`, persistent 60-minute `cooldown.json`, 5–9s jitter slot reservation) — satisfies **AC-1**
- [x] **Milestone 2**: Wire circuit-breaker checks and pacing into `src/site/session.ts`, `packages.ts`, `tickets.ts`, `hotels.ts`, `poster.ts`, and `src/core.ts` (`sweepAllTicketCategories` default `false`, `StatusResult.cooldown`) — satisfies **AC-2**, **AC-3**
- [x] **Milestone 3**: Lock behavior in hermetic `tests/pacing.test.ts` and update CDD/SDD governance — satisfies **AC-4**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**..**AC-4** | `CONST-SYNC-02`, `CONST-SEC-02`, `CONST-SEC-04`, `CONST-CDD-01` | `tests/pacing.test.ts` | `npm run typecheck && npm run lint && npm test && npm run build && npm run cdd:check` |
