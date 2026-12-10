# Scope: upsky-mcp

A local TypeScript MCP server and CLI for Al Ramlah Travels that drives the UpSky Group of Travels B2B Agent Portal (`https://upsky.pk`) in an isolated Chrome CDP session to search, compare, price, and format Full Umrah Packages and Group Air Tickets with full CDD + SDD traceability.

**Build approach:** Tracer Bullet (vertical slices built end to end through Playwright CDP / empirical fixtures, Zod domain pricing, MCP tools, and Vitest verification).
**Workflow:** Beta (`/architect` -> `/develop` -> `/check verify` -> `/test` -> `/sync`, gated by `npm run cdd:check`).

## At a glance

| # | Feature | Phase | Status |
| --- | --- | --- | --- |
| 1 | CDD/SDD governance, 11 skills & verbatim prompt ledger | Foundation | done |
| 2 | Stack, single-owner coordinator & MCP timeout shield | Foundation | done |
| 3 | Hybrid PHPSESSID session guard & live UpSky portal discovery | Slice 1 | done |
| 4 | Full Umrah Packages cross-tab search, True-Net pricing & ranking | Slice 2 | done |
| 5 | Group Air Tickets v2 multi-tab search & comparison | Slice 3 | done |
| 6 | Safe poster export, Al Ramlah formatters & CLI | Slice 4 | done |
| 7 | Multi-harness MCP wiring, live verification & certification | Slice 5 | done |
| 8 | Smart multi-room search, distance tiers, margin guard & selective posters | Slice 6 | done |
| 9 | Production hardening, alias intelligence & complete ticket/itinerary parity | Slice 7 | done |
| 10 | Directional routing, return deadlines, hotel blacklists & land-cost evaluator | Slice 8 | done |
| 11 | Unified Al Ramlah Vendor Sync v2 (`packages[]` + `tickets[]` true-net push) | Slice 9 | done |
| 12 | Anti-burst pacing, 60-minute circuit breaker & single-page ticket default | Slice 10 | done |

## Foundations

### 1. CDD/SDD governance, 11 skills & verbatim prompt ledger · done

Bootstrap `AGENTS.md`, `CLAUDE.md`, `PRODUCT.md`, `CONSTITUTION.md`, `OWNER_DECISIONS.md`, `INDEX.md`, `PROMPT_LEDGER.md`, the 9 `jsmastery-pro/skills` + 2 domain skills (`upsky-portal-dom`, `prompt-ledger`), and the 8-gate `scripts/verify-cdd.mjs` verifier.
**Done when:** all governance docs, 11 skills, and prompt entries `P-001`–`P-006` exist and `node scripts/verify-cdd.mjs` passes `8/8` gates.

- [x] Capture owner decisions (`OD-01`–`OD-06`) & invariants (`CONST-*`)
- [x] Install 9 lifecycle skills + 2 UpSky/ledger skills in `.agents/skills/`
- [x] Verify 8/8 gates pass via `node scripts/verify-cdd.mjs`

### 2. Stack, single-owner coordinator & MCP timeout shield · done

Stand up the TypeScript ESM package, cross-platform Chrome CDP launcher (`:9334`), single-owner localhost coordinator (`127.0.0.1:8788` + `X-Upsky-Token`), `RemoteCore` sibling proxy, PII-redacting stderr logger, and 45s `patient()` timeout shield (`upsky_status`, `upsky_wait`).
**Done when:** `npm run build`, `npm run typecheck`, `npm run lint`, `npm test`, and `npm run cdd:check` all pass cleanly.
spec [0001](docs/specs/0001-stack-and-mcp-coordinator/index.md) · code in `src/index.ts`, `src/server.ts`, `src/chrome.ts`, `src/patience.ts`

- [x] Design it (spec): `/architect stack & coordinator`
- [x] Build it: `/develop stack & coordinator`
- [x] Verify it: `/check verify stack & coordinator`
- [x] Test it: `/test stack & coordinator`

