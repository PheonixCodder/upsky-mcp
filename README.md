# `upsky-mcp` — Al Ramlah Travels · UpSky B2B Agent Portal MCP Server & CLI

> **Read-only Model Context Protocol (MCP) server and operator CLI** built for **Al Ramlah Travels (`سفريات الرملة`)** to search, filter, compare, price, and quote **Full Umrah Packages** and **Group Air Tickets** from the **UpSky Group of Travels B2B Agent Portal (`https://upsky.pk`)** over a dedicated local Chrome DevTools Protocol (`CDP :9334`) session.

---

## Why `upsky-mcp` Exists

On `https://upsky.pk`, wholesale Umrah inventory is split across **Non-Commission Packages** and **Commission Packages** (`75+` flight cards expanding via `SHOW DETAILS` into `250+` nested Makkah/Madinah hotel combinations), alongside multi-tab **Group Air Tickets v2** (`Umrah`, `UAE One Way`, `KSA One Way`, `All Types`). Manually opening every card, checking live seats, comparing net vs. commission-adjusted rates, verifying walking distances, and calculating family + markup math takes several minutes per inquiry.

`upsky-mcp` turns natural-language or CLI queries into **sub-second ranked results** (after a single read-only portal fetch cached for `180s`), complete with:
- **Cross-Tab True-Net Ranking** (`Non-Commission` vs. `Commission` evaluated side by side)
- **Smart Multi-Room & Distance-Band Discovery** (`Sharing`, `Quint`, `Quad`, `Triple`, `Double`, progressive Haram walking tiers, 40-Salah Madinah nights, and automatic `nearMisses`)
- **Full Package vs. DIY Group Ticket Arbitrage** (`upsky_package_vs_ticket` implied land-cost engine)
- **Selective `MAKE POSTER` PNG Exports** (custom markup + selective hotel rows and room columns)
- **Client-Safe Al Ramlah WhatsApp Quotes & Studio Exports** (`100%` stripped of wholesale costs, commissions, `AG#`/`UPV` codes, and supplier branding)

---

## Architecture

```mermaid
flowchart LR
  Client["MCP Client (Antigravity / Claude / Codex) or CLI"] -->|"stdio / CLI"| Entry["src/index.ts + 45s TaskTracker"]
  Entry -->|"First Process (:8788 Owner)"| Local["LocalCore (src/core.ts)"]
  Entry -->|"Sibling Process (X-Upsky-Token)"| Remote["RemoteCore -> 127.0.0.1:8788"]
  Local -->|"FIFO Page Mutex"| Chrome["Dedicated Chrome (127.0.0.1:9334)"]
  Local -.->|"Single-Attempt Auto-Login"| Vault["~/.upsky-mcp/.env (Outside Git)"]
  Chrome -->|"Read-Only + 180s TTL Cache"| Packages["upsky.pk/package2/index.php"]
  Chrome -->|"Read-Only + 180s TTL Cache"| Tickets["upsky.pk/groups-by-filter-new.php"]
  Chrome -->|"PNG Export"| Poster["upsky.pk/package2/poster.php"]
```

- **Single-Owner Localhost Coordinator (`127.0.0.1:8788`)**: The first `upsky-mcp` process elects itself `"owner"` of Chrome CDP (`:9334`) and writes a `0600` random secret to `~/.upsky-mcp/token`. Any additional IDE tabs or agent sessions automatically connect as authenticated `RemoteCore` `"client"` proxies (`Host` allowlist + `X-Upsky-Token`) so Chrome never suffers profile lock collisions.
- **FIFO Browser Mutex & Hybrid `PHPSESSID` Recovery**: Concurrent tool calls serialize cleanly through `withBrowserPageLock`. Because `upsky.pk` uses session-only PHP cookies (`PHPSESSID`), `gotoAuthenticatedPortalUrl` detects mid-session logouts and performs a **single-attempt auto-re-login** from `~/.upsky-mcp/.env` (preventing account lockouts if credentials ever change).
- **45s Timeout Shield (`TaskTracker`)**: Any slow portal load crossing `45s` returns `{ still_working: true, task_id }` instead of timing out the MCP client, resumable via `upsky_wait`.

---

## Safety & Domain Invariants (`CONST-*`)

Enforced by code, Vitest suites, and `npm run cdd:check` ([`docs/CONSTITUTION.md`](docs/CONSTITUTION.md)):

