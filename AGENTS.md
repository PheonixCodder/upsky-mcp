# upsky-mcp (`Al Ramlah Travels · UpSky B2B Agent Portal MCP`)

## Workspace Topology

- **Root (`c:\dev\upsky-mcp`)**: Primary TypeScript ESM repository root (`src/`, `tests/`, `scripts/`, `docs/`, `.agents/skills/`).
- **`services/`**: Gitignored local reference clones ([services/flow-mcp/](services/flow-mcp/)).
- **`.agents/` & `.mcp.json`**: Workspace skill mount ([.agents/skills.json](.agents/skills.json) -> `.agents/skills/` with 11 skills) and multi-harness MCP configs (`.mcp.json`, `.gemini/settings.json`, `.agents/plugins/upsky-workspace/`).
- **`~/.upsky-mcp/` (Outside Git)**: Isolated Chrome user profile (`chrome-profile/`), optional local auto-login credentials (`.env`), and per-run owner coordinator token (`token`, `0600`).

## Stack

- **Language / Runtime**: TypeScript 5 (`strict: true`, `NodeNext` ESM), Node.js 22+ LTS
- **MCP Protocol**: `@modelcontextprotocol/sdk` (`McpServer` over `StdioServerTransport` + 45s `patient()` timeout shield)
- **Browser Automation**: `playwright-core` connected via Chrome DevTools Protocol (`127.0.0.1:9334`) to a dedicated local Google Chrome window
- **Single-Owner Coordinator**: Node `node:http` server on `127.0.0.1:8788` (`Host` allowlist + `X-Upsky-Token`) electing first process as `"owner"` and sibling processes as `RemoteCore` `"client"` proxies
- **Validation & Testing**: `zod` (100% entrypoint, coordinator, and portal-record validation), `vitest` (hermetic HTML/JSON fixture tests), `eslint` (`typescript-eslint`)
- **Package manager**: `npm`

## Build approach

**Tracer Bullet** (vertical slices built end to end from Playwright CDP / fixture extraction through Zod domain math, MCP tools, and Vitest verification).
**Workflow tier**: **Beta** (`/architect` -> `/develop` -> `/check verify` -> `/test` -> `/sync`).

## Context-Driven & Spec-Driven Orchestration (CDD + SDD)

1. **Ground Truth First**:
   - Check [docs/CONSTITUTION.md](docs/CONSTITUTION.md) (`CONST-*` non-negotiables), [docs/OWNER_DECISIONS.md](docs/OWNER_DECISIONS.md) (`OD-01`–`OD-07`), [docs/INDEX.md](docs/INDEX.md) (Capability Atlas), [PRODUCT.md](PRODUCT.md), and [docs/journal/PROMPT_LEDGER.md](docs/journal/PROMPT_LEDGER.md).
2. **Lifecycle & Deterministic Gates**:
   - **Prompt Recording (`CONST-CDD-01`)**: Record every user prompt and task outcome in [docs/journal/PROMPT_LEDGER.md](docs/journal/PROMPT_LEDGER.md) via [prompt-ledger](.agents/skills/prompt-ledger/).
   - `/scope` -> Tracks ordered vertical slices in [docs/scope/scope.md](docs/scope/scope.md).
   - `/architect` -> Authors directory specs in `docs/specs/NNNN-slug/{index.md,rationale.md,verify.md}` from [docs/specs/_TEMPLATE.md](docs/specs/_TEMPLATE.md) with EARS `AC-N` criteria, `Owned Paths`, and `Value Sourcing`.
   - `/develop` -> Executes the spec's `## Build Plan` (`satisfies AC-N`).
   - `/check verify` -> Proves runtime behavior against live `upsky.pk` over CDP (`:9334`).
   - `/test` -> Locks `AC-N` criteria into Vitest suites (`covers: AC-N`) using [test-preferences.json](test-preferences.json).
   - `/sync` & `npm run cdd:check` -> Reconciles `AGENTS.md`, `scope.md`, spec statuses, and prompt ledger, verified by [scripts/verify-cdd.mjs](scripts/verify-cdd.mjs).

## Commands

```bash
npm install          # Install dependencies
npm run cdd:check    # Deterministic 8-gate CDD, SDD, Skills, Link, Spec & Prompt Ledger verifier
npm run typecheck    # Strict TypeScript check (tsc --noEmit)
npm run lint         # ESLint check (0 errors, 0 any/@ts-ignore)
npm test             # Hermetic Vitest suite against scrubbed UpSky fixtures
npm run build        # Compile TypeScript ESM to dist/
npm run login        # Open dedicated Chrome (:9334) on https://upsky.pk/agent-login.php
npm run discover     # Read-only empirical DOM/XHR capture of logged-in UpSky portal pages
npm run cli -- status # Terminal CLI: status | packages | tickets | vs-ticket
npm start            # Start upsky-mcp stdio server (11 tools + upsky://playbook)
```

