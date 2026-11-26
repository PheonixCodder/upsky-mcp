# Verify: Full Umrah Packages Cross-Tab Search, True-Net Pricing & Ranking · spec 0003 · 2026-11-25

## Automated & Live Checks

- [x] `npm test` -> `packages-sample.html` parses Non-Commission + Commission cards, `0`-tier `"On Request"` stays `null`, and family/commission math passes -> AC-1..AC-3
- [x] Live query on `upsky.pk/package2/index.php` returns ranked real packages matching portal values -> AC-1..AC-3