| Rule ID | Guarantee |
| :--- | :--- |
| **`CONST-SEC-01`** | **100% Read-Only Portal Operation** — Hard runtime and static-test ban against clicking or submitting `Book Now`, `Make TopUp`, `confirm-package-old.php`, or `ajax-book1.php`. |
| **`CONST-SEC-02`** | **Zero Credential / Cookie Leakage** — Credentials live strictly outside Git in `~/.upsky-mcp/.env`; `src/logger.ts` scrubs passwords, emails, tokens, agent IDs, PNRs, and `PHPSESSID` on `stderr`. |
| **`CONST-SEC-03`** | **Wholesale & Supplier Redaction** — `assertZeroSupplierLeakage()` guarantees zero `trueNetPkr`, `commission`, `AG#`, `UPV`, or `UpSky` strings ever appear in client-facing quotes. |
| **`CONST-SEC-04`** | **100% Zod & Strict TypeScript** — Every MCP input, coordinator payload, and scraped record is Zod-validated; `0` `any`, `@ts-ignore`, `@ts-expect-error`, or `eslint-disable`. |
| **`CONST-DOM-01`** | **`"On Request"` Room Tier Preservation** — `0` or blank supplier room prices remain `"On Request"` (`null`) and never receive markup (`0 + markup` bug prevention). |
| **`CONST-DOM-02`** | **Haramain Family & Split-Room Math** — `Adults + Children` occupy beds and seats; `Infants` occupy `0` beds / `0` seats and pay only `infantPricePkr`. Supports mixed-room `roomAllocations` (e.g., `1 Double + 1 Quad`). |

---

## Quick Start

### 1. Prerequisites
- **Node.js `22+` LTS** and `npm`
- **Google Chrome** installed locally (Windows, macOS, or Linux)

### 2. Install & Build
```bash
npm install
npm run build
```

### 3. Authenticate Your Dedicated Chrome Profile
`upsky-mcp` uses an isolated Chrome profile at `~/.upsky-mcp/chrome-profile` (`127.0.0.1:9334`) so it never touches your personal browser tabs.

**Option A — Hybrid Auto-Login (Recommended):**
Create `~/.upsky-mcp/.env` (`C:\Users\<you>\.upsky-mcp\.env` on Windows) outside the repository:
```ini
UPSKY_AGENT_CODE=your_agent_code
UPSKY_EMAIL=your_registered_email
UPSKY_PASSWORD=your_password
```
`upsky-mcp` will launch Chrome on `:9334` and re-authenticate automatically whenever `PHPSESSID` expires.

**Option B — Manual Browser Sign-In:**
```bash
npm run login
```
Sign in once inside the dedicated Chrome window opened at `https://upsky.pk/agent-login.php`, then verify readiness:
```bash
npm run cli -- status
```

---

## Connecting to MCP Clients

Workspace configs are pre-wired in [`.mcp.json`](.mcp.json), [`.gemini/settings.json`](.gemini/settings.json), and [`.agents/plugins/upsky-workspace/mcp_config.json`](.agents/plugins/upsky-workspace/mcp_config.json).

To register `upsky` globally in **Antigravity**, **Claude Desktop**, **Claude Code**, or **Cursor**:

```json
{
  "mcpServers": {
    "upsky": {
      "command": "node",
      "args": ["C:/dev/upsky-mcp/dist/index.js"]
    }
  }
}
```

### Optional Environment Variables
| Variable | Default | Description |
| :--- | :--- | :--- |
| `UPSKY_DATA_DIR` | `~/.upsky-mcp` | Directory for isolated `chrome-profile/`, `.env` vault, and coordinator `token` |
| `UPSKY_CDP_PORT` | `9334` | Local Chrome DevTools Protocol port (`127.0.0.1` only) |
| `UPSKY_COORDINATOR_PORT` | `8788` | Single-owner localhost HTTP coordinator port (`127.0.0.1` only) |
| `UPSKY_MCP_PATIENCE_MS` | `45000` | Timeout threshold (`ms`) before handing back `still_working: true` + `task_id` |
| `UPSKY_POSTER_OUT_DIR` | `~/upsky-mcp-out/posters` | Output directory for exported `MAKE POSTER` PNGs |
| `ALRAMLAH_SYNC_URL` | `http://localhost:3000/api/admin/vendor-sync` | Allowlisted Al Ramlah Travels vendor-sync endpoint (`localhost`, `127.0.0.1`, or `https://alramlahtravels.com/...`) |
| `ALRAMLAH_SYNC_TOKEN` | _(optional)_ | Bearer token for `upsky_push_alramlah` (set in `process.env` or `~/.upsky-mcp/.env`) |

---

## MCP Tools & Resource (`11` Tools + `upsky://playbook`)

