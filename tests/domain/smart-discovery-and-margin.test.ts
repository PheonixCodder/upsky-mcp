import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { searchAndRankPackageOptions } from "../../src/domain/ranking.js";
import { formatAlRamlahWhatsappQuote } from "../../src/formatters/whatsapp-quote.js";
import { parsePackagesHtml } from "../../src/site/packages.js";

const samplePackagesHtml = readFileSync(
  resolve(process.cwd(), "tests/fixtures/upsky/packages-sample.html"),
  "utf8",
);

// covers: Spec 0007 AC-1, AC-2, AC-3, AC-4, AC-5
describe("Spec 0007 smart multi-room discovery, progressive distance tiers, margin guard & mixed-room quoting", () => {
  it("supports single-call roomTypes=['double','sharing'] with perTierMatchCounts, distance_tier_then_price, flightGroups, and nearMisses", () => {
    const cards = parsePackagesHtml(samplePackagesHtml);

    // On LHE-JED-LHE Non-Commission under 300,000:
    // Card UPV683 has:
    //   Row 999 (550m / 200m): Sharing = 239,800 (matches sharing!), Double = 0 ("On Request")
    //   Row 1000 (350m / 150m): Sharing = 262,000 (matches sharing!), Double = 338,000 (exceeds 300k -> nearMiss for Double!)
    const res = searchAndRankPackageOptions(cards, {
      tab: "non_commission",
      sector: "LHE-JED-LHE",
      durationDays: 21,
      roomTypes: ["double", "sharing"],
      maxTrueNetPkr: 300_000,
      preferredDistanceM: 500,
      maxMakkahDistanceM: 800,
      maxMadinahDistanceM: 800,
      sortBy: "distance_tier_then_price",
      groupByFlightCard: true,
    });

    expect(res.matchedCount).toBe(2);
    expect(res.perTierMatchCounts.sharing).toBe(2);
    expect(res.perTierMatchCounts.double).toBe(0);

    // Progressive distance sort ranks 350m/150m (prime_le_500m) ABOVE 550m/200m (near_501_600m),
    // even though 550m is cheaper (239,800 vs 262,000)!
    expect(res.results[0]?.hotelOptionId).toBe("1000");
    expect(res.results[0]?.distanceBand).toBe("prime_le_500m");
    expect(res.results[1]?.hotelOptionId).toBe("999");
    expect(res.results[1]?.distanceBand).toBe("near_501_600m");

    // Near-misses automatically explain why Double had 0 matches
    expect(res.nearMisses.length).toBeGreaterThan(0);
    expect(res.nearMisses[0]?.tier).toBe("double");
    expect(res.nearMisses[0]?.trueNetPkr).toBe(338_000);
    expect(res.nearMisses[0]?.missReasons[0]).toContain("exceeds wholesale cap");

    // Flight grouping groups both hotel rows under UPV683
    expect(res.flightGroups).toHaveLength(1);
    expect(res.flightGroups?.[0]?.packageCode).toBe("UPV683");
    expect(res.flightGroups?.[0]?.matchedHotelOptionsCount).toBe(2);
  });

  it("enforces clientBudgetPkr + minMarginPerPersonPkr so low-margin wholesale options are excluded (AC-4)", () => {
    const cards = parsePackagesHtml(samplePackagesHtml);

    // Row 1000 Sharing is 262,000; Row 999 Sharing is 239,800.
    // With clientBudgetPkr = 265,000 and minMarginPerPersonPkr = 10,000:
    // Wholesale cap becomes 255,000 -> Row 1000 (262,000) is excluded, Row 999 (239,800 + 10,000 = 249,800 retail) passes!
    const guarded = searchAndRankPackageOptions(cards, {
      tab: "non_commission",
      sector: "LHE-JED-LHE",
      roomType: "sharing",
      clientBudgetPkr: 265_000,
      minMarginPerPersonPkr: 10_000,
    });

    expect(guarded.matchedCount).toBe(1);
    expect(guarded.results[0]?.hotelOptionId).toBe("999");
    expect(guarded.results[0]?.selectedPricing.trueNetPkr).toBe(239_800);
    expect(guarded.results[0]?.selectedPricing.retailUnitPkr).toBe(249_800);
    expect(guarded.results[0]?.selectedPricing.marginPerPersonPkr).toBe(10_000);
  });

  it("prices mixed-room group allocations (1 Triple + 1 Double + Infant) and redacts wholesale rates in WhatsApp quotes (AC-5)", () => {
    const cards = parsePackagesHtml(samplePackagesHtml);

    // Row 999 has Double = 0 ("On Request"), so mixed allocation requiring Triple + Double must automatically skip Row 999
    // and match only Row 1000 (Triple = 295,000, Double = 338,000)!
    const splitRes = searchAndRankPackageOptions(cards, {
      tab: "non_commission",
      sector: "LHE-JED-LHE",
      roomAllocations: [
        { tier: "triple", beds: 3 },
        { tier: "double", beds: 2 },
      ],
      markup: { type: "fixed_pkr", value: 8_000 },
      pax: { adults: 4, children: 1, infants: 1, infantPricePkr: 35_000 },
    });

    expect(splitRes.matchedCount).toBe(1);
    const winner = splitRes.results[0]!;
    expect(winner.hotelOptionId).toBe("1000");
    // Retail: 3 * (295,000 + 8,000) + 2 * (338,000 + 8,000) + 35,000 = 909,000 + 692,000 + 35,000 = 1,636,000
    expect(winner.mixedRoomPricing?.totalBedsAndSeats).toBe(5);
    expect(winner.mixedRoomPricing?.totalRetailPkr).toBe(1_636_000);
    expect(winner.mixedRoomPricing?.totalMarginPkr).toBe(40_000);

    const quote = formatAlRamlahWhatsappQuote({
      customerName: "Tariq Family",
      packages: [winner],
      showAllRoomTiers: false,
    });

    expect(quote).toContain("Split-Room Total");
    expect(quote).toContain("3× Triple (PKR 303,000/pax)");
    expect(quote).toContain("2× Double (PKR 346,000/pax)");
    expect(quote).toContain("PKR 1,636,000");
    expect(quote).not.toContain("295,000");
    expect(quote).not.toContain("338,000");
    expect(quote.toLowerCase()).not.toContain("upsky");
  });
});
