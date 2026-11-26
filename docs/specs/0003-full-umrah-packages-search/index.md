# 0003. Full Umrah Packages Cross-Tab Search, True-Net Pricing & Ranking

**Date**: 2026-11-25
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #4 (Slice 2)
**Decision Record**: [rationale.md](./rationale.md)
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-04`, `CONST-DOM-01`, `CONST-DOM-02`, `CONST-DOM-03`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/domain/pricing.ts`, `src/domain/ranking.ts`, `src/site/packages.ts`
- `tests/domain/pricing-and-ranking.test.ts`, `tests/parsers/packages-and-tickets.test.ts`

---

## Summary

Extracts all Full Umrah Packages (`Non-Commission` `data-comtype="0"` and `Commission` `data-comtype="1"`) and their nested hotel-pair options from `https://upsky.pk/package2/index.php` with a `180s` TTL cache, computes normalized `trueNetPkr`, optional `%` / `fixed_pkr` retail markups (`0`-priced tiers preserved as `"On Request"`), and Haramain family totals (`Adults + Children` beds/seats, `Infants` = `0` beds/`0` seats + `infantPricePkr`), and exposes `upsky_packages_search`, `upsky_packages_compare`, and `upsky_package_details`.

---

## Requirements & Acceptance Criteria (EARS)

**User stories**:
- As **Al Ramlah Travels**, I want to query all Full Umrah Packages across both `Non-Commission` and `Commission` tabs by departure city/sector, dates, duration, airline, Haram walking distance, shuttle exclusion, room tier, seat availability, and budget so we immediately find the best package without manual card-by-card clicking.

**Acceptance criteria**:
- **AC-1 (Single-Load Dual-Tab Extraction & `180s` Cache)**: `parsePackagesHtml(html)` and `fetchFullUmrahPackages(page, { refresh })` in `src/site/packages.ts` shall extract every `.pkg.api-flight-card` (`non_commission` and `commission`) and every nested `.api-detail-tr` hotel combination (`packageId`, `packageCode`, `hotelOptionId`, `entryNo`, outbound/return flights, baggage, meal, seats, Makkah/Madinah hotel names, distances in meters, shuttle flags, nights, and room-tier base prices), caching live results for `180s` unless `refresh: true`.
- **AC-2 (Cross-Tab True-Net & `"On Request"` Tier Invariant)**: `computeOptionPricing()` in `src/domain/pricing.ts` shall compute `trueNetPkr = basePricePkr - (tab === "commission" ? commissionPerPersonPkr : 0)` and apply optional `percent` or `fixed_pkr` markup to produce `retailUnitPkr`, while preserving any `0` or missing room-tier price as `null` (`status: "On Request"`, never adding markup onto `0` per `CONST-DOM-01`).
- **AC-3 (Haramain Family Math & Multi-Criteria Filtering/Ranking)**: `searchAndRankPackageOptions()` in `src/domain/ranking.ts` shall enforce `seatsRequired = adults + children` (`infants` consume `0` beds and `0` seats and add `infants * infantPricePkr` per `CONST-DOM-02`), filter across `tab`, `sector`, `airline`, `departureDateFrom`/`To`, `durationDays`, `roomType`, `maxTrueNetPkr`, `maxRetailPkr`, `minSeats`, `maxMakkahDistanceM`, `maxMadinahDistanceM`, `excludeShuttle`, `minReturnBaggageKg`, and `hotelQuery`, and sort deterministically by `lowest_true_net`, `lowest_family_total`, `nearest_haram`, `earliest_departure`, or `best_value`.

---

## Decision & Implementation Skills

**Chosen option**: Option 1 — Pure Cheerio-Free/Regex-Safe DOM & Deterministic HTML Parser + Pure TypeScript Pricing/Ranking Engine (`OD-03`, `OD-04`).

**Implementation skills**: `architect` · `develop` · `test` · `upsky-portal-dom` · `prompt-ledger`

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `tab`, `durationDays`, `airline`, `sector`, `departureDate`, `seatsAvailable` | Card flight/inventory metadata | `.pkg.api-flight-card` `data-comtype`, `data-duration`, `data-airline`, `data-sector`, `data-date`, `data-seats` |
| `outboundLeg` / `returnLeg` | Cities, dates, times, flight numbers, baggage KG, meal | `.api-flight-panel > .api-route-row` |
| `hotelOptions[]` | `packageCode` (`UPV683`), Makkah/Madinah hotels, distances (`m`), nights, room PKR | `.api-detail-tbody > .api-detail-tr` + `.api-book-cell[data-base-price]` (read-only; never clicked) |
| `trueNetPkr`, `retailUnitPkr`, `familyTotalPkr` | Integer PKR or `null` (`"On Request"`) | Pure arithmetic in `src/domain/pricing.ts` (`CONST-DOM-01`, `CONST-DOM-02`) |

---

## Build Plan

- [x] **Milestone 1**: Implement `src/domain/pricing.ts` and `src/domain/ranking.ts` — satisfies **AC-2**, **AC-3**
- [x] **Milestone 2**: Implement `src/site/packages.ts` (`parsePackagesHtml` + `fetchFullUmrahPackages` with `180s` TTL cache) — satisfies **AC-1**
- [x] **Milestone 3**: Lock unit & fixture tests in `tests/domain/pricing-and-ranking.test.ts` and `tests/parsers/packages-and-tickets.test.ts` — satisfies **AC-1**, **AC-2**, **AC-3**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1** | `CONST-SEC-01`, `CONST-DOM-03` | `tests/parsers/packages-and-tickets.test.ts` | `npm test` |
| **AC-2**, **AC-3** | `CONST-DOM-01`, `CONST-DOM-02` | `tests/domain/pricing-and-ranking.test.ts` | `npm test` + live MCP search |
