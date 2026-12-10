# 0010. Unified Al Ramlah Vendor Sync v2 (`packages[]` + `tickets[]` True-Net Push)

**Date**: 2026-11-27
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #11 (Slice 9)
**Decision Record**: [rationale.md](./rationale.md)
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-02`, `CONST-SEC-03`, `CONST-SEC-04`, `CONST-DOM-01`, `CONST-DOM-03`, `CONST-CDD-01`
**Ratified Decisions**: `OD-07`
**Owned Paths (Touch Boundary)**:
- `src/auth-vault.ts`, `src/logger.ts`, `src/domain/aliases.ts`, `src/formatters/alramlah-studio.ts`, `src/core.ts`, `src/remote.ts`, `src/index.ts`, `src/playbook.ts`
- `tests/formatters/alramlah-sync-v2.test.ts`

---

## Summary

Upgrades `upsky-mcp` to emit and push the canonical `al-ramlah-vendor-sync/v2` contract (`packages[]` + `tickets[]` with true wholesale net PKR `trueNetPkr`) into Al Ramlah Travels' admin-gated `POST /api/admin/vendor-sync` inbox (`OD-07`). Upgrades `upsky_export_alramlah` to return `AlRamlahVendorSyncPayloadV2`, adds `upsky_push_alramlah` across `LocalCore`, `RemoteCore`, coordinator HTTP routes, and MCP registration, enforces strict URL allowlisting (never `upsky.pk`), scrubs `ALRAMLAH_SYNC_TOKEN` and `Bearer` headers in `logger.ts`, and preserves `100%` wholesale/supplier redaction on client-facing `upsky_format_quote` (`CONST-SEC-03`).

---

## Requirements & Acceptance Criteria (EARS)

**User stories**:
- As an **Al Ramlah Travels Operations Admin**, I want `upsky-mcp` to emit and push normalized Full Umrah Packages and Group Air Tickets with exact `trueNetPkr` into `/api/admin/vendor-sync` so Al Ramlah Travels' catalog stays synced with zero manual copy-paste.

**Acceptance criteria**:
- **AC-1 (Canonical `AlRamlahVendorSyncPayloadV2` Schema & Zod Validation)**: `src/formatters/alramlah-studio.ts` shall define TypeScript types and Zod schemas (`AlRamlahVendorSyncPayloadV2Schema`) matching `al-ramlah-vendor-sync/v2` byte-for-byte, with `buildAlRamlahVendorSyncV2()` validating every generated payload.
- **AC-2 (Package `trueNetPkr`, `flightGroupKey` & `"On Request"` Integrity)**: `buildAlRamlahVendorSyncV2()` shall emit deterministic `vendorExternalRef` (`upsky:<packageId>:<hotelOptionId>`) and `flightGroupKey` (`upsky:pkg:<packageId>`), normalize `Non-Commission` vs `Commission` (`publishedBasePkr - upskyCommissionAppliedPkr` without double-deduction), keep `<= 0` or missing room tiers as `null` (`CONST-DOM-01`), and resolve airport/airline IATA metadata via `src/domain/aliases.ts`.
- **AC-3 (All-Tab Ticket Normalization)**: `buildAlRamlahVendorSyncV2()` shall map UpSky ticket tabs (`umrah`, `ksa`, `uae`, `oman`, `bahrain`, `uk`, and `all` labels) deterministically into `"umrah" | "ksa_one_way" | "uae_one_way" | "gulf_other" | "uk_other"` with `vendorExternalRef: "upsky-tix:<groupId>"` and `trueNetPkr: { adult, child, infant }`.
- **AC-4 (Allowlisted `pushAlRamlahVendorSync` & Coordinator Parity)**: `pushAlRamlahVendorSync()` shall allow ONLY `http://localhost:...`, `http://127.0.0.1:...`, or `https://alramlahtravels.com/...` (hard-banning `upsky.pk` per `CONST-SEC-01`), require `ALRAMLAH_SYNC_TOKEN`, send `POST` with `Content-Type: application/json` and `Authorization: Bearer <token>`, and wire `upsky_export_alramlah` (v2) + `upsky_push_alramlah` across `LocalCore`, `RemoteCore`, `server.ts`, `index.ts`, and `playbook.ts`.
- **AC-5 (`ALRAMLAH_SYNC_TOKEN` Vault Loading & Secret Scrubbing)**: `loadAlRamlahSyncConfig()` in `src/auth-vault.ts` shall read `ALRAMLAH_SYNC_URL` (defaulting to `http://localhost:3000/api/admin/vendor-sync`) and `ALRAMLAH_SYNC_TOKEN` from `process.env` or `~/.upsky-mcp/.env`, while `src/logger.ts` scrubs `ALRAMLAH_SYNC_TOKEN` and `Bearer` headers from logs and error messages (`CONST-SEC-02`).
- **AC-6 (Client Quote Redaction Preservation)**: Client-facing `upsky_format_quote` (`formatAlRamlahWhatsappQuote`) shall remain `100%` stripped of wholesale net rates, commissions, `AG#`/`UPV` codes, and UpSky branding (`CONST-SEC-03`, `OD-07`).

