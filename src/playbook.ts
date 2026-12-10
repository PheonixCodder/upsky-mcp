export const PLAYBOOK = {
  purpose:
    "Production B2B automation for Al Ramlah Travels on UpSky Group of Travels (https://upsky.pk): cross-tab Umrah package & Group Ticket search, origin-anchored route & alias resolution, progressive Haram distance ranking, DIY vs Full-Package land-cost evaluation, agency margin protection, split-room family quoting, and selective poster exports.",
  workflow: [
    "1. Call upsky_status first. Parallel tool calls are safe (serialized via FIFO browser lock), and expired PHPSESSID sessions auto-recover mid-navigation when ~/.upsky-mcp/.env is configured.",
    "2. Colloquial names, IATA codes & directional sectors work across Packages and Tickets: airline='Saudia'/'SV'/'PA', sectors=['Pindi', 'Lahore'], and origin-anchored directional routes ('Lahore to Jeddah' matches LHE-JED-LHE, while inbound 'JED-LHE' will never falsely match outbound LHE-JED-LHE).",
    "3. For multi-room, progressive Haram distance, return-home deadlines, or hotel blacklists, call upsky_packages_search with roomTypes=['double', 'sharing'], preferredDistanceM=500, maxMakkahDistanceM=800, returnDateTo='2026-12-28', makkahHotelQuery / madinahHotelQuery / excludeHotelQuery, minTrueNetPkr (VIP floor), minMadinahNights=8 (40 Salah), and excludeLateNightDeparture / excludeLateNightReturn.",
    "4. To evaluate whether UpSky's Full Package or buying UpSky's Group Ticket + DIY Visa/Hotels is cheaper, call upsky_package_vs_ticket with the packageId (and optional diyLandEstimatePerPersonPkr).",
    "5. Protect agency profit with clientBudgetPkr + minMarginPerPersonPkr, and price split-room families with roomAllocations=[{tier:'triple',beds:3},{tier:'double',beds:2}]. Check lowSeatWarning and cacheAgeSeconds before confirming scarce seats.",
    "6. Pass selected items through upsky_format_quote so wholesale trueNetPkr, commissions, AG#/UPV codes, and UpSky branding are 100% stripped (CONST-SEC-03). On upsky_package_poster, pass maxDistanceM, includeRowIndices, or includeRoomColumns=['quad','double'] (Makkah/Madinah hotel columns stay visible automatically).",
    "7. For agency-internal B2B inventory sync into Al Ramlah Travels (OD-07), call upsky_export_alramlah or upsky_push_alramlah (supports limit=0 unlimited packages, groupByFlightMatrix=true, includeCalculatorCatalog=true, includeIncompleteStays=true, includeTickets=true across all tabs, includeCallNow=true, ticketLimit=0 unlimited; never targets upsky.pk).",
    "8. If any call returns { still_working: true, task_id }, poll upsky_wait with that task_id.",
  ],
  safety_invariants: [
    "CONST-SEC-01: Strictly read-only on upsky.pk + safe poster export. Never books tickets, mutates balance, or pushes sync traffic to upsky.pk.",
    "CONST-SEC-03 & OD-07: Never paste raw trueNetPkr, commissionPkr, or AG#/UPV codes into pilgrim-facing quotes; trueNetPkr export is strictly gated to agency-internal upsky_export_alramlah / upsky_push_alramlah.",
    "CONST-DOM-01: Unpriced (0) room tiers remain 'On Request' (null in v2 trueNetPkr)—never add markup onto 0.",
  ],
} as const;
