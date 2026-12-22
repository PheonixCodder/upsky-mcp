import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { matchesSectorQuery } from "../../src/domain/aliases.js";
import { evaluatePackageVsTicketLandCost } from "../../src/domain/land-cost.js";
import {
  compareCrossTabOptions,
  searchAndRankPackageOptions,
} from "../../src/domain/ranking.js";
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

// covers: Spec 0009 AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7
describe("Spec 0009 final 7 perfection items: directional sectors, deadlines, blacklists, floors, return windows & land-cost", () => {
  it("anchors multi-segment sector queries to the origin so inbound JED-LHE never matches LHE-JED-LHE, and filters tripType (AC-1)", () => {
    expect(
      matchesSectorQuery("LHE-JED-LHE", ["Lahore", "Jeddah"], "LHE-JED-LHE"),
    ).toBe(true);
    expect(
      matchesSectorQuery("LHE-JED-LHE", ["Lahore", "Jeddah"], "Lahore to Jeddah"),
    ).toBe(true);
    // Inbound Saudi->Pakistan query must NOT falsely match outbound Pakistan->Saudi round-trip!
    expect(
      matchesSectorQuery("LHE-JED-LHE", ["Lahore", "Jeddah"], "JED-LHE"),
    ).toBe(false);
    expect(
      matchesSectorQuery("LHE-JED-LHE", ["Lahore", "Jeddah"], "Jeddah to Lahore"),
    ).toBe(false);

    const tickets = parseTicketsHtml(sampleTicketsHtml, "all", {
      todayPkt: "2026-12-01",
    });
    const oneWaysOnly = searchGroupTickets(
      tickets,
      { tripType: "one_way" },
      { todayPkt: "2026-12-01" },
    );
    expect(oneWaysOnly.matchedCount).toBe(1);
    expect(oneWaysOnly.results[0]?.sector).toBe("LHE-DXB");
  });

  it("filters packages by returnDateTo deadline, separate Makkah/Madinah hotel queries, excludeHotelQuery, minTrueNetPkr floor & return time window (AC-2, AC-3, AC-4, AC-5)", () => {
    const cards = parsePackagesHtml(samplePackagesHtml);

    // 1. Return-home deadline: UPV683 returns 2026-12-22, UPV690 returns 2026-12-24, UPV612 returns 2027-01-20.
    // Requiring returnDateTo = 2026-12-23 keeps ONLY UPV683!
    const beforeDec23 = searchAndRankPackageOptions(cards, {
      returnDateTo: "2026-12-23",
      minSeats: 1,
    });
    expect(beforeDec23.results.every((r) => r.packageCode === "UPV683")).toBe(
      true,
    );

    // 2. Separate Makkah + Madinah hotel queries & blacklist
    const specificPair = searchAndRankPackageOptions(cards, {
      makkahHotelQuery: "Blora",
      madinahHotelQuery: "Emaar",
    });
    expect(specificPair.matchedCount).toBe(1);
    expect(specificPair.results[0]?.optionKey).toBe("683:1000");

    const excludeMather = searchAndRankPackageOptions(cards, {
      sector: "LHE-JED-LHE",
      excludeHotelQuery: ["Mather Al Jewar"],
      minSeats: 1,
    });
    expect(excludeMather.matchedCount).toBe(1);
    expect(excludeMather.results[0]?.makkahHotel).toContain("Blora Moazan");

    // 3. VIP minTrueNetPkr floor (>= 350,000 on Quad -> only UPV612 Row 806 at 395,200)
    const vipFloor = searchAndRankPackageOptions(cards, {
      roomType: "quad",
      minTrueNetPkr: 350_000,
    });
    expect(vipFloor.matchedCount).toBe(1);
    expect(vipFloor.results[0]?.optionKey).toBe("612:806");

    // 4. Exclude early-dawn/late-night return flights:
    // UPV683 returns 04:30 AM, UPV612 returns 01:55 AM, UPV690 returns 05:15 PM ("evening")!
    const eveningReturn = searchAndRankPackageOptions(cards, {
      excludeLateNightReturn: true,
      minSeats: 1,
    });
    expect(eveningReturn.matchedCount).toBe(1);
    expect(eveningReturn.results[0]?.packageCode).toBe("UPV690");
    expect(eveningReturn.results[0]?.returnTimeWindow).toBe("evening");
  });

  it("evaluates Full Package vs Group Ticket implied land cost and DIY comparison (AC-6)", () => {
    const cards = parsePackagesHtml(samplePackagesHtml);
    const tickets = parseTicketsHtml(sampleTicketsHtml, "umrah", {
      todayPkt: "2026-12-01",
    });
    const saudiaPkg = cards.find((c) => c.packageCode === "UPV690")!;

    // UPV690 departs 2026-12-04 on Saudia LHE-JED-LHE (Quad = 253,000);
    // AG#3641 in tickets-sample.html departs 2026-12-04 on Saudia LHE-JED-LHE (Adult = 182,000)!
    // Implied Visa + 20 Nights Hotel + Transport = 253,000 - 182,000 = 71,000 (~3,550/night)!
    const evalRes = evaluatePackageVsTicketLandCost({
      pkg: saudiaPkg,
      tickets,
      roomType: "quad",
      diyLandEstimatePerPersonPkr: 85_000,
      bedsCount: 2,
    });

    expect(evalRes.matchedTicket?.groupId).toBe("3641");
    expect(evalRes.matchedTicket?.exactDateMatch).toBe(true);
    expect(evalRes.hotelBreakdowns[0]?.impliedLandCostPerPersonPkr).toBe(71_000);
    expect(evalRes.hotelBreakdowns[0]?.impliedPerNightLandPkr).toBe(3_550);
    expect(evalRes.hotelBreakdowns[0]?.cheaperPath).toBe("full_package");
    expect(evalRes.hotelBreakdowns[0]?.savingsPerPersonPkr).toBe(14_000);
    expect(evalRes.hotelBreakdowns[0]?.familySavingsPkr).toBe(28_000);
  });

  it("locks compareCrossTabOptions apples-to-apples across multiple roomTypes (AC-7)", () => {
    const cards = parsePackagesHtml(samplePackagesHtml);

    const cmp = compareCrossTabOptions(cards, {
      sector: "LHE-JED-LHE",
      roomTypes: ["double", "sharing"],
      minSeats: 1,
    });

    expect(cmp.perTierComparisons).toHaveLength(2);
    const doubleCmp = cmp.perTierComparisons?.find(
      (c) => c.roomType === "double",
    );
    const sharingCmp = cmp.perTierComparisons?.find(
      (c) => c.roomType === "sharing",
    );

    // Double compares UPV683 Double (338,000) vs UPV690 Double (310,000), never mixing Sharing with Double!
    expect(doubleCmp?.bestNonCommission?.selectedRoomType).toBe("double");
    expect(doubleCmp?.bestCommission?.selectedRoomType).toBe("double");
    expect(doubleCmp?.trueNetSavingsPerPersonPkr).toBe(28_000);

    // Sharing compares UPV683 Sharing (239,800) vs UPV690 Sharing (246,000)
    expect(sharingCmp?.bestNonCommission?.selectedRoomType).toBe("sharing");
    expect(sharingCmp?.bestCommission?.selectedRoomType).toBe("sharing");
    expect(sharingCmp?.trueNetSavingsPerPersonPkr).toBe(6_200);
  });
});