## MCP Tool Surface (`src/index.ts` -> `src/core.ts`)

- `upsky_status`, `upsky_wait`, `upsky_packages_search`, `upsky_packages_compare`, `upsky_package_details`, `upsky_package_vs_ticket`, `upsky_package_poster`, `upsky_tickets_search`, `upsky_format_quote`, `upsky_export_alramlah` (`al-ramlah-vendor-sync/v2`), `upsky_push_alramlah` (`POST /api/admin/vendor-sync`), and resource `upsky://playbook`.

## Specs, Journal & Governance Artifacts

- **Constitution & Invariants (`CONST-*`)**: [docs/CONSTITUTION.md](docs/CONSTITUTION.md)
- **Ratified Owner Decisions (`OD-01`–`OD-07`)**: [docs/OWNER_DECISIONS.md](docs/OWNER_DECISIONS.md)
- **Capability-to-Code-to-Test Atlas**: [docs/INDEX.md](docs/INDEX.md)
- **Product Truth**: [PRODUCT.md](PRODUCT.md)
- **Living Scope & Spec Template**: [docs/scope/scope.md](docs/scope/scope.md) & [docs/specs/_TEMPLATE.md](docs/specs/_TEMPLATE.md)
- **Verbatim Prompt & Task Ledger**: [docs/journal/PROMPT_LEDGER.md](docs/journal/PROMPT_LEDGER.md)

## Core Rules (Summary — Full Registry in `docs/CONSTITUTION.md`)

- **Zero Booking / Financial Mutation (`CONST-SEC-01`)**: Never click or submit `Book Now`, PNR holds, or `Make TopUp` on `upsky.pk`.
- **Zero Credential / Cookie Leakage (`CONST-SEC-02`)**: Store optional auto-login & Al Ramlah sync secrets (`UPSKY_*`, `ALRAMLAH_SYNC_TOKEN`) strictly in `~/.upsky-mcp/.env` outside the repository (or runtime env); scrub passwords, emails, agent codes, `ALRAMLAH_SYNC_TOKEN`, `Bearer` headers, tokens, and `PHPSESSID` from logs and fixtures.
- **Client Wholesale Redaction vs. B2B Sync (`CONST-SEC-03`, `OD-07`)**: Strip `trueNetPkr`, `commissionPkr`, and supplier `AG#`/`UPV` codes from all client-facing WhatsApp/pilgrim quote outputs (`upsky_format_quote`); emit `al-ramlah-vendor-sync/v2` `trueNetPkr` (`packages[]` + `tickets[]`) exclusively via agency-internal `upsky_export_alramlah` / `upsky_push_alramlah` to allowlisted Al Ramlah `/api/admin/vendor-sync` URLs (never `upsky.pk`).
- **100% Zod & Strict TypeScript (`CONST-SEC-04`)**: Validate every MCP input, HTTP payload, and scraped record with `zod`; `0` `any`, `@ts-ignore`, `@ts-expect-error`, or `eslint-disable`. Clean `stdout` (stderr logging only).
- **Cross-Tab True-Net & Family Math (`CONST-DOM-01`..`02`)**: Normalize `Non-Commission` and `Commission` (`price - commission`) into `trueNetPkr`, preserve `0`-priced room tiers as `"On Request"`, and count `Adults + Children` for beds/seats (`Infants = 0` beds/`0` seats + `infantPricePkr`).
- **Anti-Burst Pacing & 60-Minute Circuit Breaker (`CONST-SYNC-02`)**: `src/site/pacing.ts` enforces `concurrency = 1`, `5,000–9,000ms` human jitter between consecutive `gotoAuthenticatedPortalUrl` page loads (`0ms` in `VITEST` unless testing pacing), `0` retries + persistent 60-minute `~/.upsky-mcp/cooldown.json` on HTTP `429/403/502/503/504` or `captchaFrame` challenges, and single-page `groups=all` default on `upsky_export_alramlah` (`sweepAllTicketCategories: false`).

## Reference repositories ([services/](services/))

- [services/flow-mcp/](services/flow-mcp/): Reference local MCP server driving Chrome over CDP with single-owner port locking and 45s timeout task handoff.

## Agent skills (`.agents/skills/`)

- **SDD & CDD Workflow (`jsmastery-pro/skills`)**: [scope](.agents/skills/scope/), [architect](.agents/skills/architect/), [audit](.agents/skills/audit/), [develop](.agents/skills/develop/), [check](.agents/skills/check/), [test](.agents/skills/test/), [debug](.agents/skills/debug/), [document](.agents/skills/document/), [sync](.agents/skills/sync/)
- **UpSky Domain & Governance**: [upsky-portal-dom](.agents/skills/upsky-portal-dom/), [prompt-ledger](.agents/skills/prompt-ledger/)

_Synchronized through Anti-Burst Pacing & 60-Minute Circuit Breaker (`Spec 0011`, `Al Ramlah Spec 0044 / OD-13`, Session 03)._
