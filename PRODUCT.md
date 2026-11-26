# Product

<!-- impeccable:product-schema 1 -->

## Platform

cli-and-mcp-server

## Users

1. **Al Ramlah Travels Operations Consultants & Leadership (`staff` & `super_admin`)**
   - Operating from Office No. 38, Street 1, Sector C, Askari 10, Airport Road, Lahore Cantt, Pakistan (`Asia/Karachi`, PKT UTC+5).
   - Searching wholesale Umrah packages and group airline seat blocks on UpSky Group of Travels (`https://upsky.pk`) while responding live to pilgrim inquiries on WhatsApp and `/admin/desk`.
2. **AI Coding & Operations Agents (Antigravity, Claude Code, Codex)**
   - Invoking MCP tools (`upsky_*`) on behalf of Al Ramlah Travels staff to filter dozens of supplier packages and group tickets in seconds, compare Commission vs Non-Commission net rates accurately, compute exact family totals with agency markup, download marked-up posters, and draft client-safe quotes.

## Product Purpose

`upsky-mcp` eliminates slow, error-prone manual browsing across dozens of wholesale cards on `https://upsky.pk/package2/index.php` and `https://upsky.pk/groups-by-filter-new.php`. Instead of clicking each `SHOW DETAILS` card across two separate commission tabs and calculating net vs markup prices by hand, an operator states the pilgrim's exact requirements (gateway city, travel window, duration, room sharing tier, hotel distance, airline/baggage, party count, and markup) and immediately gets ranked, verified matches plus client-safe WhatsApp quotes.

## Positioning

1. **True-Net Cross-Tab Intelligence**: Evaluates `Non-Commission Packages` and `Commission Packages` side by side on true agency net cost (`rawPricePkr - commissionPkr`), surfacing cheaper commission-adjusted packages that manual browsing misses.
2. **Haramain-True Family & Margin Discipline**: Honors Al Ramlah Travels' domain rules (`Adults + Children` bed/seat math, `Infants` zero-bed/zero-seat handling, `"On Request"` preservation on `0`-priced room tiers, and zero wholesale net/commission leakage in pilgrim quotes).
3. **Safe Local Browser Automation**: Drives a dedicated local Chrome session over CDP (`127.0.0.1:9334`) with hybrid PHP `PHPSESSID` session recovery while enforcing a hard constitutional ban against clicking `Book Now` or mutating supplier balances.

## Operating Context

- **Agency**: Al Ramlah Travels (`سفريات الرملة`), Lahore Cantt, Pakistan (`+92 327 4029701` · `+92 319 0462638`, `https://alramlahtravels.com`).
- **Target Supplier Portal**: UpSky Group of Travels B2B Agent Portal (`https://upsky.pk/agent-login.php`, `index.php`, `package2/index.php`, `groups-by-filter-new.php`).
- **Currency & Margin Privacy**: UpSky quotes wholesale PKR rates (net on Non-Commission, gross + commission on Commission). Internal MCP search outputs expose full net, commission, and retail breakdowns to operators, whereas client-facing quote formatters strictly strip wholesale net costs, commissions, and `AG#` supplier codes.

## Hard Constraints

- Never click `Book Now`, submit passenger PNR holds, or trigger `Make TopUp` / balance mutations on `upsky.pk` (`CONST-SEC-01`).
- Never store or log `UPSKY_AGENT_CODE`, `UPSKY_EMAIL`, `UPSKY_PASSWORD`, or `PHPSESSID` inside the Git repository, specs, fixtures, or chat (`CONST-SEC-02`).
- Never expose wholesale net PKR, agent commission PKR, or supplier `AG#` identifiers in client-facing WhatsApp quotes (`CONST-SEC-03`).
- Never add markup onto `0` / unpriced supplier room tiers; preserve them strictly as `"On Request"` (`CONST-DOM-01`).
- Record every user prompt, architectural decision, and task outcome in `docs/journal/PROMPT_LEDGER.md` (`CONST-CDD-01`).
