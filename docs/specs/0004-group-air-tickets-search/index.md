# 0004. Group Air Tickets v2 Multi-Tab Search & Comparison

**Date**: 2026-11-25
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #5 (Slice 3)
**Decision Record**: [rationale.md](./rationale.md)
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-02`, `CONST-SEC-04`, `CONST-DOM-02`, `CONST-DOM-03`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/site/tickets.ts`
- `tests/parsers/packages-and-tickets.test.ts`

---

## Summary

Extracts, caches (`180s` per category), filters, and prices Group Air Tickets from `https://upsky.pk/groups-by-filter-new.php` across `umrah` (default), `uae_one_way`, `ksa_one_way`, `all`, `oman_one_way`, and `uk_one_way`, reading live adult/child/infant fares and `data-ava_seats` directly from DOM attributes without ever clicking `Book Now`.

---

## Requirements & Acceptance Criteria (EARS)

**Acceptance criteria**:
- **AC-1 (Multi-Category Ticket Extraction & `180s` Cache)**: `parseTicketsHtml(html, category)` and `fetchGroupTickets(page, { category, refresh })` in `src/site/tickets.ts` shall extract every `.groups-container` and `tr.single-group` row (`groupId`, `agCode`, `airline`, `sector`, `routeLabel`, `outboundDate`, `returnDate`, `tripDays`, `outboundFlight`, `returnFlight`, `outboundTime`, `returnTime`, `outboundBaggageKg`, `returnBaggageKg`, `mealIncluded`, `adultFarePkr`, `childFarePkr`, `infantFarePkr`, `seatsAvailable`, `totalSeats`) while scrubbing `data-agentid` and `data-pnr_*` (`CONST-SEC-02`).
- **AC-2 (Rich Filtering & Family Ticket Pricing)**: `searchGroupTickets()` shall filter by `sector`, `airline`, `departureDateFrom`/`To`, `tripDays`, `mealIncluded`, `minReturnBaggageKg`, `maxAdultFarePkr`, and `minSeats` (defaulting to `adults + children`), and compute exact family totals `(adults * adultRetailPkr) + (children * childRetailPkr) + (infants * infantFarePkr)` with optional per-seat markup (`CONST-DOM-02`).

---

## Decision & Implementation Skills

**Chosen option**: Option 1 — Category Query Navigation + Read-Only `.booknow` Attribute Extraction (`OD-03`, `OD-04`).

**Implementation skills**: `architect` · `develop` · `test` · `upsky-portal-dom`

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `airline`, `sector`, `routeLabel` | Carrier & sector string (`LHE-JED-LHE`) | `.groups-container[data-airline][data-sector]` + `h5` |
| `outboundDate`, `returnDate`, `flights`, `times`, `baggage`, `mealIncluded` | Flight itinerary fields | `tr.single-group` `td[data-title]` cells |
| `adultFarePkr`, `childFarePkr`, `infantFarePkr`, `seatsAvailable`, `totalSeats` | Integer PKR & live seat counts | `button.booknow` `data-adult_pkr`, `data-child_pkr`, `data-infant_pkr`, `data-ava_seats`, `data-tot_seats` (read-only; never clicked) |

---

## Build Plan

- [x] **Milestone 1**: Implement `src/site/tickets.ts` (`parseTicketsHtml`, `fetchGroupTickets`, `searchGroupTickets`) — satisfies **AC-1**, **AC-2**
- [x] **Milestone 2**: Add ticket parser & filter assertions to `tests/parsers/packages-and-tickets.test.ts` — satisfies **AC-1**, **AC-2**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**, **AC-2** | `CONST-SEC-01`, `CONST-SEC-02`, `CONST-DOM-02` | `tests/parsers/packages-and-tickets.test.ts` | `npm test` + live `upsky_tickets_search` |
