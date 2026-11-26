# 0005. Safe Poster Export, Al Ramlah Formatters & CLI

**Date**: 2026-11-25
**Status**: Accepted
**Tier**: Beta
**Scope**: [scope.md](../../scope/scope.md) Feature #6 (Slice 4)
**Decision Record**: [rationale.md](./rationale.md)
**Constitutional Invariants**: `CONST-SEC-01`, `CONST-SEC-03`, `CONST-SEC-04`, `CONST-DOM-01`, `CONST-DOM-02`, `CONST-CDD-01`
**Owned Paths (Touch Boundary)**:
- `src/site/poster.ts`, `src/formatters/whatsapp-quote.ts`, `src/formatters/alramlah-studio.ts`, `src/cli.ts`
- `tests/security/quote-redaction.test.ts`

---

## Summary

Adds safe read-only poster rendering (`upsky_package_poster`) from `https://upsky.pk/package2/poster.php`, wholesale-redacted WhatsApp pilgrim quote formatting (`upsky_format_quote`) branded for **Al Ramlah Travels (`سفريات الرملة`)**, `al-ramlah-travels` Studio JSON export (`upsky_export_alramlah`), and a terminal CLI (`src/cli.ts`).

---

## Requirements & Acceptance Criteria (EARS)

**Acceptance criteria**:
- **AC-1 (Safe Poster Export)**: `exportPackagePoster()` in `src/site/poster.ts` shall render `#poster` on `https://upsky.pk/package2/poster.php?id=<id>&mt=<percent|fixed>&mv=<value>` (supporting `classic`, `royal_gold`, `modern_dark`, and `clean_minimal` templates) to a high-DPI PNG under `~/upsky-mcp-out/posters/` without triggering any booking mutation (`CONST-SEC-01`).
- **AC-2 (100% Wholesale & Supplier Redaction in Pilgrim Quotes)**: `formatAlRamlahWhatsappQuote()` in `src/formatters/whatsapp-quote.ts` shall emit client-ready WhatsApp quotes containing retail prices, hotel distances, flight details, `"On Request"` labels for `0`-priced tiers, and Al Ramlah Travels contact details (`Office No. 38, Street 1, Sector C, Askari 10, Lahore Cantt`, `+92 327 4029701`), while stripping `100%` of `trueNetPkr`, `commission`, `AG#`, `UPV`, `PNR`, and `UpSky` supplier identifiers (`CONST-SEC-03`).
- **AC-3 (Al Ramlah Studio Export & CLI)**: `exportForAlRamlahStudio()` in `src/formatters/alramlah-studio.ts` shall emit structured JSON compatible with `al-ramlah-travels` package records, and `src/cli.ts` shall support `status`, `packages`, and `tickets` terminal commands.

---

## Decision & Implementation Skills

**Chosen option**: Option 1 — Playwright `#poster` High-DPI Capture + Deterministic Redacting Quote Formatter (`OD-03`, `OD-05`).

**Implementation skills**: `architect` · `develop` · `test` · `upsky-portal-dom`

---

## Feature Design & Value Sourcing

### Value Sourcing
| Surface / Field | Value Produced | Authoritative Source |
| :--- | :--- | :--- |
| Poster PNG file | High-DPI PNG path + byte size | `#poster` container on `upsky.pk/package2/poster.php` |
| WhatsApp Quote Markdown/Text | Retail-only Al Ramlah Travels quote | `RankedPackageOption` / `PricedGroupTicket` passed through `assertZeroSupplierLeakage()` (`CONST-SEC-03`) |
| Al Ramlah Studio JSON | Normalized `al_ramlah_group_packages_v1` payload | `RankedPackageOption[]` |

---

## Build Plan

- [x] **Milestone 1**: Implement `src/site/poster.ts` — satisfies **AC-1**
- [x] **Milestone 2**: Implement `src/formatters/whatsapp-quote.ts` and `src/formatters/alramlah-studio.ts` — satisfies **AC-2**, **AC-3**
- [x] **Milestone 3**: Implement `src/cli.ts` and `tests/security/quote-redaction.test.ts` — satisfies **AC-2**, **AC-3**

---

## Verification & Traceability Matrix

| Criterion | Constitutional Rule | Automated Test (`covers: AC-N`) | Gate |
| :--- | :--- | :--- | :--- |
| **AC-1** | `CONST-SEC-01` | `tests/security/readonly-guard.test.ts` | Live `upsky_package_poster` |
| **AC-2**, **AC-3** | `CONST-SEC-03`, `CONST-DOM-01` | `tests/security/quote-redaction.test.ts` | `npm test` |
