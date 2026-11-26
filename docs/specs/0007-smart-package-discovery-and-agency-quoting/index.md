# 0007. Smart Multi-Room Discovery, Progressive Distance Tiers, Agency Margin Guard & Selective Poster Export

**Date**: 2026-11-25
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #8 (Slice 6)
**Decision Record**: [rationale.md](./rationale.md)
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-03`, `CONST-SEC-04`, `CONST-DOM-01`, `CONST-DOM-02`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/domain/pricing.ts`, `src/domain/ranking.ts`, `src/site/poster.ts`, `src/formatters/whatsapp-quote.ts`, `src/core.ts`, `src/cli.ts`, `src/playbook.ts`
- `tests/domain/smart-discovery-and-margin.test.ts`

---

## Summary

Upgrades `upsky-mcp` for real-world Al Ramlah Travels B2B quoting workflows: single-call multi-room OR search (`roomTypes: ["double", "sharing"]`), progressive Haram distance bucketing (`<=500m` -> `501-600m` -> `601-800m`) with `distance_tier_then_price` ranking and automatic near-miss diagnostics, flight-card option grouping with high limits (`limit` up to `300`), client retail budget + minimum per-person margin guard (`clientBudgetPkr` + `minMarginPerPersonPkr`), mixed-room family/group splits (e.g. `1 Triple + 1 Double`), and selective hotel-row filtering on `upsky_package_poster`.

---

## Requirements & Acceptance Criteria (EARS)

**User stories**:
- As **Al Ramlah Travels**, when a pilgrim asks for *"double or sharing under 300,000, LHE-JED-LHE, 21 days, hotels <500m first or ~600m or max 700-800m"*, I want a single MCP call to return every matching option grouped by distance band and flight card, tell me per-room-type match counts + near-misses (e.g. why `Double` had `0` matches), protect my agency profit margin against the pilgrim's retail budget, price split-room families, and export a poster showing only the shortlisted hotel rows.

**Acceptance criteria**:
- **AC-1 (Multi-Room OR Search & Per-Tier Breakdown)**: `PackagesSearchFilterSchema` in `src/domain/ranking.ts` shall accept `roomTypes?: RoomTier[]` (alongside `roomType` for backward compatibility). When `roomTypes` is non-empty, an option shall match if at least one requested tier satisfies availability and budget gates, populating `matchedRoomTypes: RoomTier[]` on each option and `perTierMatchCounts` in the search result.
- **AC-2 (Progressive Haram Distance Bands, Unknown-Distance Toggle & Near-Misses)**: Each option shall be tagged with `distanceBand` (`"prime_le_500m"`, `"near_501_600m"`, `"walkable_601_800m"`, `"extended_801_1200m"`, `"shuttle_or_far"`, or `"unlisted_distance"`). `sortBy: "distance_tier_then_price"` (and `preferredDistanceM`) shall rank closer distance bands ahead of farther fallback bands, `includeUnknownDistance: true` shall retain `null`-distance hotels for review, and `nearMisses` shall report up to `5` closest options whenever any requested `roomType` yields `0` matches.
- **AC-3 (Uncapped Match Retrieval & Flight-Card Grouping)**: `limit` shall default to `50` and accept up to `300`, and `groupByFlightCard: true` shall return `flightGroups` grouping matching `.api-detail-tr` hotel rows under their shared flight schedule.
- **AC-4 (Client Retail Budget & Minimum Agency Margin Guard)**: When `clientBudgetPkr` and `minMarginPerPersonPkr` are provided, `searchAndRankPackageOptions` shall cap wholesale `trueNetPkr <= clientBudgetPkr - minMarginPerPersonPkr`, default `markup` to `{ type: "fixed_pkr", value: minMarginPerPersonPkr }` if `markup.type === "none"`, and expose `marginPerPersonPkr` on `RoomTierPricing`.
- **AC-5 (Mixed-Room Family / Group Allocations)**: `computeMixedRoomAllocationPricing()` in `src/domain/pricing.ts` and `roomAllocations` in `PackagesSearchFilterSchema` / `upsky_format_quote` shall price multi-room splits (e.g. `[{ tier: "triple", beds: 3 }, { tier: "double", beds: 2 }]` + infants), rejecting `"On Request"` (`0`) tiers per `CONST-DOM-01` and redacting wholesale figures per `CONST-SEC-03`.
- **AC-6 (Selective Hotel-Row Poster Export)**: `exportPackagePoster()` in `src/site/poster.ts` shall accept `includeRowIndices?: number[]`, `maxDistanceM?: number`, and `hotelQuery?: string`, hiding non-matching `#rows tr` hotel rows on `poster.php` and triggering layout `fit()` before capturing the PNG (`CONST-SEC-01`).

---

## Decision & Implementation Skills

**Chosen option**: Option 1 — Backwards-Compatible Schema Extension in `pricing.ts` / `ranking.ts` + DOM Row Visibility Filter on `poster.php`.

**Implementation skills**: `scope` · `architect` · `develop` · `check` · `test` · `sync` · `upsky-portal-dom` · `prompt-ledger`

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `matchedRoomTypes`, `perTierMatchCounts` | `RoomTier[]` & `Record<RoomTier, number>` | Per-tier evaluation of `allRoomPricing[tier]` against budget & `"Available"` status |
| `distanceBand`, `nearMisses` | Enum band + structured diagnostic reason | `makkahDistanceM`, `madinahDistanceM`, `makkahShuttle`, `madinahShuttle`, and delta vs filter thresholds |
| `marginPerPersonPkr` | Integer PKR (`retailUnitPkr - trueNetPkr`) | Pure arithmetic in `src/domain/pricing.ts` |
| `mixedRoomPricing` | Combined net/retail total across allocated tiers + infants | `computeMixedRoomAllocationPricing()` (`CONST-DOM-01`, `CONST-DOM-02`) |
| `posterVisibleRows` | Count of visible hotel rows rendered in `#poster` | `#poster tbody tr` visibility filter on `upsky.pk/package2/poster.php` |

---

## Build Plan

- [x] **Milestone 1**: Extend `src/domain/pricing.ts` (`marginPerPersonPkr` + `computeMixedRoomAllocationPricing`) and `src/domain/ranking.ts` (`roomTypes`, `distanceBand`, `distance_tier_then_price`, `nearMisses`, `flightGroups`, `clientBudgetPkr` + `minMarginPerPersonPkr`) — satisfies **AC-1**, **AC-2**, **AC-3**, **AC-4**, **AC-5**
- [x] **Milestone 2**: Upgrade `src/formatters/whatsapp-quote.ts` (mixed-room quote lines), `src/site/poster.ts` (selective hotel-row hiding), `src/core.ts`, `src/cli.ts`, and `src/playbook.ts` — satisfies **AC-5**, **AC-6**
- [x] **Milestone 3**: Add `tests/domain/smart-discovery-and-margin.test.ts` and run live verification on `UPV658` + `LHE-JED-LHE` — satisfies **AC-1**..**AC-6**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**..**AC-5** | `CONST-DOM-01`, `CONST-DOM-02`, `CONST-SEC-03` | `tests/domain/smart-discovery-and-margin.test.ts` | `npm test` + live `upsky_packages_search` |
| **AC-6** | `CONST-SEC-01` | `tests/security/readonly-guard.test.ts` | Live `upsky_package_poster` on `UPV658` |