## Slice 1: Hybrid PHPSESSID session guard & live UpSky portal discovery

### 3. Hybrid PHPSESSID session guard & live UpSky portal discovery · done

Implement `npm run login`, hybrid `ensureAuthenticated()` (`PHPSESSID` check + optional single-attempt `~/.upsky-mcp/.env` auto-login), centralized `selectors.ts`, and `npm run discover` to capture real scrubbed DOM/XHR snapshots from `index.php`, `package2/index.php`, and `groups-by-filter-new.php`.
**Done when:** owner logs into dedicated Chrome / configures `.env`, `npm run discover` captures sanitized snapshots of both target pages, and session/security unit tests pass.
spec [0002](docs/specs/0002-session-and-portal-discovery/index.md) · code in `src/login.ts`, `src/discover.ts`, `src/site/session.ts`

- [x] Design it (spec): `/architect session & portal discovery`
- [x] Build it: `/develop session & portal discovery`
- [x] Verify it: `/check verify session & portal discovery`
- [x] Test it: `/test session & portal discovery`

## Slice 2: Full Umrah Packages cross-tab search, True-Net pricing & ranking

### 4. Full Umrah Packages cross-tab search, True-Net pricing & ranking · done

Extract and cache Full Umrah Packages across `Non-Commission` and `Commission` tabs (including `SHOW DETAILS` hotels, distances, flights, and room tiers), compute `trueNetPkr` + markup + Haramain family totals (`0`-tier `"On Request"`), and expose `upsky_packages_search`, `upsky_packages_compare`, and `upsky_package_details`.
**Done when:** MCP tools filter, compare, and rank real UpSky Umrah packages accurately against live portal figures and pass fixture tests.
spec [0003](docs/specs/0003-full-umrah-packages-search/index.md) · code in `src/domain/pricing.ts`, `src/domain/ranking.ts`, `src/site/packages.ts`

- [x] Design it (spec): `/architect full umrah packages search`
- [x] Build it: `/develop full umrah packages search`
- [x] Verify it: `/check verify full umrah packages search`
- [x] Test it: `/test full umrah packages search`

## Slice 3: Group Air Tickets v2 multi-tab search & comparison

### 5. Group Air Tickets v2 multi-tab search & comparison · done

Extract and filter `groups-by-filter-new.php` across `Umrah`, `UAE One Way`, `KSA One Way`, and `All Types` by sector, airline, dates, trip duration, baggage, meal, seats, and PKR fare via `upsky_tickets_search` while enforcing `CONST-SEC-01` (`0` `Book Now` actions).
**Done when:** `upsky_tickets_search` returns accurate filtered group ticket blocks across categories and passes fixture tests.
spec [0004](docs/specs/0004-group-air-tickets-search/index.md) · code in `src/site/tickets.ts`

- [x] Design it (spec): `/architect group air tickets search`
- [x] Build it: `/develop group air tickets search`
- [x] Verify it: `/check verify group air tickets search`
- [x] Test it: `/test group air tickets search`

## Slice 4: Safe poster export, Al Ramlah formatters & CLI

### 6. Safe poster export, Al Ramlah formatters & CLI · done

Add `upsky_package_poster` (`MAKE POSTER` download with optional markup and template selection), `upsky_format_quote` (wholesale-redacted Al Ramlah Travels WhatsApp quote), `upsky_export_alramlah` (Studio-compatible JSON), and a local CLI (`npm run cli -- status | packages | tickets`).
**Done when:** poster export downloads cleanly, quote formatter passes `0%` wholesale/commission leak tests (`CONST-SEC-03`), and CLI works end to end.
spec [0005](docs/specs/0005-poster-export-and-formatters/index.md) · code in `src/site/poster.ts`, `src/formatters/whatsapp-quote.ts`, `src/formatters/alramlah-studio.ts`, `src/cli.ts`