| Tool / Resource | Purpose & Key Capabilities |
| :--- | :--- |
| **`upsky_status`** | Checks Chrome CDP (`:9334`), signed-in agency (`Al Ramlah Travels`), `PHPSESSID` health (auto-logging in if `~/.upsky-mcp/.env` is configured), coordinator role (`owner`/`client`), and playbook. |
| **`upsky_wait`** | Waits for background `task_ids` returned if a slow portal navigation exceeded `45s`. |
| **`upsky_packages_search`** | Searches `package2/index.php` across `both`, `non_commission`, or `commission` tabs. Supports `sector`/`sectors` (with aliases like `"Lahore"`, `"Pindi"`), `airline`/`airlines` (`"Saudia"`, `"Airblue"`), `durationDays`, `departureDateFrom`/`To`, `returnDateFrom`/`To`, multi-room `roomTypes` OR, `preferredMaxDistanceM` + `maxMakkahDistanceM`/`maxMadinahDistanceM`, `makkahHotelQuery`/`madinahHotelQuery`/`excludeHotelQuery`, `minMadinahNights` (40-Salah), `excludeLateNightDeparture`/`Return`, `minTrueNetPkr`/`maxTrueNetPkr`, `clientBudgetPkr` + `minMarginPerPersonPkr`, `roomAllocations`, `groupByFlight`, and automatic `nearMisses`. |
| **`upsky_packages_compare`** | Head-to-head `Non-Commission` vs. `Commission` comparison computing True-Net per-person savings, family savings, and independent `perTierComparisons` when multiple `roomTypes` are passed. |
| **`upsky_package_details`** | Returns full outbound/return flight legs and all nested `SHOW DETAILS` hotel rows + room-tier pricing (`Sharing`, `Quint`, `Quad`, `Triple`, `Double`) and `dataWarnings` for a `packageId` (`"662"` or `"UPV662"`). |
| **`upsky_package_vs_ticket`** | Matches a Full Umrah Package against live Group Air Tickets (`±maxDateDeltaDays`) on the same sector/airline to compute exact **implied Visa + Hotels + Transport land cost** per person and per night vs. an optional `diyLandCostPerPersonPkr`. |
| **`upsky_package_poster`** | Renders `package2/poster.php` (`classic`, `royal_gold`, `modern_dark`, `clean_minimal`) to PNG with optional agency markup, selective hotel rows (`includeHotelOptionIds` / `maxHaramDistanceM`), and selective room columns (`includeRoomColumns`, always preserving Makkah/Madinah hotel columns). |
| **`upsky_tickets_search`** | Searches `groups-by-filter-new.php` across `umrah`, `uae_one_way`, `ksa_one_way`, `all`, `oman_one_way`, and `uk_one_way` with `tripType` (`round_trip` \| `one_way`), origin-anchored directional sectors, flight time windows, live `ava_seats`, infant fares, margin guards, and `nearMisses`. |
| **`upsky_format_quote`** | Generates a copy-ready, wholesale-redacted **Al Ramlah Travels** WhatsApp quote for selected `optionKeys` and/or `ticketGroupIds` (supports single-tier and split-room family totals). |
| **`upsky_export_alramlah`** | Exports selected/filtered packages and optional group tickets into `al-ramlah-vendor-sync/v2` JSON (`packages[]` + `tickets[]` with wholesale `trueNetPkr`, `0`-tier preserved as `null`, `OD-07`). |
| **`upsky_push_alramlah`** | Builds `al-ramlah-vendor-sync/v2` JSON and `POST`s it with `Bearer` auth (`ALRAMLAH_SYNC_TOKEN`) to Al Ramlah Travels `/api/admin/vendor-sync` (URL allowlist hard-bans `upsky.pk`). |
| **`upsky://playbook`** | MCP resource documenting operational workflow, cross-tab True-Net comparison rules, and safety invariants. |

---

## Operator CLI (`npm run cli`)

Run searches and diagnostics directly from PowerShell or Bash without an MCP host:

```bash
# 1. Check Chrome CDP, portal login & coordinator status
npm run cli -- status

# 2. Search 21-day Lahore packages (Sharing & Double, <=800m Haram walk, <=PKR 300k budget, +PKR 5k margin)
npm run cli -- packages --tab both --sector Lahore --duration 21 --rooms double,sharing --preferred-dist 500 --max-makkah-dist 800 --max-madinah-dist 800 --budget 300000 --min-margin 5000 --sort distance_tier_then_price --group-flights

# 3. Search round-trip Umrah group tickets from Lahore for 2 adults (no late-night return)
npm run cli -- tickets --category umrah --trip-type round_trip --sector LHE-JED-LHE --adults 2 --no-late-return --limit 10

# 4. Evaluate Full Package UPV648 vs. Group Ticket + PKR 110,000 DIY land cost for 4 adults
npm run cli -- vs-ticket UPV648 --room quad --diy-land 110000 --adults 4
```

