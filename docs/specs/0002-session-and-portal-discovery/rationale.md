# 0002. Hybrid `PHPSESSID` Session Guard & Live UpSky Portal Discovery: Decision Record

**Spec**: [index.md](./index.md)
**Date**: 2026-11-25

## Context

1. `https://upsky.pk/agent-login.php` requires three fields: `input[name="agent_id"]` (**Agent Code**), `input[type="email"]` (**Email**), and `input[type="password"]` (**Password**).
2. Closing Chrome logs the agent out because PHP's `PHPSESSID` is a session cookie without persistent `Max-Age`.
3. `https://upsky.pk/index.php` routes to:
   - **Full Umrah Packages** -> `https://upsky.pk/package2/index.php`
   - **Umrah Group Tickets -> V2** -> `https://upsky.pk/groups-by-filter-new.php`

## Options Considered

1. **Option 1 (Chosen — `OD-01` + `OD-02`)**: Dedicated Chrome CDP manual login / local `~/.upsky-mcp/.env` single-attempt auto-re-authentication + empirical sanitized DOM capture.
2. **Option 2**: Manual HTML copy-paste only.

## Empirical Portal Findings (Verified Live on `2026-11-25`)

- **Agency Badge Selectors**:
  - `index.php` & `groups-by-filter-new.php`: `#accountWrap .account-name` and `#accountDropdown .dh-name` (`Al Ramlah Travels`).
  - `package2/index.php`: `.user-pill .pill-text` (`Al Ramlah Travels`).
- **Full Umrah Packages (`https://upsky.pk/package2/index.php`)**:
  - **Single-Load Dual-Tab SSR**: Both `Non-Commission Packages` (`data-comtype="0"`, `25` live cards) and `Commission Packages` (`data-comtype="1"`, `52` live cards) are rendered together inside `#packagesList` (`77` total `.pkg.api-flight-card` elements). `setComTab(0|1)` simply toggles `style.display`.
  - **Card Data Attributes**: `data-comtype`, `data-duration`, `data-airline`, `data-sector`, `data-date`, `data-minprice`, `data-seats`, `data-roomtypes`, `data-distance`, `data-transport`.
  - **Nested Hotel & Room Tier Rows**: `.api-detail-wrap .api-detail-tbody > .api-detail-tr` contains `[data-label="Package"] .api-pkg-badge` (`UPV683`), `[data-label="Makkah Hotel"]`, `[data-label="Madinah Hotel"]`, and `.api-book-cell[data-label="Sharing"|"Quad"|"Triple"|"Double"][data-base-price]` with `onclick="selectPackageWithMarkup('683','999','shared',this,'1707')"`.
  - **Poster URL**: `.api-poster-btn[onclick="openPoster(683)"]` opens `https://upsky.pk/package2/poster.php?id=683&mt=percent|fixed&mv=<value>`.
- **Group Air Tickets v2 (`https://upsky.pk/groups-by-filter-new.php`)**:
  - Category query URLs populate `#groups-data` (`?top_filters=Umrah...`, `?groups=all`, `?top_filters=UAE-One-Way...`, `?top_filters=KSA-One-Way...`).
  - Each `.groups-container[data-airline][data-sector]` holds `tr.single-group[data-depdate]` rows whose `.booknow` button carries authoritative read-only attributes: `data-tour_id`, `data-adult_pkr`, `data-child_pkr`, `data-infant_pkr`, `data-ava_seats`, `data-tot_seats`, `data-group_cat`, and `data-departure` (while `data-agentid` and `data-pnr_*` are scrubbed from fixtures and client quotes).