- [x] Design it (spec): `/architect poster export & formatters`
- [x] Build it: `/develop poster export & formatters`
- [x] Verify it: `/check verify poster export & formatters`
- [x] Test it: `/test poster export & formatters`

## Slice 5: Multi-harness MCP wiring, live verification & certification

### 7. Multi-harness MCP wiring, live verification & certification · done

Verify portable MCP configuration across Antigravity / Claude / Gemini, run end-to-end live verification queries against `upsky.pk`, pass all 8 `cdd:check` gates + Vitest suite, and author the final `walkthrough.md`.
**Done when:** live agent queries match the UpSky portal 1:1 and all automated gates are green.
spec [0006](docs/specs/0006-mcp-wiring-and-certification/index.md) · code in `src/core.ts`, `src/remote.ts`, `src/index.ts`, `.mcp.json`

- [x] Design it (spec): `/architect mcp certification`
- [x] Build it: `/develop mcp certification`
- [x] Verify it: `/check verify mcp certification`
- [x] Test it: `/test mcp certification`


## Slice 6: Smart multi-room search, distance tiers, margin guard & selective posters

### 8. Smart multi-room search, distance tiers, margin guard & selective posters · done

Add single-call multi-room OR filtering (`roomTypes`), progressive Haram distance bands (`<=500m`, `501 to 600m`, `601 to 800m`) with near-miss reporting and flight-card grouping, client retail budget + minimum agency margin guard, mixed-room family allocations (`1 Triple + 1 Double`), and selective hotel-row filtering on exported posters.
**Done when:** natural-language multi-tier and progressive-distance prompts return complete grouped matches + near-misses in one call, margin and mixed-room math pass Vitest, selective poster export hides excluded hotel rows on live `upsky.pk`, and `npm run cdd:check` passes `8/8`.
spec [0007](docs/specs/0007-smart-package-discovery-and-agency-quoting/index.md) · code in `src/domain/pricing.ts`, `src/domain/ranking.ts`, `src/site/poster.ts`, `src/formatters/whatsapp-quote.ts`

- [x] Design it (spec): `/architect smart package discovery & agency quoting`
- [x] Build it: `/develop smart package discovery & agency quoting`
  - [x] Milestone 1: Multi-room OR filtering, progressive Haram distance bands, near-miss diagnostics, uncapped limits & flight-card grouping (`ranking.ts`)
  - [x] Milestone 2: Client retail budget + minimum profit margin guard & mixed-room group allocations (`pricing.ts`, `ranking.ts`, `whatsapp-quote.ts`)
  - [x] Milestone 3: Selective hotel-row filtering on `poster.php` (`poster.ts`) + `core.ts` / `cli.ts` wiring
- [x] Verify it: `/check verify smart package discovery & agency quoting`
- [x] Test it: `/test smart package discovery & agency quoting`


## Slice 7: Production hardening, alias intelligence & complete ticket/itinerary parity

### 9. Production hardening, alias intelligence & complete ticket/itinerary parity · done

Harden `upsky-mcp` for live production load: serialize concurrent CDP page operations via a FIFO mutex, recover automatically when idle `PHPSESSID` sessions redirect mid-navigation without poisoning the `180s` cache, resolve Pakistani travel-trade airline/city aliases (`Saudia`, `SV`, `PA`, `Pindi`, `Madinah`) and multi-sector OR arrays, filter corrupted/incomplete hotel rows (`UPV596:677`) by default, add 40-Salah night counts, flight time-of-day / weekday / direct-flight filters, full Group Tickets v2 parity (`nearMisses`, `tripDaysMin`/`Max`, margin guard, `2 PC` baggage, `.callnow` + currency safety), low-seat/cache-age warnings, and selective poster room-column toggles.
**Done when:** parallel live `upsky_packages_search` + `upsky_tickets_search` calls succeed without navigation races, `"Saudia"` / `"Pindi"` aliases match live inventory, `UPV596:677` is flagged and excluded by default, ticket `nearMisses` catch `1`-seat `03 Dec` -> `12`-seat `04 Dec`, and all Vitest + `8/8` `cdd:check` gates pass.
spec [0008](docs/specs/0008-production-hardening-and-query-intelligence/index.md) · code in `src/domain/aliases.ts`, `src/chrome.ts`, `src/site/session.ts`, `src/site/packages.ts`, `src/domain/ranking.ts`, `src/site/tickets.ts`, `src/site/poster.ts`