### CLI Flags Reference
- **Common**: `--sector`, `--sectors`, `--airline`, `--airlines`, `--adults`, `--children`, `--infants`, `--budget`, `--min-margin`, `--min-price`, `--markup-pkr`, `--markup-pct`, `--no-redeye`, `--no-late-return`, `--limit`, `--refresh`
- **`packages`**: `--tab <both|non_commission|commission>`, `--room <sharing|quint|quad|triple|double>`, `--rooms <csv>`, `--duration <days>`, `--preferred-dist <m>`, `--max-makkah-dist <m>`, `--max-madinah-dist <m>`, `--min-madinah-nights <n>`, `--return-by <YYYY-MM-DD>`, `--exclude-hotel <csv>`, `--sort <lowest_true_net|distance_tier_then_price|lowest_family_total|nearest_haram|earliest_departure|best_value>`, `--group-flights`
- **`tickets`**: `--category <umrah|uae_one_way|ksa_one_way|all|oman_one_way|uk_one_way>`, `--trip-type <any|round_trip|one_way>`
- **`vs-ticket <packageId>`**: `--room <tier>`, `--diy-land <pkr>`, `--adults <n>`, `--children <n>`, `--infants <n>`

---

## Repository Layout

```text
upsky-mcp/
├── src/
│   ├── index.ts                 # MCP stdio entrypoint (11 tools + upsky://playbook)
│   ├── core.ts                  # Zod-validated LocalCore orchestrator & schemas
│   ├── server.ts / remote.ts    # Single-owner :8788 HTTP coordinator & sibling client proxy
│   ├── chrome.ts                # Dedicated Chrome CDP (:9334) launcher & FIFO page mutex
│   ├── patience.ts              # 45s TaskTracker timeout shield (upsky_wait)
│   ├── auth-vault.ts            # ~/.upsky-mcp/.env loader & Al Ramlah sync config reader
│   ├── logger.ts                # PKT-timestamped stderr logger with secret/cookie/token scrubbing
│   ├── cli.ts / login.ts        # Operator CLI & manual Chrome login helper
│   ├── discover.ts              # Read-only empirical DOM/XHR discovery script
│   ├── site/
│   │   ├── session.ts           # PHPSESSID detector & single-attempt auto-re-authentication
│   │   ├── selectors.ts         # Centralized portal URLs, selectors & CONST-SEC-01 blocklist
│   │   ├── packages.ts          # Dual-tab package2/index.php + SHOW DETAILS extractor & cache
│   │   ├── tickets.ts           # Multi-tab groups-by-filter-new.php extractor, cache & nearMisses
│   │   └── poster.ts            # Selective row/column poster.php PNG renderer
│   ├── domain/
│   │   ├── pricing.ts           # True-Net, On-Request guard, Haramain family & split-room math
│   │   ├── ranking.ts           # Multi-room OR, distance bands, deadlines, blacklists & compare
│   │   ├── aliases.ts           # Airline/city/IATA aliases & origin-anchored sector matcher
│   │   └── land-cost.ts         # Full Package vs. Group Ticket implied land-cost engine
│   └── formatters/
│       ├── whatsapp-quote.ts    # Client-safe Al Ramlah WhatsApp quote formatter (CONST-SEC-03)
│       └── alramlah-studio.ts   # al-ramlah-vendor-sync/v2 builder & Bearer push client (OD-07)
├── tests/                       # 10 Vitest suites (hermetic tests against scrubbed fixtures)
├── scripts/verify-cdd.mjs       # 8-gate CDD, SDD, Skills, Link, Spec & Prompt Ledger verifier
├── docs/
│   ├── CONSTITUTION.md          # Non-negotiable security & domain invariants (CONST-*)
│   ├── OWNER_DECISIONS.md       # Ratified architectural & product decisions (OD-01..OD-07)
│   ├── INDEX.md                 # Capability-to-Code-to-Test Atlas
│   ├── scope/scope.md           # Ordered vertical slice tracker (Features #1..#11)
│   ├── specs/0001..0010-*/      # Accepted SDD specifications (index.md, rationale.md, verify.md)
│   └── journal/PROMPT_LEDGER.md # Append-only verbatim Prompt & Task Ledger (CONST-CDD-01)
└── .agents/skills/              # 11 workspace skills (SDD lifecycle + upsky-portal-dom + prompt-ledger)
```

---

## Development & Verification Gates

Every change in this repository is governed by Context-Driven & Spec-Driven Development (`CDD + SDD`):

```bash
npm run cdd:check    # 8-gate governance, link, skill, spec & prompt ledger check
npm run typecheck    # Strict TypeScript check (tsc --noEmit)
npm run lint         # ESLint check (0 errors, 0 warnings)
npm test             # Run all 9 hermetic Vitest suites (28 tests)
npm run build        # Compile TypeScript ESM to dist/
```
