# 0001. Stack, Single-Owner Coordinator & MCP Timeout Shield: Decision Record

**Spec**: [index.md](./index.md)
**Date**: 2026-11-25

## Context

`upsky-mcp` automates an authenticated PHP supplier portal (`https://upsky.pk`) that has no public API, drops `PHPSESSID` cookies on browser close, and will be called concurrently from AI coding/operations clients (Antigravity, Claude Code, Codex) as well as terminal CLI helpers on the same Windows workstation where `flow-mcp` already runs on ports `8787` (HTTP) and `9333` (CDP).

## Options Considered

1. **Option 1 (Chosen) — `flow-mcp`-Patterned TypeScript ESM + Playwright CDP (`:9334`) + Single-Owner Localhost Coordinator (`:8788`) + Modular `src/site/*`**
   - *Pros*: Proven multi-process safety (prevents two MCP processes from navigating the same tab at once), shares a warm `180s` in-memory package/ticket cache across sibling processes, isolates ports/profiles from `flow-mcp`, and decomposes portal scraping cleanly into modular `src/site/*` files.
   - *Cons*: Requires a dedicated local Chrome process while actively refreshing stale portal cache.
2. **Option 2 — Raw Stateless HTTP `fetch` Scraper Only (No Browser)**
   - *Pros*: Lower RAM footprint.
   - *Cons*: Fragile against client-rendered JS filters/tabs on `package2/index.php`, cannot trigger `MAKE POSTER` canvas/DOM exports (`OD-03`), and breaks immediately if UpSky enables Cloudflare/JS challenges on `agent-login.php`.

## Rationale

Option 1 preserves all reliability wins from `services/flow-mcp` (real Chrome session, single-owner lock, 45s timeout shield) while fixing `flow-mcp`'s monolithic 2,280-line `flow.ts` by isolating selectors, session recovery, package parsing, ticket parsing, and formatters into small, testable modules.
