# Verify: Hybrid `PHPSESSID` Session Guard & Live UpSky Portal Discovery · spec 0002 · 2026-11-25

## Live Runtime / CLI

- [x] Run `npm run login` -> opens dedicated Chrome (`:9334`) on `https://upsky.pk/agent-login.php` -> AC-1
- [x] Auto-login via `~/.upsky-mcp/.env` -> `upsky_status` reports `signedIn: true` and `agencyName: "Al Ramlah Travels"` -> AC-1, AC-2
- [x] Run `npm run discover` -> captures sanitized snapshots of `package2/index.php` (`Non-Commission` + `Commission` + `SHOW DETAILS`) and `groups-by-filter-new.php` with `0` `Book Now` clicks and `0` leaked secrets -> AC-3

## Commands

- [x] `npm test` -> `readonly-guard.test.ts` and session parser assertions pass -> AC-1..AC-3
- [x] `npm run cdd:check` -> `8/8` governance gates pass -> AC-3