- [x] Design it (spec): `/architect production hardening & query intelligence`
- [x] Build it: `/develop production hardening & query intelligence`
  - [x] Milestone 1: FIFO browser mutex (`chrome.ts`), post-goto `PHPSESSID` redirect recovery (`session.ts`), zero-card cache guard, and IATA/trade alias normalizer (`aliases.ts`)
  - [x] Milestone 2: Incomplete-stay guard (`UPV596`), 40-Salah nights, time-of-day/weekday/direct/route-pattern filters, Quint advisory & low-seat warnings (`packages.ts`, `ranking.ts`)
  - [x] Milestone 3: Group Tickets v2 full parity (`nearMisses`, `tripDaysMin`/`Max`, margin guard, `2 PC` baggage, `.callnow`/currency safety, empty-tab notes) & poster room-column toggles (`tickets.ts`, `poster.ts`, `core.ts`, `cli.ts`)
- [x] Verify it: `/check verify production hardening & query intelligence`
- [x] Test it: `/test production hardening & query intelligence`


## Slice 8: Directional routing, return deadlines, hotel blacklists & land-cost evaluator

### 10. Directional routing, return deadlines, hotel blacklists & land-cost evaluator · done

Deliver the final 7 pre-production capabilities: origin-anchored directional sector matching + `tripType` so inbound `JED-LHE` never matches `LHE-JED-LHE`, package `returnDateFrom`/`returnDateTo` deadlines, `makkahHotelQuery` / `madinahHotelQuery` / `excludeHotelQuery` blacklists, VIP `minTrueNetPkr` / `minRetailPkr` / `minAdultFarePkr` floors, `returnTimeWindows` + `excludeLateNightReturn` + `minOutboundBaggageKg`, the `upsky_package_vs_ticket` implied land-cost evaluator, and apples-to-apples multi-room `upsky_packages_compare`.
**Done when:** all 7 capabilities pass hermetic Vitest tests and live `upsky.pk` verification (`Saudia` Full Package vs `groups-by-filter-new.php` Group Ticket land-cost check) and `npm run cdd:check` passes `8/8`.
spec [0009](docs/specs/0009-directional-routing-deadlines-and-land-cost-parity/index.md) · code in `src/domain/aliases.ts`, `src/domain/land-cost.ts`, `src/domain/ranking.ts`, `src/site/tickets.ts`, `src/core.ts`, `src/index.ts`

- [x] Design it (spec): `/architect directional routing, deadlines & land-cost parity`
- [x] Build it: `/develop directional routing, deadlines & land-cost parity`
  - [x] Milestone 1: Origin-anchored directional sector matching (`aliases.ts`) and Full-Package vs Group-Ticket implied land-cost engine (`land-cost.ts`)
  - [x] Milestone 2: Return-home deadlines, Makkah/Madinah hotel include/exclude blacklists, VIP price floors, return time windows & apples-to-apples `compareCrossTabOptions` (`ranking.ts`, `tickets.ts`)
  - [x] Milestone 3: Wire 10th MCP tool `upsky_package_vs_ticket` across `core.ts`, `remote.ts`, `index.ts`, `cli.ts`, and `playbook.ts` + Vitest & live portal certification
- [x] Verify it: `/check verify directional routing, deadlines & land-cost parity`
- [x] Test it: `/test directional routing, deadlines & land-cost parity`


