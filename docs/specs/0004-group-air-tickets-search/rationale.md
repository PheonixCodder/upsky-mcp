# 0004. Group Air Tickets v2 Multi-Tab Search & Comparison: Decision Record

**Spec**: [index.md](./index.md)
**Date**: 2026-11-25

## Rationale

`groups-by-filter-new.php` populates `#groups-data` per category query string (`?top_filters=Umrah...`, `?groups=all`, `?top_filters=UAE-One-Way...`, `?top_filters=KSA-One-Way...`). Reading `data-adult_pkr`, `data-child_pkr`, `data-infant_pkr`, and `data-ava_seats` from `button.booknow` yields exact infant fares and remaining seats that aren't even visible in the plain table text—without ever clicking `Book Now` (`CONST-SEC-01`).
