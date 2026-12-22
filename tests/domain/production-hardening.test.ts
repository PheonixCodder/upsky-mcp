import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { withBrowserPageLock } from "../../src/chrome.js";
import {
  classifyTimeWindow,
  detectRoutePattern,
  getIsoDayOfWeek,
  matchesAirlineQuery,
  matchesSectorQuery,
  parseDepartureClockMinutes,
  parseFlexibleBaggageKg,
} from "../../src/domain/aliases.js";
import { searchAndRankPackageOptions } from "../../src/domain/ranking.js";
import { parsePackagesHtml } from "../../src/site/packages.js";
import {
  parseTicketsHtml,
  searchGroupTickets,
} from "../../src/site/tickets.js";

const samplePackagesHtml = readFileSync(
  resolve(process.cwd(), "tests/fixtures/upsky/packages-sample.html"),
  "utf8",
);
const sampleTicketsHtml = readFileSync(
  resolve(process.cwd(), "tests/fixtures/upsky/tickets-sample.html"),
  "utf8",
);

// covers: Spec 0008 AC-1, AC-2, AC-3, AC-4, AC-5
describe("Spec 0008 production hardening: FIFO mutex, travel-trade aliases, incomplete-stay guard & ticket parity", () => {
  it("serializes concurrent operations strictly in FIFO order via withBrowserPageLock (AC-1)", async () => {
    const order: string[] = [];
    await Promise.all([
      withBrowserPageLock(async () => {
        order.push("start-1");
        await new Promise((r) => setTimeout(r, 35));
        order.push("end-1");
      }),
      withBrowserPageLock(async () => {
        order.push("start-2");
        await new Promise((r) => setTimeout(r, 10));
        order.push("end-2");
      }),
      withBrowserPageLock(async () => {
        order.push("start-3");
        order.push("end-3");
      }),
    ]);

    expect(order).toEqual([
      "start-1",
      "end-1",
      "start-2",
      "end-2",
      "start-3",
      "end-3",
    ]);
  });

  it("resolves Pakistani travel-trade airline/city aliases, piece baggage, time windows, weekdays, and route patterns (AC-3)", () => {
    expect(
      matchesAirlineQuery("saudi arabian airlines", ["SV 735"], "Saudia"),
    ).toBe(true);
    expect(
      matchesAirlineQuery("saudi arabian airlines", ["SV 735"], "SV"),
    ).toBe(true);
    expect(matchesAirlineQuery("airblue", ["PA 472"], "Air Blue")).toBe(true);
    expect(matchesAirlineQuery("airblue", ["PA 472"], "PA")).toBe(true);

    expect(
      matchesSectorQuery("ISB-JED-ISB", ["Islamabad", "Jeddah"], "Rawalpindi"),
    ).toBe(true);
    expect(
      matchesSectorQuery("ISB-JED-ISB", ["Islamabad", "Jeddah"], "Pindi"),
    ).toBe(true);
    expect(
      matchesSectorQuery("LHE-DXB", ["LAHORE DUBAI"], "Dubai"),
    ).toBe(true);

    expect(parseFlexibleBaggageKg("2 PC")).toBe(46);
    expect(parseFlexibleBaggageKg("1 Piece")).toBe(23);
    expect(parseFlexibleBaggageKg("20+7 KG")).toBe(20);
    expect(parseFlexibleBaggageKg("2x23 KG")).toBe(46);

    expect(classifyTimeWindow(parseDepartureClockMinutes("11:00 PM"))).toBe(
      "late_night",
    );
    expect(classifyTimeWindow(parseDepartureClockMinutes("01:35 - 05:15"))).toBe(
      "late_night",
    );
    expect(classifyTimeWindow(parseDepartureClockMinutes("11:25 AM"))).toBe(
      "morning",
    );
    expect(getIsoDayOfWeek("2026-12-04")).toBe("fri");
    expect(detectRoutePattern("LHE-MED-JED-LHE")).toBe("madinah_first_med");
  });

  it("excludes incomplete/Makkah-only supplier rows by default, filters red-eye flights, and emits Quint advisories (AC-4)", () => {
    // Inject an incomplete supplier row (like UPV596 Option 677 where Madinah is '—' and Makkah nights = 6 on 21d)
    const htmlWithBrokenRow = samplePackagesHtml.replace(
      "Rou Khair (400m) or similar",
      "—",
    ).replace(
      "400 m from Haram • 8 Nights",
      "",
    );
    const cards = parsePackagesHtml(htmlWithBrokenRow);
    const card612 = cards.find((c) => c.packageId === "612")!;
    expect(card612.hotelOptions[1]?.isMakkahOnly).toBe(true);
    expect(card612.hotelOptions[1]?.isCompleteDualHaramStay).toBe(false);
    expect(card612.hotelOptions[1]?.dataWarnings.length).toBeGreaterThan(0);

    // Search ISB via 'Pindi' + airline 'Saudia': broken row 806 is automatically excluded!
    const isbRes = searchAndRankPackageOptions(cards, {
      sector: "Pindi",
      airline: "Saudia",
      roomTypes: ["quint", "quad"],
    });
    expect(isbRes.excludedIncompleteCount).toBe(1);
    expect(isbRes.matchedCount).toBe(1);
    expect(isbRes.advisories.some((a) => a.includes("Quint"))).toBe(true);

    // Daytime-only filter excludes Airblue 11:00 PM & Saudia 02:30 AM red-eyes, keeping Saudia 11:25 AM (UPV690)
    const noRedEye = searchAndRankPackageOptions(cards, {
      sectors: ["Lahore", "Pindi"],
      excludeLateNightDeparture: true,
      minSeats: 1,
    });
    expect(noRedEye.matchedCount).toBe(1);
    expect(noRedEye.results[0]?.packageCode).toBe("UPV690");
    expect(noRedEye.results[0]?.lowSeatWarning).toBe(true);
  });

  it("delivers Group Tickets v2 nearMisses when a requested date has insufficient seats + clientBudgetPkr margin guard (AC-5)", () => {
    const tickets = parseTicketsHtml(sampleTicketsHtml, "umrah", {
      todayPkt: "2026-12-01",
    });

    // Request 3 seats on exact date 2026-12-03 with airline="Saudia":
    // AG#3640 on 2026-12-03 has only 1 seat left -> 0 exact matches, but nearMisses surfaces AG#3641 (2026-12-04, 14 seats) AND AG#3640!
    const exactDec3 = searchGroupTickets(
      tickets,
      {
        airline: "Saudia",
        sector: "Lahore",
        departureDateFrom: "2026-12-03",
        departureDateTo: "2026-12-03",
        pax: { adults: 3, children: 0, infants: 0 },
      },
      { todayPkt: "2026-12-01" },
    );

    expect(exactDec3.matchedCount).toBe(0);
    expect(exactDec3.nearMisses.length).toBeGreaterThanOrEqual(2);
    expect(
      exactDec3.nearMisses.some(
        (m) => m.groupId === "3641" && m.seatsAvailable === 14,
      ),
    ).toBe(true);
    expect(
      exactDec3.nearMisses.some(
        (m) =>
          m.groupId === "3640" &&
          m.missReasons.some((r) => r.includes("Only 1 live seat")),
      ),
    ).toBe(true);

    // Budget + Margin guard on tickets: clientBudgetPkr=190,000 with minMarginPerPersonPkr=6,000 -> wholesale cap 184,000
    // Excludes AG#3640 (185,000) and matches AG#3641 (182,000 + 6,000 = 188,000 retail)
    const guarded = searchGroupTickets(
      tickets,
      {
        airline: "SV",
        sector: "LHE",
        clientBudgetPkr: 190_000,
        minMarginPerPersonPkr: 6_000,
        minSeats: 1,
      },
      { todayPkt: "2026-12-01" },
    );
    expect(guarded.matchedCount).toBe(1);
    expect(guarded.results[0]?.groupId).toBe("3641");
    expect(guarded.results[0]?.adultRetailPkr).toBe(188_000);
    expect(guarded.results[0]?.marginPerSeatPkr).toBe(6_000);
  });
});
