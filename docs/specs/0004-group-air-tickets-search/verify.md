# Verify: Group Air Tickets v2 Multi-Tab Search & Comparison · spec 0004 · 2026-11-25

## Automated & Live Checks

- [x] `npm test` -> `tickets-sample.html` parses Umrah round-trip and UAE one-way rows, infant fares, `ava_seats`, and family totals -> AC-1, AC-2
- [x] Live `upsky_tickets_search` query returns matching group blocks from `upsky.pk` -> AC-1, AC-2
