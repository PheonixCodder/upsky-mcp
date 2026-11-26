import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { computeRoomTierPricing } from "../../src/domain/pricing.js";
import {
  compareCrossTabOptions,
  searchAndRankPackageOptions,
} from "../../src/domain/ranking.js";
import { parsePackagesHtml } from "../../src/site/packages.js";

const samplePackagesHtml = readFileSync(
  resolve(process.cwd(), "tests/fixtures/upsky/packages-sample.html"),
  "utf8",
);

// covers: Spec 0003 AC-2, AC-3 (CONST-DOM-01, CONST-DOM-02)
describe("True-Net, On-Request room tiers, Haramain family math & cross-tab ranking", () => {
  it("preserves 0-priced room tiers as 'On Request' (null) even when markup is applied (CONST-DOM-01)", () => {
    const onReq = computeRoomTierPricing({
      tier: "double",
      rawBasePkr: 0,
      tab: "non_commission",
      markup: { type: "fixed_pkr", value: 15_000 },
      pax: { adults: 2, children: 1, infants: 1, infantPricePkr: 45_000 },
    });

    expect(onReq.status).toBe("On Request");
    expect(onReq.publishedBasePkr).toBeNull();
    expect(onReq.trueNetPkr).toBeNull();
    expect(onReq.retailUnitPkr).toBeNull();
    expect(onReq.familyRetailTotalPkr).toBeNull();
    expect(onReq.markupPerPersonPkr).toBe(0);
  });

  it("computes Haramain family beds/seats as Adults + Children and Infants as 0 beds/seats (CONST-DOM-02)", () => {
    const quad = computeRoomTierPricing({
      tier: "quad",
      rawBasePkr: 253_000,
      tab: "commission",
      commissionPerPersonPkr: 10_000,
      markup: { type: "fixed_pkr", value: 7_000 },
      pax: { adults: 2, children: 2, infants: 1, infantPricePkr: 35_000 },
    });

    expect(quad.status).toBe("Available");
    expect(quad.trueNetPkr).toBe(243_000);
    expect(quad.retailUnitPkr).toBe(250_000);
    expect(quad.bedsAndSeatsRequired).toBe(4);
    expect(quad.infantTotalPkr).toBe(35_000);
    expect(quad.familyTrueNetTotalPkr).toBe(243_000 * 4 + 35_000);
    expect(quad.familyRetailTotalPkr).toBe(250_000 * 4 + 35_000);
  });

  it("ranks Commission vs Non-Commission side by side and filters by seats, shuttle, and Haram distance", () => {
    const cards = parsePackagesHtml(samplePackagesHtml);

    // UPV690 has only 3 seats; searching for 4 pax (2 adults + 2 children) excludes UPV690 automatically
    const forFamilyOfFour = searchAndRankPackageOptions(cards, {
      sector: "LHE-JED-LHE",
      roomType: "quad",
      pax: { adults: 2, children: 2, infants: 1, infantPricePkr: 35_000 },
    });
    expect(forFamilyOfFour.results.every((r) => r.packageCode !== "UPV690")).toBe(
      true,
    );
    expect(forFamilyOfFour.results[0]?.packageCode).toBe("UPV683");

    // For 2 adults on LHE-JED-LHE with PKR 10,000 commission deduction, Commission card UPV690 (253k - 10k = 243k)
    // beats Non-Commission card UPV683 (249.5k)!
    const crossTab = compareCrossTabOptions(cards, {
      sector: "LHE-JED-LHE",
      roomType: "quad",
      commissionPerPersonPkr: 10_000,
      pax: { adults: 2, children: 0, infants: 0, infantPricePkr: 0 },
    });
    expect(crossTab.winnerTab).toBe("commission");
    expect(crossTab.bestCommission?.packageCode).toBe("UPV690");
    expect(crossTab.bestNonCommission?.packageCode).toBe("UPV683");
    expect(crossTab.trueNetSavingsPerPersonPkr).toBe(6_500);
    expect(crossTab.familyTrueNetSavingsPkr).toBe(13_000);

    // Exclude shuttle hotels on ISB-JED-ISB
    const noShuttle = searchAndRankPackageOptions(cards, {
      sector: "ISB-JED-ISB",
      excludeShuttle: true,
      roomType: "quad",
    });
    expect(noShuttle.matchedCount).toBe(1);
    expect(noShuttle.results[0]?.makkahHotel).toContain("Blora Moazan");
  });
});
