---
name: upsky-portal-dom
description: "Domain and Playwright CDP rules for automating the UpSky Group of Travels B2B Agent Portal (upsky.pk): isolated Chrome profile (:9334), PHP PHPSESSID session expiry recovery, XHR-first + DOM-fallback scraping, sanitized HTML fixture capture, and strict CONST-SEC-01 read-only enforcement."
---

# UpSky Portal DOM & CDP Automation Skill

## Purpose

Governs all browser interaction with `https://upsky.pk` inside `src/chrome.ts` and `src/site/**`. Load this skill whenever adding, debugging, or updating UpSky portal navigation, session checks, DOM locators, XHR interception, or poster downloads.

## Non-Negotiable Rules

1. **Zero Booking / Financial Mutation (`CONST-SEC-01`)**:
   - NEVER click, submit, or trigger `Book Now`, booking confirmation modals, `Make TopUp`, bank transfer submissions, or password/profile mutations.
   - Permitted browser actions are strictly: (a) signing in on `agent-login.php` when `PHPSESSID` is unauthenticated, (b) navigating to `index.php`, `package2/index.php`, and `groups-by-filter-new.php`, (c) toggling read-only filter/tab/sort/detail UI controls (`Non-Commission Packages`, `Commission Packages`, `SHOW DETAILS`, ticket category tabs), and (d) triggering `MAKE POSTER` downloads when explicitly requested via `upsky_package_poster`.

2. **Port & Profile Isolation (`CONST-SEC-05`)**:
   - Dedicated Chrome user data dir: `~/.upsky-mcp/chrome-profile` (override via `UPSKY_MCP_HOME`).
   - Default CDP port: `9334` (`UPSKY_MCP_CDP_PORT`) so `flow-mcp` (`9333`) runs concurrently without collision.
   - Single-owner HTTP coordinator port: `127.0.0.1:8788` (`UPSKY_MCP_PORT`) guarded by `Host` header validation and `~/.upsky-mcp/token` (`0600`).

3. **PHP `PHPSESSID` Session Lifecycle (`OD-02`)**:
   - `upsky.pk` drops sessions on browser exit and after PHP `session.gc_maxlifetime` idle expiry, redirecting protected pages (`package2/index.php`, `groups-by-filter-new.php`) back to `agent-login.php` or unauthenticated home views.
   - Before every live scrape, run `ensureAuthenticated(page)`:
     - Verify authenticated indicator (e.g. agency menu / absence of `agent-login.php` form).
     - If unauthenticated and `~/.upsky-mcp/.env` provides `UPSKY_AGENT_CODE`, `UPSKY_EMAIL`, and `UPSKY_PASSWORD`, perform a **single** clean login attempt.
     - If a CAPTCHA, anti-bot gate, or login error alert appears, **STOP immediately** (never loop failed logins or attempt CAPTCHA bypass) and return an actionable `actionRequired` status.

4. **Centralized Selectors & Empirical Fixtures**:
   - Keep all URLs, role/text selectors, and CSS locators inside `src/site/selectors.ts`—never scatter raw selector strings across domain modules.
   - Every parser change in `src/site/packages.ts` or `src/site/tickets.ts` MUST be backed by scrubbed HTML/JSON snapshots in `tests/fixtures/upsky/` (with `PHPSESSID`, emails, agent codes, and CSRF tokens stripped per `CONST-SEC-02`).

5. **Clean Stdio Discipline**:
   - Never call `console.log()` in runtime modules loaded by `src/index.ts`; MCP stdio owns `stdout`. Route all diagnostics through `src/logger.ts` (`process.stderr` with secret redaction).
