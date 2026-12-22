import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { searchAndRankPackageOptions } from "../../src/domain/ranking.js";
import { exportForAlRamlahStudio } from "../../src/formatters/alramlah-studio.js";
import {
  AL_RAMLAH_BRAND,
  assertZeroSupplierLeakage,
  formatAlRamlahWhatsappQuote,
} from "../../src/formatters/whatsapp-quote.js";
import { parsePackagesHtml } from "../../src/site/packages.js";
import {
  parseTicketsHtml,
  searchGroupTickets,
} from "../../src/site/tickets.js";

const packagesHtml = readFileSync(
  resolve(process.cwd(), "tests/fixtures/upsky/packages-sample.html"),
  "utf8",
);
const ticketsHtml = readFileSync(
  resolve(process.cwd(), "tests/fixtures/upsky/tickets-sample.html"),
  "utf8",
);

// covers: Spec 0005 AC-2, AC-3 (CONST-SEC-03, CONST-DOM-01)
describe("CONST-SEC-03 pilgrim quote & Al Ramlah Studio redaction guarantees", () => {
  it("strips 100% of wholesale trueNetPkr, commissions, AG#, UPV, and UpSky branding from WhatsApp quotes", () => {
    const cards = parsePackagesHtml(packagesHtml);
    const ranked = searchAndRankPackageOptions(cards, {
      sector: "LHE-JED-LHE",
      roomType: "quad",
      commissionPerPersonPkr: 9_500,
      markup: { type: "fixed_pkr", value: 12_000 },
      pax: { adults: 2, children: 1, infants: 1, infantPricePkr: 35_000 },
    });

    const tickets = searchGroupTickets(
      parseTicketsHtml(ticketsHtml, "umrah", { todayPkt: "2026-12-01" }),
      {
        sector: "LHE-JED-LHE",
        pax: { adults: 2, children: 0, infants: 1 },
        markup: { type: "fixed_pkr", value: 4_500 },
      },
      { todayPkt: "2026-12-01" },
    );

    const quote = formatAlRamlahWhatsappQuote({
      customerName: "Haji Tariq (via UpSky AG# 3641)",
      packages: [ranked.results[0]!, ranked.results[1]!],
      tickets: [tickets.results[0]!],
      customNote: "Ref UPV683 confirmed subject to passport scan.",
    });

    expect(quote).toContain(AL_RAMLAH_BRAND.name);
    expect(quote).toContain(AL_RAMLAH_BRAND.phone);
    expect(quote).toContain("Double: *On Request*");

    // Zero supplier or wholesale leakage
    expect(quote.toLowerCase()).not.toContain("upsky");
    expect(quote).not.toMatch(/AG#\s*\d+/i);
    expect(quote).not.toMatch(/UPV\d+/i);
    expect(quote.toLowerCase()).not.toContain("commission");

    // Option 1 (Commission card: trueNet 243,500 -> retail 255,500) & Option 2 (Non-Comm: net 249,500 -> retail 261,500)
    expect(quote).toContain("255,500");
    expect(quote).not.toContain("243,500");
    expect(quote).toContain("261,500");
    expect(quote).not.toContain("249,500");
    // Wholesale ticket fare (182,000) must not appear when retail is 186,500
    expect(quote).toContain("186,500");
    expect(quote).not.toContain("182,000");
  });

  it("throws if tampered text contains UpSky, AG#, UPV, or commission markers", () => {
    expect(() => assertZeroSupplierLeakage("Booked via UpSky portal")).toThrow();
    expect(() => assertZeroSupplierLeakage("Group (AG# 3640)")).toThrow();
    expect(() => assertZeroSupplierLeakage("Package UPV683")).toThrow();
  });

  it("exports Al Ramlah Studio JSON with retail rates and 'On Request' preserved", () => {
    const cards = parsePackagesHtml(packagesHtml);
    const ranked = searchAndRankPackageOptions(cards, {
      sector: "LHE-JED-LHE",
      roomType: "quad",
      markup: { type: "fixed_pkr", value: 10_200 },
    });

    const studioJson = exportForAlRamlahStudio([ranked.results[0]!]);
    expect(studioJson.schemaVersion).toBe("al-ramlah-studio/v1");
    expect(studioJson.packages[0]?.retailPricingPkr.quad).toBe(259_700);
    expect(studioJson.packages[0]?.retailPricingPkr.double).toBe("On Request");
    expect(JSON.stringify(studioJson).toLowerCase()).not.toContain("upsky");
    expect(JSON.stringify(studioJson)).not.toMatch(/UPV\d+/);
  });
});
