# `upsky-mcp` — Constitutional Invariants & Non-Negotiable Ground Truth

**Version**: `1.2.0`  
**Owner Decisions Baseline**: [`OWNER_DECISIONS.md`](OWNER_DECISIONS.md) (`OD-01`–`OD-07`, plus `Al Ramlah Spec 0044` / `OD-13` anti-burst pacing)  
**Enforcement Gate**: `node scripts/verify-cdd.mjs` (`npm run cdd:check`)

> [!IMPORTANT]
> **Constitutional Supremacy**: No specification (`0001+`), `/develop` build task, `/check` verification, or refactor may violate any invariant in this registry unless explicitly amended by a ratified Owner Decision (`OD-*`) and reconciled across code, tests, and `npm run cdd:check`. Every spec MUST cite its applicable `CONST-*` IDs in its header and trace them into `AC-N` acceptance criteria and automated tests.

---

## 1. Security, Safety & Isolation Invariants (`CONST-SEC-01`..`CONST-SEC-05`)

| ID | Rule | Enforced Invariants & Authoritative Anchors |
| :--- | :--- | :--- |
| **`CONST-SEC-01`** | **Zero Booking & Zero Financial Mutation Hard-Ban (`OD-03`, `OD-07`)** | Runtime code in `src/` MUST NEVER click, submit, or invoke `Book Now`, PNR booking forms, seat hold endpoints, `Make TopUp`, or account mutation endpoints on `upsky.pk`. Permitted portal interactions are strictly read-only session checks, login on `agent-login.php`, tab/filter/detail toggling, and `MAKE POSTER` downloads. Outbound B2B sync pushes (`pushAlRamlahVendorSync`) MUST allowlist `http://localhost:...`, `http://127.0.0.1:...`, or `https://alramlahtravels.com/...` and NEVER target `upsky.pk`. Enforced by static and unit assertions in `tests/`. |
| **`CONST-SEC-02`** | **Zero Credential, Cookie, or Token Leakage (`OD-01`, `OD-02`, `OD-07`)** | `UPSKY_AGENT_CODE`, `UPSKY_EMAIL`, `UPSKY_PASSWORD`, `ALRAMLAH_SYNC_TOKEN`, `PHPSESSID`, and `~/.upsky-mcp/token` MUST live strictly outside the repository (`~/.upsky-mcp/` or runtime `process.env`). `src/logger.ts` and `src/discover.ts` scrub credentials, session cookies, emails, `ALRAMLAH_SYNC_TOKEN`, and `Bearer` authorization tokens before writing stderr logs, throwing HTTP errors, or saving test fixtures. If CAPTCHA or login errors appear, auto-login aborts immediately without retrying. |
| **`CONST-SEC-03`** | **Client-Facing Wholesale & Commission Redaction vs. Agency B2B Sync (`OD-05`, `OD-07`)** | Client-facing quote formatters (`upsky_format_quote`) MUST strip `100%` of supplier wholesale net rates (`trueNetPkr`, `rawNetPkr`), agent commissions (`commissionPkr`), commission tab labels, and supplier `AG#`/`UPV` identifiers, emitting only retail PKR figures and Al Ramlah Travels branding (`+92 327 4029701`). By contrast (`OD-07`), authenticated agency-internal B2B sync tools (`upsky_export_alramlah` v2 & `upsky_push_alramlah`) emit `al-ramlah-vendor-sync/v2` `trueNetPkr` (`packages[]` + `tickets[]`) exclusively to Al Ramlah Travels' admin-gated `/api/admin/vendor-sync` inbox. |
| **`CONST-SEC-04`** | **100% Entrypoint & Parser Zod Validation + Strict TS (`OD-06`)** | Every MCP tool input, HTTP coordinator request, and parsed portal record validates via `zod` schemas. Source and test files MUST contain `0` `any`, `@ts-ignore`, `@ts-expect-error`, or `eslint-disable`, and runtime modules MUST never write non-JSON-RPC text to `process.stdout`. |
| **`CONST-SEC-05`** | **Non-Colliding Localhost Single-Owner Lock (`OD-05`)** | Coordinator binds strictly to `127.0.0.1:8788` (`UPSKY_MCP_PORT`) enforcing `Host` header allowlisting (`127.0.0.1:8788`, `localhost:8788`) and constant-time `X-Upsky-Token` validation (`~/.upsky-mcp/token`, `0600`). Dedicated Chrome uses `~/.upsky-mcp/chrome-profile` on CDP `127.0.0.1:9334` (`UPSKY_MCP_CDP_PORT`), preventing collisions with `flow-mcp` (`:8787` / `:9333`). |

