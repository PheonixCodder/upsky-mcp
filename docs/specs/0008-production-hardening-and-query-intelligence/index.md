# 0008. Production Hardening, Travel-Trade Alias Intelligence & Complete Ticket/Itinerary Parity

**Date**: 2026-11-25
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #9 (Slice 7)
**Decision Record**: [rationale.md](./rationale.md)
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-02`, `CONST-SEC-03`, `CONST-SEC-04`, `CONST-SEC-05`, `CONST-DOM-01`..`03`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/domain/aliases.ts`, `src/chrome.ts`, `src/site/session.ts`, `src/site/packages.ts`, `src/domain/ranking.ts`, `src/site/tickets.ts`, `src/site/poster.ts`, `src/core.ts`, `src/cli.ts`, `src/playbook.ts`
- `tests/domain/production-hardening.test.ts`

---

## Summary

Closes all `P0` runtime reliability bugs and `P1` agency query gaps uncovered by the exhaustive live `upsky.pk` stress audit (`P-009`): FIFO Playwright page mutex for parallel MCP calls, post-navigation `PHPSESSID` redirect auto-recovery + zero-card cache-poisoning guard, bidirectional Pakistani travel-trade airline/city/IATA alias resolution + multi-sector/airline OR filters, supplier incomplete-stay filtering (`UPV596:677`), 40-Salah Madinah night filters, departure time-of-day / red-eye / weekday / direct-flight / route-pattern filters, full Group Air Tickets v2 parity (including seat/date `nearMisses`, `tripDaysMin`/`Max`, margin guard, `2 PC -> 46 KG` baggage, `.callnow` + currency safety, and empty-tab inventory context), cache-age + low-seat warnings, and selective room-column toggles on `poster.php`.

---

## Requirements & Acceptance Criteria (EARS)

**Acceptance criteria**:
- **AC-1 (Concurrent Browser Mutex & Closed-Tab Recovery)**: `withBrowserPageLock()` in `src/chrome.ts` shall serialize all Playwright `Page` navigations/screenshots in FIFO order so parallel `upsky_*` tool calls never collide with `Navigation interrupted`, and `getUpskyPage()` shall recover automatically if the tab or browser was closed mid-session.
- **AC-2 (Post-Navigation `PHPSESSID` Redirect Recovery & Zero-Card Cache Guard)**: `gotoAuthenticatedPortalUrl()` in `src/site/session.ts` shall verify the landed DOM after every `page.goto()`; if PHP redirected an expired idle session to `agent-login.php`, it shall execute `ensureAuthenticated(page)` once and reload `targetUrl`. `fetchFullUmrahPackages` shall never cache `0`-card responses and shall expose `cacheAgeSeconds` and `domWarning` if `0` cards appear while signed in.
- **AC-3 (Pakistani Travel-Trade Airline/City Aliases & Multi-Sector/Airline OR Filters)**: `src/domain/aliases.ts` shall resolve colloquial airline/IATA names (`Saudia`/`SV` -> `saudi arabian airlines`, `PA`/`Air Blue` -> `airblue`, `XY`/`Flynas`, `PF`/`AirSial`, `PK`/`PIA`, `ER`/`Serene`, `RX`/`Riyadh Air`) and city/airport aliases (`Rawalpindi`/`Pindi` -> `ISB`, `Lahore` -> `LHE`, `Multan` -> `MUX`, `Karachi` -> `KHI`, `Sialkot` -> `SKT`, `Faisalabad`/`Lyallpur` -> `LYP`, `Peshawar` -> `PEW`, `Madina`/`Medina` -> `MED`, `Riyadh` -> `RUH`, `Dubai` -> `DXB`, etc.) across both `sectors: string[]` and `airlines: string[]` on Packages and Tickets.
- **AC-4 (Supplier Incomplete-Stay Guard & Pilgrim Itinerary/Timing Filters)**: `packages.ts` and `ranking.ts` shall compute `isCompleteDualHaramStay`, `isMakkahOnly`, `totalHotelNights`, and `dataWarnings` (excluding incomplete rows such as `UPV596:677` `Madinah: "—"` by default unless `includeIncompleteStays: true`), support `minMakkahNights`, `minMadinahNights`, `departureDaysOfWeek`, `outboundTimeWindows`, `excludeLateNightDeparture`, `onlyDirectFlights`, `routePattern`, and `requireTransport`, emit `advisories` (including `Quint` unavailable guidance), and flag `lowSeatWarning` when `seatsAvailable <= seatsRequired + 2`.
- **AC-5 (Group Air Tickets v2 Full Parity & Near-Misses)**: `tickets.ts` shall parse `2 PC` / `1 PC` / `20+7 KG` baggage, `.callnow` rows (`bookingStatus`), and `currency` attributes (excluding non-bookable or non-PKR rows from automatic PKR totals unless requested), support `sectors`, `airlines`, `tripDaysMin`/`tripDaysMax`, `returnDateFrom`/`returnDateTo`, `departureDaysOfWeek`, `outboundTimeWindows`, `excludeLateNightDeparture`, `onlyDirectFlights`, and `clientBudgetPkr` + `minMarginPerPersonPkr`, and populate `nearMisses`, `lowSeatWarning`, `cacheAgeSeconds`, and `portalInventoryNote`.
- **AC-6 (Selective Poster Room-Column Hiding)**: `exportPackagePoster()` in `src/site/poster.ts` shall accept `includeRoomColumns?: RoomTier[]` (e.g. `["quad", "double"]`) to hide unselected room columns on `poster.php` alongside `includeRowIndices` / `maxDistanceM`.

