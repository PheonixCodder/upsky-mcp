# Verify: Smart Multi-Room Discovery, Progressive Distance Tiers, Agency Margin Guard & Selective Poster Export · spec 0007 · 2026-11-25

## Live & Automated Checks

- [x] Single `upsky_packages_search` call with `roomTypes: ["double", "sharing"]` and `sortBy: "distance_tier_then_price"` returns `double: 0, sharing: 9`, ranks `550m/500m` (`UPV658`) ahead of `800m`, and populates `nearMisses` for `Double` -> AC-1, AC-2, AC-3
- [x] `clientBudgetPkr` + `minMarginPerPersonPkr` enforces wholesale ceiling and computes retail margin -> AC-4
- [x] `roomAllocations` prices `1 Triple + 1 Double` + infant and formats cleanly in `upsky_format_quote` with `0%` wholesale leakage -> AC-5
- [x] Live `upsky_package_poster` on `UPV658` with `maxDistanceM: 800` hides the `1200m` hotel row and exports only the `600m` & `550m` rows -> AC-6
- [x] `npm run cdd:check`, `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` all exit `0` -> AC-1..AC-6