---

## 2. Domain & Commercial Invariants (`CONST-DOM-01`..`CONST-DOM-03`)

| ID | Rule | Enforced Invariants & Authoritative Anchors |
| :--- | :--- | :--- |
| **`CONST-DOM-01`** | **Cross-Tab True-Net & `"On Request"` (`0`-Tier) Integrity (`OD-04`)** | On `Non-Commission Packages`, `trueNetPkr = rawPricePkr`. On `Commission Packages`, `trueNetPkr = rawPricePkr - commissionPkr` (when commission is positive and subtracted from gross; empirically verified against live `package2/index.php` in Slice 1). Any `0`, `null`, or missing room occupancy tier (`Sharing`/`Quint`/`Quad`/`Triple`/`Double`) MUST remain `null` (`"On Request"`), NEVER `0 + markupPkr`. |
| **`CONST-DOM-02`** | **Haramain Family Bed/Seat vs Infant Math (`OD-04`)** | `billableBedsAndSeats = Adults + Children`. `Infants (<2 yrs)` consume `0` hotel beds and `0` flight/bus seats while adding `infants * infantPricePkr` when an infant rate is specified. Seat capacity filters enforce `seatsAvailable >= Adults + Children`. |
| **`CONST-DOM-03`** | **Empirical Portal Provenance & Explicit Cache Freshness** | Every search and comparison output MUST include `fetchedAtPkt` (`Asia/Karachi`), `cacheHit`, `cacheAgeSeconds` (default `180s` TTL, bypassable with `refresh: true`), `tabSource`, and `sourceUrl`. Missing optional fields return `null` rather than fabricated defaults. |

---

## 3. Context & Spec-Driven Governance Invariants (`CONST-CDD-01`)

| ID | Rule | Enforced Invariants & Authoritative Anchors |
| :--- | :--- | :--- |
| **`CONST-CDD-01`** | **Verbatim Prompt, Decision & Task Ledger Supremacy (`OD-06`)** | Every user prompt from `P-001` onward, every ratified `OD-*` decision, every `Spec NNNN`, and every slice/task outcome MUST be recorded in [`journal/PROMPT_LEDGER.md`](journal/PROMPT_LEDGER.md) and linked to its session entry in `docs/journal/sessions/`. Enforced deterministically by Gate 8 of `scripts/verify-cdd.mjs` (`npm run cdd:check`). |

---

## 4. Anti-Burst Pacing & Circuit-Breaker Invariants (`CONST-SYNC-02`)

| ID | Rule | Enforced Invariants & Authoritative Anchors |
| :--- | :--- | :--- |
| **`CONST-SYNC-02`** | **Single-Concurrency Human Jitter, Zero Retries & 60-Minute Cooldown (`Spec 0044` / `OD-13`)** | All `upsky.pk` PHP navigations MUST serialize at `concurrency = 1` via `withBrowserPageLock` and `waitForUpskyPacingSlot()` (`src/site/pacing.ts`), enforcing `5,000–9,000ms` randomized human jitter between consecutive `gotoAuthenticatedPortalUrl` page loads (`0ms` default under `VITEST`/`NODE_ENV=test` unless testing pacing). HTTP `429`, `403`, `502`, `503`, `504`, or `SELECTORS.login.captchaFrame` MUST perform `0` retries, persist a 60-minute `cooldown.json` under `HOME_DIR`, and throw `UpskyCooldownError` (`status: number | "challenge"`). `exportAlramlah` defaults to `sweepAllTicketCategories = false` (1 single `groups=all` fetch with `compact_view.php` fallback only if empty), sweeping all 6 category tabs only when explicitly opted in. |
