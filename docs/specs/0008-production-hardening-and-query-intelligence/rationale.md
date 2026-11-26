# 0008. Production Hardening, Travel-Trade Alias Intelligence & Complete Ticket/Itinerary Parity: Decision Record

**Spec**: [index.md](./index.md)
**Date**: 2026-11-25

## Context

The `P-009` live portal audit across all `77` package cards (`255` hotel options) and all `6` Group Ticket tabs (`40` blocks) exposed concrete production edge cases:
1. UpSky stores carrier names as `"saudi arabian airlines"` rather than `"Saudia"` or `"SV"`.
2. `UPV596` Option `677` contains `Madinah: "—"` and `6` Makkah nights on a `21-day` flight.
3. Parallel MCP tool calls share one Chrome CDP `Page` and would collide without a FIFO lock.
4. An idle tab whose `PHPSESSID` expired mid-day still shows the cached authenticated navbar before `page.goto()`, requiring post-navigation login redirect detection so `0`-card login HTML is never cached.
5. `upsky_tickets_search` needed full parity with `upsky_packages_search` (`nearMisses` for `1`-seat `03 Dec` -> `12`-seat `04 Dec`, `tripDaysMin`/`Max`, margin guard, `2 PC` baggage, `.callnow` + currency safety, and empty-tab context).

## Rationale

Centralizing alias/time/baggage/weekday logic in `src/domain/aliases.ts`, serializing CDP `Page` access in `src/chrome.ts`, and verifying authentication *after* navigation in `src/site/session.ts` hardens every tool uniformly without duplicating heuristics.
