# Verify: Directional Sector Anchoring, Return Deadlines, Hotel Blacklists & Implied Land-Cost Evaluator · spec 0009 · 2026-11-25

## Live & Automated Checks

- [x] `JED-LHE` does NOT match `LHE-JED-LHE`, while `Lahore to Jeddah` and `LHE-JED-LHE` DO match -> AC-1
- [x] Package `returnDateTo`, `makkahHotelQuery` / `madinahHotelQuery` / `excludeHotelQuery`, `minTrueNetPkr`, and `returnTimeWindows` filter accurately -> AC-2..AC-5
- [x] Live `upsky_package_vs_ticket` on a Saudia `LHE-JED-LHE` package matches `groups-by-filter-new.php` Saudia ticket (`PKR 185,000`) and computes exact implied land cost per person & per night -> AC-6
- [x] `upsky_packages_compare` with `roomTypes: ["double", "sharing"]` compares each tier apples-to-apples -> AC-7
- [x] `npm run cdd:check`, `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` exit `0` -> AC-1..AC-7
