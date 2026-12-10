#!/usr/bin/env node
/**
 * Local Operator CLI (`npm run cli -- status | packages | tickets | vs-ticket <pkgId>`).
 */
import { parseArgs } from "node:util";
import { LocalCore } from "./core.js";
import type { RoomTier } from "./domain/pricing.js";
import type { SortMode } from "./domain/ranking.js";
import { ensureCoordinator } from "./server.js";
import type { TicketCategory } from "./site/selectors.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    tab: { type: "string", default: "both" },
    sector: { type: "string" },
    sectors: { type: "string" },
    airline: { type: "string" },
    airlines: { type: "string" },
    room: { type: "string", default: "quad" },
    rooms: { type: "string" },
    duration: { type: "string" },
    "return-by": { type: "string" },
    "exclude-hotel": { type: "string" },
    "min-price": { type: "string" },
    "min-madinah-nights": { type: "string" },
    "no-redeye": { type: "boolean", default: false },
    "no-late-return": { type: "boolean", default: false },
    category: { type: "string", default: "umrah" },
    "trip-type": { type: "string", default: "any" },
    "diy-land": { type: "string" },
    adults: { type: "string", default: "1" },
    children: { type: "string", default: "0" },
    infants: { type: "string", default: "0" },
    "preferred-dist": { type: "string" },
    "max-makkah-dist": { type: "string" },
    "max-madinah-dist": { type: "string" },
    budget: { type: "string" },
    "min-margin": { type: "string" },
    sort: { type: "string", default: "lowest_true_net" },
    "group-flights": { type: "boolean", default: false },
    "markup-pkr": { type: "string" },
    "markup-pct": { type: "string" },
    limit: { type: "string", default: "25" },
    refresh: { type: "boolean", default: false },
  },
});

const cmd = (positionals[0] ?? "status").toLowerCase();
const local = new LocalCore();
const coordinator = await ensureCoordinator(local);
const core = coordinator.core;

const markup = values["markup-pct"]
  ? { type: "percent" as const, value: Number(values["markup-pct"]) }
  : values["markup-pkr"]
    ? { type: "fixed_pkr" as const, value: Number(values["markup-pkr"]) }
    : { type: "none" as const, value: 0 };

const pax = {
  adults: Number.parseInt(values.adults ?? "1", 10) || 1,
  children: Number.parseInt(values.children ?? "0", 10) || 0,
  infants: Number.parseInt(values.infants ?? "0", 10) || 0,
  infantPricePkr: 0,
};

const sectorsList = values.sectors
  ? values.sectors.split(",").map((s) => s.trim()).filter(Boolean)
  : undefined;
const airlinesList = values.airlines
  ? values.airlines.split(",").map((s) => s.trim()).filter(Boolean)
  : undefined;

let exitCode = 0;
try {
  if (cmd === "status") {
    const res = await core.status({ detailed: true });
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  } else if (cmd === "packages") {
    const roomTypes = values.rooms
      ? (values.rooms
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean) as RoomTier[])
      : undefined;

    const res = await core.packagesSearch({
      tab: (values.tab ?? "both") as "both" | "non_commission" | "commission",
      sector: values.sector,
      sectors: sectorsList,
      airline: values.airline,
      airlines: airlinesList,
      roomType: (values.room ?? "quad") as RoomTier,
      roomTypes,
      durationDays: values.duration
        ? Number.parseInt(values.duration, 10)
        : undefined,
      returnDateTo: values["return-by"],
      excludeHotelQuery: values["exclude-hotel"]
        ? values["exclude-hotel"].split(",").map((s) => s.trim()).filter(Boolean)
        : undefined,
      minTrueNetPkr: values["min-price"]
        ? Number(values["min-price"])
        : undefined,
      minMadinahNights: values["min-madinah-nights"]
        ? Number.parseInt(values["min-madinah-nights"], 10)
        : undefined,
      excludeLateNightDeparture: values["no-redeye"],
      excludeLateNightReturn: values["no-late-return"],
      preferredDistanceM: values["preferred-dist"]
        ? Number.parseInt(values["preferred-dist"], 10)
        : undefined,
      maxMakkahDistanceM: values["max-makkah-dist"]
        ? Number.parseInt(values["max-makkah-dist"], 10)
        : undefined,
      maxMadinahDistanceM: values["max-madinah-dist"]
        ? Number.parseInt(values["max-madinah-dist"], 10)
        : undefined,
      clientBudgetPkr: values.budget ? Number(values.budget) : undefined,
      minMarginPerPersonPkr: values["min-margin"]
        ? Number(values["min-margin"])
        : 0,
      sortBy: (values.sort ?? "lowest_true_net") as SortMode,
      groupByFlightCard: values["group-flights"],
      markup,
      pax,
      limit: Number.parseInt(values.limit ?? "25", 10) || 25,
      refresh: values.refresh,
    });
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  } else if (cmd === "tickets") {
    const res = await core.ticketsSearch({
      category: (values.category ?? "umrah") as TicketCategory,
      tripType: (values["trip-type"] ?? "any") as
        | "any"
        | "round_trip"
        | "one_way",
      sector: values.sector,
      sectors: sectorsList,
      airline: values.airline,
      airlines: airlinesList,
      minAdultFarePkr: values["min-price"]
        ? Number(values["min-price"])
        : undefined,
      excludeLateNightDeparture: values["no-redeye"],
      excludeLateNightReturn: values["no-late-return"],
      clientBudgetPkr: values.budget ? Number(values.budget) : undefined,
      minMarginPerPersonPkr: values["min-margin"]
        ? Number(values["min-margin"])
        : 0,
      markup,
      pax: {
        adults: pax.adults,
        children: pax.children,
        infants: pax.infants,
      },
      limit: Number.parseInt(values.limit ?? "25", 10) || 25,
      refresh: values.refresh,
    });
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  } else if (cmd === "vs-ticket") {
    const packageId = positionals[1];
    if (!packageId) {
      process.stderr.write(
        "Usage: npm run cli -- vs-ticket <packageId|UPVcode> [--room quad] [--diy-land 95000]\n",
      );
      exitCode = 1;
    } else {
      const res = await core.packageVsTicket({
        packageId,
        roomType: (values.room ?? "quad") as RoomTier,
        diyLandEstimatePerPersonPkr: values["diy-land"]
          ? Number(values["diy-land"])
          : undefined,
        pax,
        refresh: values.refresh,
      });
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    }
  } else {
    process.stderr.write(
      `Unknown command "${cmd}". Usage: npm run cli -- <status|packages|tickets|vs-ticket> [--sectors ISB,LHE] [--airline Saudia] [--return-by 2026-12-28]\n`,
    );
    exitCode = 1;
  }
} finally {
  await coordinator.close();
}

process.exit(exitCode);
