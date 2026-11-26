# 0003. Full Umrah Packages Cross-Tab Search, True-Net Pricing & Ranking: Decision Record

**Spec**: [index.md](./index.md)
**Date**: 2026-11-25

## Context

Empirical inspection of `https://upsky.pk/package2/index.php` revealed that all `Non-Commission` (`data-comtype="0"`) and `Commission` (`data-comtype="1"`) cards and all nested `.api-detail-tr` hotel options are server-rendered in a single HTML response.

## Rationale

Parsing the complete DOM snapshot into typed `UmrahPackageCard` and `UmrahHotelOption` records lets `upsky-mcp` search, compare, and rank all 77+ packages and 300+ hotel combinations in `<5ms` from a `180s` cache without clicking any `Book Now` cell (`CONST-SEC-01`).
