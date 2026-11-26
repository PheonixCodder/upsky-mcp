# 0002. Hybrid `PHPSESSID` Session Guard & Live UpSky Portal Discovery

**Date**: 2026-11-25
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #3 (Slice 1)
**Decision Record**: [rationale.md](./rationale.md)
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-02`, `CONST-SEC-04`, `CONST-SEC-05`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/site/selectors.ts`, `src/site/session.ts`, `src/login.ts`, `src/discover.ts`
- `tests/security/readonly-guard.test.ts`, `tests/fixtures/upsky/*`

---

## Summary

Delivers `npm run login`, hybrid session verification and single-attempt re-authentication (`ensureAuthenticated`) for UpSky's expiring PHP `PHPSESSID` sessions, centralized selectors (`src/site/selectors.ts`), and `npm run discover` to capture scrubbed empirical HTML/XHR snapshots of `index.php`, `package2/index.php` (both commission tabs + expanded `SHOW DETAILS`), and `groups-by-filter-new.php` (all 4 ticket tabs).

---

## Requirements & Acceptance Criteria (EARS)

**User stories**:
- As **Al Ramlah Travels**, I want `upsky-mcp` to detect whenever `upsky.pk` has expired my `PHPSESSID` session, seamlessly re-authenticate if `~/.upsky-mcp/.env` is configured (or open `agent-login.php` cleanly for manual login), and capture scrubbed empirical snapshots of both portal pages without ever leaking credentials or clicking `Book Now`.

**Acceptance criteria**:
- **AC-1 (Session State Detection)**: `inspectPortalSession(page)` in `src/site/session.ts` shall accurately distinguish unauthenticated pages (`agent-login.php` URL or presence of the Agent Code / Email / Password login form) from authenticated portal pages (`index.php`, `package2/index.php`, `groups-by-filter-new.php` displaying the agency menu such as `Al Ramlah Travels`).
- **AC-2 (Single-Attempt Hybrid Auto-Login & Safe Abort)**: When `ensureAuthenticated(page)` detects an expired session and `hasAutoLoginCredentials()` is `true`, it shall navigate to `https://upsky.pk/agent-login.php`, fill `Agent Code`, `Email`, and `Password` once, click `Login`, and verify authenticated landing—aborting immediately without retry if a CAPTCHA, anti-bot challenge, or invalid-credential error appears (`CONST-SEC-02`). When `hasAutoLoginCredentials()` is `false`, it shall return `{ signedIn: false, hint }` without throwing an opaque crash.
- **AC-3 (Read-Only Empirical Discovery & Sanitized Fixtures)**: `npm run discover` (`src/discover.ts`) shall inspect `index.php`, `package2/index.php` (`Non-Commission Packages`, `Commission Packages`, sidebar filters, and expanded `SHOW DETAILS`), and `groups-by-filter-new.php` (`All Types`, `Umrah`, `UAE One Way`, `KSA One Way`, and `Filter Booking`), saving cookie/email/token-scrubbed structural snapshots to `tests/fixtures/upsky/` while executing `0` `Book Now` or `Make TopUp` clicks (`CONST-SEC-01`, `CONST-SEC-02`).

---

## Decision & Implementation Skills

**Chosen option**: Option 1 — Dedicated Chrome CDP Manual Bootstrap + Hybrid `~/.upsky-mcp/.env` Auto-Re-Auth + Sanitized Snapshot Capture (`OD-01`, `OD-02`, `OD-03`).

**Implementation skills**: `architect` · `develop` · `test` · `upsky-portal-dom` · `prompt-ledger`

---

## Feature Design & Value Sourcing

### API / CLI Surface
| Entrypoint | Inputs | Outputs | Guards |
| :--- | :--- | :--- | :--- |
| `npm run login` (`src/login.ts`) | CLI | Opens Chrome (`:9334`) on `https://upsky.pk/agent-login.php` and prints profile & `~/.upsky-mcp/.env` instructions | `CONST-SEC-02`, `CONST-SEC-05` |
| `npm run discover` (`src/discover.ts`) | CLI (requires active login or `~/.upsky-mcp/.env`) | Writes sanitized DOM/XHR structural summary + `tests/fixtures/upsky/*.html` / `*.json` | `CONST-SEC-01`, `CONST-SEC-02` |
| `ensureAuthenticated(page)` | Playwright `Page` | `PortalSessionState` (`{ signedIn, inPortal, agencyName, currentUrl, reauthenticated, hint }`) | Single login attempt max; zero CAPTCHA bypass |

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| `PortalSessionState.signedIn` | `boolean` | URL not matching `/agent-login\.php/i` AND absence of login password input + presence of logged-in nav/agency pill on `https://upsky.pk/*` |
| `PortalSessionState.agencyName` | Agency display string (e.g. `"Al Ramlah Travels"`) | Top-right authenticated header dropdown button text on `upsky.pk` |
| `tests/fixtures/upsky/*` | Scrubbed portal HTML & network metadata | Live DOM & `page.on("response")` JSON/HTML captures passed through `scrubSensitiveHtml()` |

### Security & Redaction Check
- Static test `tests/security/readonly-guard.test.ts` scans `src/**` to guarantee zero click/submit invocations against `Book Now` or `Make TopUp` (`CONST-SEC-01`).
- `scrubSensitiveHtml()` strips `PHPSESSID`, email addresses, phone tokens, CSRF inputs, and credentials before writing any fixture file (`CONST-SEC-02`).

---

## Build Plan

- [x] **Milestone 1**: Create `src/site/selectors.ts`, `src/site/session.ts`, and `src/login.ts` — satisfies **AC-1**, **AC-2**
- [x] **Milestone 2**: Create `src/discover.ts` with `scrubSensitiveHtml()` and `tests/security/readonly-guard.test.ts` — satisfies **AC-3**
- [x] **Milestone 3**: Launch `npm run login` for owner sign-in, execute `npm run discover`, and record empirical DOM/XHR structure in `rationale.md` — satisfies **AC-1**, **AC-2**, **AC-3**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1**, **AC-2** | `CONST-SEC-02`, `CONST-SEC-05` | `tests/security/readonly-guard.test.ts` | `npm test` + live `npm run login` |
| **AC-3** | `CONST-SEC-01`, `CONST-SEC-02` | `tests/security/readonly-guard.test.ts` | `npm test` + `npm run discover` + `npm run cdd:check` |
