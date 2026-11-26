# 0009. Directional Sector Anchoring, Return Deadlines, Hotel Blacklists & Implied Land-Cost Evaluator

**Date**: 2026-11-25
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #10 (Slice 8)
**Decision Record**: [rationale.md](./rationale.md)
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-03`, `CONST-SEC-04`, `CONST-SEC-05`, `CONST-DOM-01`..`03`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/domain/aliases.ts`, `src/domain/land-cost.ts`, `src/domain/ranking.ts`, `src/site/tickets.ts`, `src/core.ts`, `src/remote.ts`, `src/index.ts`, `src/cli.ts`, `src/playbook.ts`
- `tests/domain/final-seven-perfection.test.ts`

---

## Summary

Closes all 7 final pre-production edge cases identified in the `P-011` red-team audit: origin-anchored directional sector matching + `tripType`, package return-home date deadlines (`returnDateFrom`/`returnDateTo`), separate Makkah/Madinah hotel queries + `excludeHotelQuery` blacklists, VIP minimum price floors (`minTrueNetPkr`, `minRetailPkr`, `minAdultFarePkr`), return-leg time windows (`returnTimeWindows`, `excludeLateNightReturn`, `minOutboundBaggageKg`), a 10th MCP tool `upsky_package_vs_ticket` computing exact implied Visa+Hotel+Transport land costs against UpSky's own Group Tickets, and apples-to-apples tier locking in `upsky_packages_compare`.

---

## Requirements & Acceptance Criteria (EARS)

**Acceptance criteria**:
- **AC-1 (Origin-Anchored Directional Sector Matching & `tripType`)**: Multi-segment sector queries (e.g. `"JED-LHE"`, `"RUH-LHE"`, `"Lahore-Jeddah"`) in `matchesSectorQuery()` (`src/domain/aliases.ts`) shall anchor to the origin segment (`sectorParts[0..k-1] === queryParts[0..k-1]`) so inbound `"JED-LHE"` never falsely matches outbound `"LHE-JED-LHE"`, and `TicketsSearchFilterSchema` shall support `tripType: "any" | "round_trip" | "one_way"`.
- **AC-2 (Package Return-Home Date Deadlines)**: `PackagesSearchFilterSchema` in `src/domain/ranking.ts` shall support `returnDateFrom` and `returnDateTo` (`YYYY-MM-DD`) so operators can filter across durations for packages landing back by a school/leave deadline.
- **AC-3 (Separate Makkah/Madinah Hotel Queries & Exclusion Blacklists)**: `PackagesSearchFilterSchema` shall support `makkahHotelQuery`, `madinahHotelQuery`, and `excludeHotelQuery` (`string | string[]`), and split comma/`+` terms in `hotelQuery` as AND tokens.
- **AC-4 (VIP Minimum Price Floors)**: `PackagesSearchFilterSchema` shall support `minTrueNetPkr` and `minRetailPkr`, and `TicketsSearchFilterSchema` shall support `minAdultFarePkr`.
- **AC-5 (Return Flight Time-of-Day & Outbound Baggage Filters)**: `PackagesSearchFilterSchema` and `TicketsSearchFilterSchema` shall support `returnTimeWindows` and `excludeLateNightReturn`, and `PackagesSearchFilterSchema` shall support `minOutboundBaggageKg`.
- **AC-6 (`upsky_package_vs_ticket` Implied Land-Cost Evaluator)**: `evaluatePackageVsTicketLandCost()` in `src/domain/land-cost.ts` and MCP tool `upsky_package_vs_ticket` shall match a package card's flight (`airline` + `sector` + exact or ±3-day `departureDate`) against `groups-by-filter-new.php` Umrah Group Tickets to compute `impliedLandCostPerPersonPkr`, `impliedPerNightLandPkr`, and optional DIY hotel+visa cost comparison.
- **AC-7 (Apples-to-Apples Multi-Room & Split-Room `upsky_packages_compare`)**: `compareCrossTabOptions()` in `src/domain/ranking.ts` shall lock comparisons to identical room tiers (`perTierComparisons`) and use `mixedRoomPricing.totalTrueNetPkr` when `roomAllocations` is provided.

---

## Decision & Implementation Skills

**Chosen option**: Option 1 — Pure `land-cost.ts` Evaluator + Origin-Anchored `aliases.ts` + `LocalCore`/`RemoteCore` 10-Tool Parity.

**Implementation skills**: `scope` · `architect` · `develop` · `check` · `test` · `sync` · `upsky-portal-dom` · `prompt-ledger`

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `impliedLandCostPerPersonPkr` | Integer PKR (`packageTrueNetPkr - ticketAdultFarePkr`) | Matched `UmrahPackageCard` (`package2/index.php`) minus matched `GroupTicketRow` (`groups-by-filter-new.php`) |
| `impliedPerNightLandPkr` | Integer PKR/night | `Math.round(impliedLandCostPerPersonPkr / totalHotelNights)` |
| `perTierComparisons` | Per-tier Non-Commission vs Commission breakdown | Single-tier `searchAndRankPackageOptions` runs per requested `roomType` |

---

## Build Plan

- [x] **Milestone 1**: Upgrade `src/domain/aliases.ts` (origin-anchored directional routes) and create `src/domain/land-cost.ts` — satisfies **AC-1**, **AC-6**
- [x] **Milestone 2**: Upgrade `src/domain/ranking.ts` and `src/site/tickets.ts` with return deadlines, hotel blacklists, VIP floors, return time windows, `tripType`, and apples-to-apples `compareCrossTabOptions` — satisfies **AC-1**..**AC-5**, **AC-7**
- [x] **Milestone 3**: Wire `upsky_package_vs_ticket` across `src/core.ts`, `src/remote.ts`, `src/index.ts`, `src/cli.ts`, and `src/playbook.ts` + add `tests/domain/final-seven-perfection.test.ts` and live portal verification — satisfies **AC-1**..**AC-7**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**..**AC-7** | `CONST-SEC-01`, `CONST-SEC-04`, `CONST-DOM-01`..`03` | `tests/domain/final-seven-perfection.test.ts` | `npm test` + live `upsky_package_vs_ticket` |