---

## Decision & Implementation Skills

**Chosen option**: Option 1 — Shared `aliases.ts` + `withBrowserPageLock` FIFO Queue + `gotoAuthenticatedPortalUrl` Post-Navigation Guard.

**Implementation skills**: `scope` · `architect` · `develop` · `check` · `test` · `sync` · `upsky-portal-dom` · `prompt-ledger`

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `cacheAgeSeconds`, `lowSeatWarning` | Integer seconds + boolean | Cache snapshot `fetchedAtMs` + `seatsAvailable <= seatsRequired + 2` |
| `isCompleteDualHaramStay`, `dataWarnings` | Boolean + warning strings | `makkahHotel`, `madinahHotel`, `makkahNights`, `madinahNights` vs `durationDays` |
| `outboundTimeWindow`, `departureDayOfWeek`, `routePattern` | Enum tags | Parsed departure clock, ISO `YYYY-MM-DD` UTC day, and `sector` / leg cities |
| `nearMisses` (Tickets) | Up to 5 closest `GroupTicketRow` diagnostics | Seat deficit (`ava_seats < seatsRequired`), ±3-day date proximity, or fare delta |
| `visibleRoomColumns` (Poster) | Active room tier columns on `#ptable` | `[data-col-toggle]` / `#ptable [data-col]` toggles on `poster.php` |

---

## Build Plan

- [x] **Milestone 1**: Implement `src/domain/aliases.ts`, `withBrowserPageLock` in `src/chrome.ts`, and `gotoAuthenticatedPortalUrl` in `src/site/session.ts` — satisfies **AC-1**, **AC-2**, **AC-3**
- [x] **Milestone 2**: Upgrade `src/site/packages.ts` and `src/domain/ranking.ts` with incomplete-stay detection, 40-Salah/time/weekday/direct/route filters, `advisories`, and `lowSeatWarning` — satisfies **AC-3**, **AC-4**
- [x] **Milestone 3**: Upgrade `src/site/tickets.ts`, `src/site/poster.ts`, `src/core.ts`, `src/cli.ts`, and `src/playbook.ts` + lock `tests/domain/production-hardening.test.ts` and live parallel verification — satisfies **AC-5**, **AC-6**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**, **AC-2** | `CONST-SEC-02`, `CONST-SEC-05`, `CONST-DOM-03` | `tests/domain/production-hardening.test.ts` + live `Promise.all` parallel search | `npm test` + live verify |
| **AC-3**, **AC-4**, **AC-5**, **AC-6** | `CONST-SEC-01`, `CONST-DOM-01`..`03` | `tests/domain/production-hardening.test.ts` | `npm test` + live `UPV596` & `Saudia` verify |
