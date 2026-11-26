# 0007. Smart Multi-Room Discovery, Progressive Distance Tiers, Agency Margin Guard & Selective Poster Export: Decision Record

**Spec**: [index.md](./index.md)
**Date**: 2026-11-25

## Context

Live simulation of prompt `P-007` (*"double/sharing room, LHE-JED-LHE, under 300000, non-commission, 21 days, distance <500 or ~600 or max 700-800, give all suitable packages"*) highlighted that:
1. Single-tier `roomType` required two separate MCP calls for `"double/sharing"` and gave no structured explanation when `Double` returned `0` matches.
2. Flat `maxMakkahDistanceM: 800` sorted by `lowest_true_net` ranked an `800m` hotel ahead of a `550m` hotel even when `<500m` was preferred.
3. Pilgrim retail budgets (`clientBudgetPkr`) need an explicit `minMarginPerPersonPkr` guard so wholesale costs close to `300,000` do not wipe out Al Ramlah Travels' profit.
4. Multi-hotel cards like `UPV658` (`3` rows: `1200m`, `600m`, `550m`) need both flight-grouped search results and selective hotel-row hiding when exporting `poster.php`.
5. Per owner instruction (`P-008`), Commission-tab rules remain optional (`commissionPerPersonPkr` default `0`) without hardcoding internal commission slabs.

## Rationale

Extending `PackagesSearchFilterSchema`, `pricing.ts`, `whatsapp-quote.ts`, and `poster.php` row visibility in a backwards-compatible manner keeps existing callers working unchanged while solving every single multi-room, progressive-distance, margin, split-room, and multi-hotel poster scenario in one tool call.
