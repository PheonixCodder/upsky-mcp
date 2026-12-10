# 0010. Unified Al Ramlah Vendor Sync v2: Decision Record

**Spec**: [index.md](./index.md)
**Date**: 2026-11-27

## Rationale

1. Separating **pilgrim-facing quoting** (`upsky_format_quote`, `CONST-SEC-03` 100% wholesale-stripped) from **agency-internal B2B inventory ingestion** (`upsky_export_alramlah` v2 & `upsky_push_alramlah`, `OD-07`) enables Al Ramlah Travels' own `/api/admin/vendor-sync` backend to compute margins cleanly on `trueNetPkr` while guaranteeing zero wholesale or supplier leakage to customers.
2. Enforcing an explicit destination URL allowlist (`http://localhost:...`, `http://127.0.0.1:...`, or `https://alramlahtravels.com/...`) inside `assertAllowedAlRamlahSyncUrl()` ensures `pushAlRamlahVendorSync` can never emit mutation requests toward `upsky.pk`, keeping `CONST-SEC-01` inviolate.
3. Retaining `exportForAlRamlahStudio()` (`al-ramlah-studio/v1`) as a legacy export helper avoids breaking existing `quote-redaction.test.ts` guarantees while migrating the MCP tool surface (`upsky_export_alramlah` & `upsky_push_alramlah`) to `al-ramlah-vendor-sync/v2`.
