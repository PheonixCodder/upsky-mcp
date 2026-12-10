# `upsky-mcp` — Evergreen Capability Atlas & Traceability Index

**Governance Anchors**: [`CONSTITUTION.md`](CONSTITUTION.md) · [`OWNER_DECISIONS.md`](OWNER_DECISIONS.md) · [`scope.md`](scope/scope.md) · [`_TEMPLATE.md`](specs/_TEMPLATE.md) · [`PROMPT_LEDGER.md`](journal/PROMPT_LEDGER.md) · [`test-preferences.json`](../test-preferences.json) · [`verify-cdd.mjs`](../scripts/verify-cdd.mjs)

> [!NOTE]
> Every relative path in this atlas resolves from `docs/` and maps each of `upsky-mcp`'s core capabilities to its governing specs, `CONST-*` invariants, `OD-*` owner decisions, runtime code, and verification suites.

---

## Capability Atlas (`1`–`5`)

### 1. CDD/SDD Governance, 11-Skill Pack & Verbatim Prompt Ledger
- **Scope**: Constitutional invariants, owner decision log, 9 `jsmastery-pro/skills` + `upsky-portal-dom` + `prompt-ledger`, append-only `PROMPT_LEDGER.md`, and deterministic 8-gate `verify-cdd.mjs`.
- **Authoritative Paths**: [`CONSTITUTION.md`](CONSTITUTION.md) · [`OWNER_DECISIONS.md`](OWNER_DECISIONS.md) · [`journal/PROMPT_LEDGER.md`](journal/PROMPT_LEDGER.md) · [`../scripts/verify-cdd.mjs`](../scripts/verify-cdd.mjs) · [`../.agents/skills.json`](../.agents/skills.json)

### 2. Core MCP Server, Single-Owner Coordinator & 45s Timeout Shield
- **Scope**: Stdio MCP server (`11` `upsky_*` tools + `upsky://playbook`), `127.0.0.1:8788` owner/client port election (`X-Upsky-Token`), `patient()` 45s task handoff (`upsky_wait`), stderr PII-redacted logger, and cross-platform Chrome launcher (`:9334`).
- **Authoritative Code Paths**: [`../src/index.ts`](../src/index.ts) · [`../src/core.ts`](../src/core.ts) · [`../src/server.ts`](../src/server.ts) · [`../src/remote.ts`](../src/remote.ts) · [`../src/patience.ts`](../src/patience.ts) · [`../src/chrome.ts`](../src/chrome.ts) · [`../src/auth-vault.ts`](../src/auth-vault.ts) · [`../src/logger.ts`](../src/logger.ts) · [`../src/platform.ts`](../src/platform.ts) · [`../src/playbook.ts`](../src/playbook.ts)
- **Verification Suites**: [`../tests/coordinator/owner-and-timeout.test.ts`](../tests/coordinator/owner-and-timeout.test.ts) · [`../tests/security/logger-and-vault.test.ts`](../tests/security/logger-and-vault.test.ts)
- **Governing Specs & Invariants**: [`0001`](specs/0001-stack-and-mcp-coordinator/index.md) · [`0006`](specs/0006-mcp-wiring-and-certification/index.md) · [`0010`](specs/0010-alramlah-vendor-sync-v2/index.md) · `CONST-SEC-02`, `CONST-SEC-04`, `CONST-SEC-05` · `OD-05`, `OD-06`, `OD-07`

### 3. Hybrid PHP `PHPSESSID` Session Manager, Pacing & Live Portal Discovery
- **Scope**: Dedicated Chrome manual login (`npm run login`), optional `~/.upsky-mcp/.env` single-attempt auto-re-authentication on `PHPSESSID` expiry, centralized selectors, `5–9s` jittered `concurrency = 1` pacing & persistent 60-minute anti-ban `cooldown.json` circuit breaker (`CONST-SYNC-02`), and empirical DOM/XHR discovery (`npm run discover`).
- **Authoritative Code Paths**: [`../src/login.ts`](../src/login.ts) · [`../src/discover.ts`](../src/discover.ts) · [`../src/site/selectors.ts`](../src/site/selectors.ts) · [`../src/site/session.ts`](../src/site/session.ts) · [`../src/site/pacing.ts`](../src/site/pacing.ts)
- **Verification Suites**: [`../tests/security/readonly-guard.test.ts`](../tests/security/readonly-guard.test.ts) · [`../tests/pacing.test.ts`](../tests/pacing.test.ts)
- **Governing Specs & Invariants**: [`0002`](specs/0002-session-and-portal-discovery/index.md) · [`0011`](specs/0011-pacing-and-circuit-breaker/index.md) · `CONST-SEC-01`, `CONST-SEC-02`, `CONST-SEC-05`, `CONST-SYNC-02` · `OD-01`, `OD-02`, `OD-03`