---

## Decision & Implementation Skills

**Chosen option**: Option 1 — Dual-Contract Separation (`OD-07`: `upsky_format_quote` Client-Redacted vs `upsky_export_alramlah` / `upsky_push_alramlah` Admin-Gated `al-ramlah-vendor-sync/v2`).

**Implementation skills**: `architect` · `develop` · `test` · `sync` · `prompt-ledger`

---

## Feature Design & Value Sourcing

### API / MCP Tool Surface
| Tool / Module | Inputs (Zod) | Outputs | Errors / Guards |
| :--- | :--- | :--- | :--- |
| `upsky_export_alramlah` | `exportAlramlahObject` (`optionKeys`, `includePackages`, `includeTickets`, `ticketGroupIds`, `tab`/`ticketTab`, `origin`, `sector`, `airline`, `commissionPerPersonPkr`) | `AlRamlahVendorSyncPayloadV2` (`schemaVersion: "al-ramlah-vendor-sync/v2"`) | Zod validation, `CONST-DOM-01` `<=0 -> null` |
| `upsky_push_alramlah` | `pushAlRamlahObject` (`exportAlramlahObject` + optional `syncUrl`) | `PushAlRamlahVendorSyncResult` (`ok`, `status`, `packagesPushed`, `ticketsPushed`, `response`) | `assertAllowedAlRamlahSyncUrl` (never `upsky.pk`), requires `ALRAMLAH_SYNC_TOKEN`, token scrubbed errors |

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `packages[].trueNetPkr` | Integer wholesale net PKR or `null` | `RankedPackageOption.allRoomPricing` (`publishedBasePkr - commission` on `commission` tab; `<=0 -> null`) |
| `tickets[].category` | Canonical 5-enum ticket category | `mapUpskyTicketCategory()` from `GroupTicketRow` tab/label/sector |
| `ALRAMLAH_SYNC_URL` / `TOKEN` | Target sync URL & Bearer secret | `process.env` or `~/.upsky-mcp/.env` via `loadAlRamlahSyncConfig()` |

### Security & Redaction Check
- Confirm `CONST-SEC-01` (URL allowlist hard-bans `upsky.pk`), `CONST-SEC-02` (`ALRAMLAH_SYNC_TOKEN` & `Bearer` scrubbed in `src/logger.ts` and `pushAlRamlahVendorSync`), `CONST-SEC-03` (`upsky_format_quote` 100% redacted), and `CONST-SEC-04` (100% Zod + strict TS, zero `console.log` in runtime modules).

---

## Build Plan

- [x] **Milestone 1**: Add `loadAlRamlahSyncConfig()`, `logger.ts` sync-token scrubbing, and `resolveAirlineMetadata()` / `resolveAirportIata()` — satisfies **AC-2**, **AC-5**
- [x] **Milestone 2**: Implement `AlRamlahVendorSyncPayloadV2`, `buildAlRamlahVendorSyncV2()`, `assertAllowedAlRamlahSyncUrl()`, and `pushAlRamlahVendorSync()` in `src/formatters/alramlah-studio.ts` — satisfies **AC-1**, **AC-2**, **AC-3**, **AC-4**
- [x] **Milestone 3**: Upgrade `upsky_export_alramlah`, add `upsky_push_alramlah` across `src/core.ts`, `src/remote.ts`, `src/index.ts`, and `src/playbook.ts`, add `tests/formatters/alramlah-sync-v2.test.ts`, and ratify `OD-07` — satisfies **AC-1**..**AC-6**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**..**AC-6** | `CONST-SEC-01`..`04`, `CONST-DOM-01`, `CONST-CDD-01`, `OD-07` | `tests/formatters/alramlah-sync-v2.test.ts` + `tests/security/quote-redaction.test.ts` + `tests/security/readonly-guard.test.ts` | `npm run typecheck && npm run lint && npm test && npm run build && npm run cdd:check` |
