# Verify: Safe Poster Export, Al Ramlah Formatters & CLI · spec 0005 · 2026-11-25

## Automated & Live Checks

- [x] `npm test` -> `quote-redaction.test.ts` verifies `0%` leakage of `trueNetPkr`, `commission`, `AG#`, `UPV`, and `UpSky` -> AC-2, AC-3
- [x] Live `upsky_package_poster` exports PNG cleanly to `~/upsky-mcp-out/posters/` -> AC-1
