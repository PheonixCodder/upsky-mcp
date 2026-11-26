# Verify: Production Hardening, Travel-Trade Alias Intelligence & Complete Ticket/Itinerary Parity · spec 0008 · 2026-11-25

## Live & Automated Checks

- [x] Parallel `Promise.all([core.packagesSearch(...), core.ticketsSearch(...), core.packagePoster(...)])` on cold cache completes cleanly via `withBrowserPageLock` -> AC-1, AC-2
- [x] `airline: "Saudia"` and `sectors: ["Pindi", "Lahore"]` resolve accurately against live UpSky inventory -> AC-3
- [x] `UPV596` Option `677` (`Madinah: "—"`) is excluded by default (`excludedIncompleteCount >= 1`) and surfaced with `dataWarnings` on `packageDetails` -> AC-4
- [x] Live `upsky_tickets_search` for `3` adults on `2026-12-03` (`LHE-JED-LHE`) returns `04 Dec` (`AG#3641`, `12` seats) and `03 Dec` (`AG#3640`, `1` seat) in `nearMisses` -> AC-5
- [x] Live `upsky_package_poster` with `includeRoomColumns: ["quad", "double"]` hides `Sharing` and `Triple` columns -> AC-6
- [x] `npm run cdd:check`, `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` exit `0` -> AC-1..AC-6