### 4. Full Umrah Packages Cross-Tab Search, True-Net Comparison & Group Tickets v2
- **Scope**: Extraction & `180s` TTL cache for `package2/index.php` (`Non-Commission` + `Commission` + `SHOW DETAILS`) and `groups-by-filter-new.php` (`Umrah`, `UAE One Way`, `KSA One Way`, `All Types`), True-Net & Haramain family math (`0`-tier `"On Request"`), and multi-criteria ranking (`upsky_packages_search`, `upsky_packages_compare`, `upsky_package_details`, `upsky_tickets_search`).
- **Authoritative Code Paths**: [`../src/domain/aliases.ts`](../src/domain/aliases.ts) · [`../src/domain/land-cost.ts`](../src/domain/land-cost.ts) · [`../src/domain/pricing.ts`](../src/domain/pricing.ts) · [`../src/domain/ranking.ts`](../src/domain/ranking.ts) · [`../src/site/packages.ts`](../src/site/packages.ts) · [`../src/site/tickets.ts`](../src/site/tickets.ts)
- **Verification Suites**: [`../tests/domain/pricing-and-ranking.test.ts`](../tests/domain/pricing-and-ranking.test.ts) · [`../tests/domain/smart-discovery-and-margin.test.ts`](../tests/domain/smart-discovery-and-margin.test.ts) · [`../tests/domain/production-hardening.test.ts`](../tests/domain/production-hardening.test.ts) · [`../tests/domain/final-seven-perfection.test.ts`](../tests/domain/final-seven-perfection.test.ts) · [`../tests/parsers/packages-and-tickets.test.ts`](../tests/parsers/packages-and-tickets.test.ts)
- **Governing Specs & Invariants**: [`0003`](specs/0003-full-umrah-packages-search/index.md) · [`0004`](specs/0004-group-air-tickets-search/index.md) · [`0007`](specs/0007-smart-package-discovery-and-agency-quoting/index.md) · [`0008`](specs/0008-production-hardening-and-query-intelligence/index.md) · [`0009`](specs/0009-directional-routing-deadlines-and-land-cost-parity/index.md) · `CONST-SEC-01`, `CONST-DOM-01`–`03` · `OD-03`, `OD-04`

### 5. Poster Export, Client-Safe Quote Formatters, Vendor Sync v2 (`OD-07`), CLI & Multi-Harness Wiring
- **Scope**: Non-destructive `MAKE POSTER` download (`upsky_package_poster`), wholesale-redacted WhatsApp pilgrim quote generator (`upsky_format_quote`, `CONST-SEC-03`), canonical agency-internal `al-ramlah-vendor-sync/v2` (`packages[]` + `tickets[]` `trueNetPkr`) export & Bearer push (`upsky_export_alramlah`, `upsky_push_alramlah`, `OD-07`), CLI interface (`npm run cli`), and `.mcp.json` / `.gemini/settings.json` / Antigravity plugin configs.
- **Authoritative Code Paths**: [`../src/site/poster.ts`](../src/site/poster.ts) · [`../src/formatters/whatsapp-quote.ts`](../src/formatters/whatsapp-quote.ts) · [`../src/formatters/alramlah-studio.ts`](../src/formatters/alramlah-studio.ts) · [`../src/cli.ts`](../src/cli.ts) · [`../.mcp.json`](../.mcp.json) · [`../.gemini/settings.json`](../.gemini/settings.json)
- **Verification Suites**: [`../tests/security/quote-redaction.test.ts`](../tests/security/quote-redaction.test.ts) · [`../tests/formatters/alramlah-sync-v2.test.ts`](../tests/formatters/alramlah-sync-v2.test.ts)
- **Governing Specs & Invariants**: [`0005`](specs/0005-poster-export-and-formatters/index.md) · [`0006`](specs/0006-mcp-wiring-and-certification/index.md) · [`0010`](specs/0010-alramlah-vendor-sync-v2/index.md) · `CONST-SEC-01`..`03`, `CONST-DOM-01` · `OD-03`, `OD-05`, `OD-07`
