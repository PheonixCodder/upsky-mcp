# Verify: Unified Al Ramlah Vendor Sync v2 · spec 0010 · 2026-11-27

## Automated & Governance Checks

- [x] `buildAlRamlahVendorSyncV2()` passes `AlRamlahVendorSyncPayloadV2Schema` validation, preserves `Non-Commission` vs `Commission` `trueNetPkr` without double deduction, keeps `0`-tiers as `null`, and maps all 6 UpSky ticket tabs -> AC-1, AC-2, AC-3
- [x] `pushAlRamlahVendorSync()` enforces URL allowlist (rejecting `upsky.pk` & untrusted hosts), requires `ALRAMLAH_SYNC_TOKEN`, sends `POST` with `Bearer` auth, and scrubs token on error -> AC-4, AC-5
- [x] `loadAlRamlahSyncConfig()` and `logger.ts` load and scrub `ALRAMLAH_SYNC_TOKEN` and `Bearer` headers cleanly -> AC-5
- [x] `upsky_format_quote` stays `100%` wholesale-redacted (`CONST-SEC-03`) -> AC-6
- [x] `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, and `npm run cdd:check` (`8/8`) exit `0` -> AC-1..AC-6