## Slice 9: Unified Al Ramlah Vendor Sync v2 (`packages[]` + `tickets[]` true-net push)

### 11. Unified Al Ramlah Vendor Sync v2 (`packages[]` + `tickets[]` true-net push) · done

Ratify `OD-07` and upgrade `upsky-mcp` to emit and push the canonical `al-ramlah-vendor-sync/v2` contract (`packages[]` + `tickets[]` with true wholesale net PKR `trueNetPkr`) into Al Ramlah Travels (`POST /api/admin/vendor-sync`) via `upsky_export_alramlah` (v2) and new 11th MCP tool `upsky_push_alramlah`, while enforcing URL allowlisting (never `upsky.pk`), `ALRAMLAH_SYNC_TOKEN` scrubbing, and 100% client quote redaction (`CONST-SEC-03`).
**Done when:** `buildAlRamlahVendorSyncV2`, `pushAlRamlahVendorSync`, all 6 ticket tab mappings, `upsky_export_alramlah` v2, and `upsky_push_alramlah` pass Vitest, strict TS/ESLint, build, and `8/8` `cdd:check` gates.
spec [0010](docs/specs/0010-alramlah-vendor-sync-v2/index.md) · code in `src/formatters/alramlah-studio.ts`, `src/auth-vault.ts`, `src/logger.ts`, `src/core.ts`, `src/remote.ts`, `src/index.ts`

- [x] Design it (spec): `/architect al-ramlah-vendor-sync v2`
- [x] Build it: `/develop al-ramlah-vendor-sync v2`
  - [x] Milestone 1: `loadAlRamlahSyncConfig()`, `logger.ts` token/Bearer scrubbing & IATA metadata helpers (`auth-vault.ts`, `logger.ts`, `aliases.ts`)
  - [x] Milestone 2: Canonical `AlRamlahVendorSyncPayloadV2` Zod schema, `buildAlRamlahVendorSyncV2()` & URL-allowlisted `pushAlRamlahVendorSync()` (`alramlah-studio.ts`)
  - [x] Milestone 3: Upgrade `upsky_export_alramlah` & wire 11th MCP tool `upsky_push_alramlah` across `core.ts`, `remote.ts`, `index.ts`, `playbook.ts` + Vitest & `OD-07` governance
- [x] Verify it: `/check verify al-ramlah-vendor-sync v2`
- [x] Test it: `/test al-ramlah-vendor-sync v2`

## Slice 10: Anti-burst pacing, 60-minute circuit breaker & single-page ticket default

### 12. Anti-burst pacing, 60-minute circuit breaker & single-page ticket default · done

Harden `upsky-mcp` for `Spec 0044` (`CONST-SYNC-02` / `OD-13`) via `src/site/pacing.ts` (`concurrency = 1`, `5–9s` randomized human jitter between consecutive `gotoAuthenticatedPortalUrl` page loads, persistent 60-minute `~/.upsky-mcp/cooldown.json` circuit breaker with `0` retries on `429/403/502/503/504` or `captchaFrame`), expose `cooldown` on `StatusResult`, and default `upsky_export_alramlah` to a single `groups=all` fetch (`sweepAllTicketCategories: false`).
**Done when:** `tests/pacing.test.ts` verifies jitter, 60-minute cooldown trips, single-page `"all"` default vs 6-tab opt-in, and all 5 gates (`typecheck`, `lint`, `test`, `cdd:check`, `build`) pass.
spec [0011](docs/specs/0011-pacing-and-circuit-breaker/index.md) · code in `src/site/pacing.ts`, `src/site/session.ts`, `src/core.ts`

- [x] Design it (spec): `/architect pacing & circuit breaker`
- [x] Build it: `/develop pacing & circuit breaker`
- [x] Verify it: `/check verify pacing & circuit breaker`
- [x] Test it: `/test pacing & circuit breaker`
