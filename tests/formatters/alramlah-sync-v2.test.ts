import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { loadAlRamlahSyncConfig } from "../../src/auth-vault.js";
import { shapes } from "../../src/core.js";
import { searchAndRankPackageOptions } from "../../src/domain/ranking.js";
import {
  AlRamlahVendorSyncPayloadV2Schema,
  assertAllowedAlRamlahSyncUrl,
  buildAlRamlahVendorSyncV2,
  pushAlRamlahVendorSync,
  type TicketSyncInput,
} from "../../src/formatters/alramlah-studio.js";
import { formatAlRamlahWhatsappQuote } from "../../src/formatters/whatsapp-quote.js";
import { formatLogLine, redactSecrets } from "../../src/logger.js";
import { parsePackagesHtml } from "../../src/site/packages.js";
import {
  parseTicketsHtml,
  searchGroupTickets,
  type GroupTicketRow,
} from "../../src/site/tickets.js";

const packagesHtml = readFileSync(
  resolve(process.cwd(), "tests/fixtures/upsky/packages-sample.html"),
  "utf8",
);
const ticketsHtml = readFileSync(
  resolve(process.cwd(), "tests/fixtures/upsky/tickets-sample.html"),
  "utf8",
);

function makeTicketFixture(overrides: Partial<TicketSyncInput>): TicketSyncInput {
  const base: GroupTicketRow = {
    groupId: "9001",
    agCode: "AG#9001",
    bookingStatus: "bookable",
    currency: "PKR",
    category: "umrah",
    groupCategoryLabel: "UMRAH GROUP",
    airline: "saudi arabian airlines",
    sector: "LHE-JED-LHE",
    routeLabel: "LAHORE JEDDAH LAHORE",
    isRoundTrip: true,
    outboundDate: "2026-12-10",
    departureDayOfWeek: "thu",
    outboundTimeWindow: "morning",
    returnTimeWindow: "evening",
    returnDate: "2026-12-25",
    tripDays: 16,
    outboundFlight: "SV 735",
    returnFlight: "SV 738",
    outboundTime: "10:15 - 14:00",
    returnTime: "17:00 - 23:30",
    outboundBaggageKg: 23,
    returnBaggageKg: 46,
    mealIncluded: true,
    isDirect: true,
    adultFarePkr: 180_000,
    childFarePkr: 175_000,
    infantFarePkr: 32_000,
    seatsAvailable: 12,
    totalSeats: 25,
  };
  return { ...base, ...overrides };
}

// covers: Spec 0010 AC-1, AC-2, AC-3, AC-4, AC-5, AC-6 (OD-07, CONST-SEC-01..04, CONST-DOM-01)
describe("Spec 0010 Al Ramlah Vendor Sync v2 contract, config & push client", () => {
  afterEach(() => {
    delete process.env.ALRAMLAH_SYNC_URL;
    delete process.env.ALRAMLAH_SYNC_TOKEN;
    vi.restoreAllMocks();
  });

  it("loads ALRAMLAH_SYNC_URL and ALRAMLAH_SYNC_TOKEN from ~/.upsky-mcp/.env or process.env with safe defaults (AC-5)", () => {
    const dir = mkdtempSync(join(tmpdir(), "upsky-sync-vault-"));
    try {
      const missingFile = join(dir, "missing.env");
      expect(loadAlRamlahSyncConfig(missingFile)).toEqual({
        syncUrl: "http://localhost:3000/api/admin/vendor-sync",
        syncToken: null,
      });

      const customFile = join(dir, ".env");
      writeFileSync(
        customFile,
        'ALRAMLAH_SYNC_URL="https://alramlahtravels.com/api/admin/vendor-sync"\nALRAMLAH_SYNC_TOKEN="sync_secret_9911"\n',
        "utf8",
      );
      expect(loadAlRamlahSyncConfig(customFile)).toEqual({
        syncUrl: "https://alramlahtravels.com/api/admin/vendor-sync",
        syncToken: "sync_secret_9911",
      });

      process.env.ALRAMLAH_SYNC_URL = "http://127.0.0.1:3005/api/admin/vendor-sync";
      process.env.ALRAMLAH_SYNC_TOKEN = "env_sync_tok_8822";
      expect(loadAlRamlahSyncConfig(missingFile)).toEqual({
        syncUrl: "http://127.0.0.1:3005/api/admin/vendor-sync",
        syncToken: "env_sync_tok_8822",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("scrubs ALRAMLAH_SYNC_TOKEN and Bearer headers in logger output (AC-5, CONST-SEC-02)", () => {
    process.env.ALRAMLAH_SYNC_TOKEN = "live_sync_secret_7744";
    const line = formatLogLine("info", "Sync attempt", {
      ALRAMLAH_SYNC_TOKEN: "live_sync_secret_7744",
      authorization: "Bearer custom_bearer_token_abc",
    });

    expect(line).not.toContain("live_sync_secret_7744");
    expect(line).not.toContain("custom_bearer_token_abc");
    expect(redactSecrets("ALRAMLAH_SYNC_TOKEN=abc_secret_123")).toBe(
      "ALRAMLAH_SYNC_TOKEN=[REDACTED]",
    );
  });

  it("builds canonical al-ramlah-vendor-sync/v2 packages[] preserving Non-Commission vs Commission trueNetPkr and 0-tier null (AC-1, AC-2)", () => {
    const cards = parsePackagesHtml(packagesHtml);
    // Deliberately search with commissionPerPersonPkr: 0, then pass upskyCommissionAppliedPkr: 9_500 to builder
    const rankedZeroSearch = searchAndRankPackageOptions(cards, {
      sector: "LHE-JED-LHE",
      commissionPerPersonPkr: 0,
      minSeats: 1,
    });
    // Also search with commissionPerPersonPkr: 9_500 to verify no double deduction
    const rankedPreApplied = searchAndRankPackageOptions(cards, {
      sector: "LHE-JED-LHE",
      commissionPerPersonPkr: 9_500,
      minSeats: 1,
    });

    const payloadFromZeroSearch = buildAlRamlahVendorSyncV2({
      packages: rankedZeroSearch.results,
      upskyCommissionAppliedPkr: 9_500,
      exportedAtIso: "2026-11-27T18:00:00.000Z",
    });
    const payloadFromPreApplied = buildAlRamlahVendorSyncV2({
      packages: rankedPreApplied.results,
      upskyCommissionAppliedPkr: 9_500,
      exportedAtIso: "2026-11-27T18:00:00.000Z",
    });

    expect(payloadFromZeroSearch.schemaVersion).toBe("al-ramlah-vendor-sync/v2.1");
    expect(payloadFromZeroSearch.vendor).toBe("upsky");
    expect(payloadFromZeroSearch.portalMeta).toEqual({
      commissionAppliedPkr: 9_500,
      upskyCommissionAppliedPkr: 9_500,
    });
    expect(payloadFromZeroSearch.packages).toHaveLength(3);

    const pkg683Row999 = payloadFromZeroSearch.packages.find(
      (p) => p.vendorExternalRef === "upsky:683:999",
    )!;
    expect(pkg683Row999.flightGroupKey).toBe("upsky:pkg:683");
    expect(pkg683Row999.upstreamSource).toBe("non_commission");
    expect(pkg683Row999.packageMode).toBe("with_flight");
    expect(pkg683Row999.gatewayCode).toBe("LHE");
    expect(pkg683Row999.arrivalAirportCode).toBe("JED");
    expect(pkg683Row999.returnAirportCode).toBe("JED");
    expect(pkg683Row999.sectorSummary).toBe("LHE-JED-LHE");
    expect(pkg683Row999.airlineName).toBe("Airblue");
    expect(pkg683Row999.airlineIataCode).toBe("PA");
    expect(pkg683Row999.makkahNights).toBe(12);
    expect(pkg683Row999.madinahNights).toBe(8);
    expect(pkg683Row999.outboundFlight).toEqual({
      flightNumber: "PA 472",
      departureDate: "2026-12-02",
      departureTime: "11:00 PM",
      arrivalTime: "03:15 AM",
      baggage: "20 KG",
      mealIncluded: true,
      isDirect: true,
    });
    expect(pkg683Row999.returnFlight).toEqual({
      flightNumber: "PA 471",
      departureDate: "2026-12-22",
      departureTime: "04:30 AM",
      arrivalTime: "11:35 AM",
      baggage: "30 KG",
    });
    // Non-Commission: commission is NOT subtracted; Double=0 becomes null ("On Request"); infant defaults to PKR 72,000 (Spec 0064 MCP-02)
    expect(pkg683Row999.trueNetPkr).toEqual({
      sharing: 239_800,
      quint: null,
      quad: 249_500,
      triple: 268_000,
      double: null,
      childWithoutBed: null,
      infant: 72_000,
    });

    // Commission card UPV690: published 253,000 - 9,500 = 243,500 (identical whether pre-applied or applied in builder!)
    const pkg690Zero = payloadFromZeroSearch.packages.find(
      (p) => p.vendorExternalRef === "upsky:690:1015",
    )!;
    const pkg690Pre = payloadFromPreApplied.packages.find(
      (p) => p.vendorExternalRef === "upsky:690:1015",
    )!;
    expect(pkg690Zero.upstreamSource).toBe("commission");
    expect(pkg690Zero.airlineName).toBe("Saudi Arabian Airlines");
    expect(pkg690Zero.airlineIataCode).toBe("SV");
    expect(pkg690Zero.trueNetPkr).toEqual({
      sharing: 236_500,
      quint: null,
      quad: 243_500,
      triple: 262_500,
      double: 300_500,
      childWithoutBed: null,
      infant: 72_000,
    });
    expect(pkg690Pre.trueNetPkr).toEqual(pkg690Zero.trueNetPkr);
  });

  it("maps valid UpSky ticket tabs (umrah, ksa, uae, oman, uk, and BAH via all fallback) into canonical v2.1 ticket categories (AC-3)", () => {
    const parsedFromHtml = parseTicketsHtml(ticketsHtml, "umrah", {
      todayPkt: "2026-12-01",
    });
    const umrahFromFixture = parsedFromHtml.find((t) => t.groupId === "3641")!;

    const allSixTickets: TicketSyncInput[] = [
      { ...umrahFromFixture, tabCategory: "umrah" },
      makeTicketFixture({
        groupId: "4001",
        category: "ksa_one_way",
        tabCategory: "ksa",
        groupCategoryLabel: "KSA ONEWAY",
        isRoundTrip: false,
        sector: "LHE-RUH",
        returnDate: null,
        returnFlight: null,
        returnTime: null,
        returnBaggageKg: null,
        adultFarePkr: 95_000,
        childFarePkr: 95_000,
        infantFarePkr: 22_000,
      }),
      makeTicketFixture({
        groupId: "4002",
        category: "uae_one_way",
        tabCategory: "uae",
        groupCategoryLabel: "UAE ONE WAY",
        airline: "airblue",
        outboundFlight: "PA 410",
        isRoundTrip: false,
        sector: "LHE-DXB",
        returnDate: null,
        returnFlight: null,
        returnTime: null,
        returnBaggageKg: null,
        adultFarePkr: 68_500,
        childFarePkr: 68_500,
        infantFarePkr: 18_000,
      }),
      makeTicketFixture({
        groupId: "4003",
        category: "oman_one_way",
        tabCategory: "oman",
        groupCategoryLabel: "OMAN ONE WAY GROUP",
        airline: "oman air",
        outboundFlight: "WY 344",
        isRoundTrip: false,
        sector: "ISB-MCT",
        returnDate: null,
        returnFlight: null,
        returnTime: null,
        returnBaggageKg: null,
        adultFarePkr: 58_000,
        childFarePkr: 58_000,
        infantFarePkr: 0,
      }),
      makeTicketFixture({
        groupId: "4004",
        category: "all",
        tabCategory: "all",
        groupCategoryLabel: "BAHRAIN ONE WAY",
        airline: "gulf air",
        outboundFlight: "GF 765",
        isRoundTrip: false,
        sector: "LHE-BAH",
        returnDate: null,
        returnFlight: null,
        returnTime: null,
        returnBaggageKg: null,
        adultFarePkr: 74_000,
        childFarePkr: 74_000,
        infantFarePkr: 15_000,
      }),
      makeTicketFixture({
        groupId: "4005",
        category: "uk_one_way",
        tabCategory: "uk",
        groupCategoryLabel: "UK ONE WAY GROUP",
        airline: "pia",
        outboundFlight: "PK 757",
        isRoundTrip: false,
        sector: "LHE-LHR",
        returnDate: null,
        returnFlight: null,
        returnTime: null,
        returnBaggageKg: null,
        adultFarePkr: 145_000,
        childFarePkr: 135_000,
        infantFarePkr: 28_000,
      }),
    ];

    const payload = buildAlRamlahVendorSyncV2({
      tickets: allSixTickets,
      exportedAtIso: "2026-11-27T18:05:00.000Z",
      todayPkt: "2026-12-01",
    });

    expect(AlRamlahVendorSyncPayloadV2Schema.safeParse(payload).success).toBe(
      true,
    );
    expect(payload.tickets).toHaveLength(6);

    const byRef = new Map(
      payload.tickets.map((t) => [t.vendorExternalRef, t]),
    );

    expect(byRef.get("upsky-tix:3641")).toMatchObject({
      category: "umrah",
      isRoundTrip: true,
      originCode: "LHE",
      destinationCode: "JED",
      airlineName: "Saudi Arabian Airlines",
      airlineIataCode: "SV",
      baggage: "23 KG / 46 KG",
      trueNetPkr: { adult: 182_000, child: 182_000, infant: 35_000 },
    });
    expect(byRef.get("upsky-tix:4001")?.category).toBe("ksa_one_way");
    expect(byRef.get("upsky-tix:4001")?.isRoundTrip).toBe(false);
    expect(byRef.get("upsky-tix:4002")?.category).toBe("uae_one_way");
    expect(byRef.get("upsky-tix:4003")?.category).toBe("gulf_other");
    expect(byRef.get("upsky-tix:4003")?.trueNetPkr.infant).toBeNull();
    expect(byRef.get("upsky-tix:4004")?.category).toBe("gulf_other");
    expect(byRef.get("upsky-tix:4005")?.category).toBe("uk_other");
  });

  it("enforces syncUrl allowlist (blocks upsky.pk & untrusted origins), requires Bearer token, and POSTs v2 payload (AC-4, AC-5)", async () => {
    const cards = parsePackagesHtml(packagesHtml);
    const ranked = searchAndRankPackageOptions(cards, {
      sector: "LHE-JED-LHE",
      minSeats: 1,
    });
    const payload = buildAlRamlahVendorSyncV2({
      packages: [ranked.results[0]!],
      exportedAtIso: "2026-11-27T18:10:00.000Z",
    });

    // URL allowlist guard
    expect(() =>
      assertAllowedAlRamlahSyncUrl("http://localhost:3000/api/admin/vendor-sync"),
    ).not.toThrow();
    expect(() =>
      assertAllowedAlRamlahSyncUrl("http://127.0.0.1:3000/api/admin/vendor-sync"),
    ).not.toThrow();
    expect(() =>
      assertAllowedAlRamlahSyncUrl("https://alramlahtravels.com/api/admin/vendor-sync"),
    ).not.toThrow();

    expect(() =>
      assertAllowedAlRamlahSyncUrl("https://upsky.pk/ajax-book1.php"),
    ).toThrow(/CONST-SEC-01/i);
    expect(() =>
      assertAllowedAlRamlahSyncUrl("https://portal.upsky.pk/package2/index.php"),
    ).toThrow(/CONST-SEC-01/i);
    expect(() =>
      assertAllowedAlRamlahSyncUrl("https://evil.example.com/api/admin/vendor-sync"),
    ).toThrow(/Forbidden/i);
    expect(() =>
      assertAllowedAlRamlahSyncUrl("http://alramlahtravels.com/api/admin/vendor-sync"),
    ).toThrow(/Forbidden/i);

    // Missing token error
    const dir = mkdtempSync(join(tmpdir(), "upsky-sync-empty-"));
    try {
      await expect(
        pushAlRamlahVendorSync(payload, {
          syncUrl: "http://localhost:3000/api/admin/vendor-sync",
          credentialsFile: join(dir, "no-such.env"),
        }),
      ).rejects.toThrow(/Missing ALRAMLAH_SYNC_TOKEN/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // Valid POST with mock fetch & Bearer header verification
    const fetchMock = vi.fn(
      async (_input: string | URL | Request, _init?: RequestInit) =>
        new Response(
          JSON.stringify({ importedPackages: 1, importedTickets: 0 }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    const result = await pushAlRamlahVendorSync(payload, {
      syncUrl: "https://alramlahtravels.com/api/admin/vendor-sync",
      syncToken: "tok_admin_sync_secret_123",
      fetchFn: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
    expect(calledUrl).toBe(
      "https://alramlahtravels.com/api/admin/vendor-sync",
    );
    expect(calledInit?.method).toBe("POST");
    expect(calledInit?.headers).toEqual({
      "content-type": "application/json",
      authorization: "Bearer tok_admin_sync_secret_123",
    });
    expect(JSON.parse(String(calledInit?.body))).toEqual(payload);
    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(result.schemaVersion).toBe("al-ramlah-vendor-sync/v2.1");
    expect(result.packagesPushed).toBe(1);
    expect(result.ticketsPushed).toBe(0);
    expect(result.response).toEqual({
      importedPackages: 1,
      importedTickets: 0,
    });

    // HTTP failure scrubs token from error message
    const failFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: "Rejected Bearer tok_admin_sync_secret_123",
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        ),
    );
    await expect(
      pushAlRamlahVendorSync(payload, {
        syncUrl: "http://127.0.0.1:3000/api/admin/vendor-sync",
        syncToken: "tok_admin_sync_secret_123",
        fetchFn: failFetch,
      }),
    ).rejects.toSatisfy((err: Error) => {
      return (
        err.message.includes("HTTP 401") &&
        !err.message.includes("tok_admin_sync_secret_123")
      );
    });
  });

  it("keeps client-facing upsky_format_quote 100% wholesale-redacted per CONST-SEC-03 (AC-6)", () => {
    const cards = parsePackagesHtml(packagesHtml);
    const ranked = searchAndRankPackageOptions(cards, {
      sector: "LHE-JED-LHE",
      roomType: "quad",
      commissionPerPersonPkr: 9_500,
      markup: { type: "fixed_pkr", value: 12_000 },
    });

    const quote = formatAlRamlahWhatsappQuote({
      packages: [ranked.results[0]!],
    });
    expect(quote).toContain("255,500");
    expect(quote).not.toContain("243,500");
    expect(quote.toLowerCase()).not.toContain("upsky");
    expect(quote).not.toMatch(/UPV\d+/i);
  });

  it("groups packages by flightGroupKey sorted by lowest positive tier price when groupByFlightMatrix is true", () => {
    const cards = parsePackagesHtml(packagesHtml);
    const ranked = searchAndRankPackageOptions(cards, {
      roomTypes: ["sharing", "quint", "quad", "triple", "double"],
      minSeats: 1,
      limit: 0,
    });

    // Reverse UPV683 order so expensive option (262k) precedes cheaper option (239.8k) in input
    const reordered = [...ranked.results].sort((a, b) =>
      b.optionKey.localeCompare(a.optionKey),
    );

    const flatPayload = buildAlRamlahVendorSyncV2({
      packages: ranked.results,
      exportedAtIso: "2026-11-28T10:00:00.000Z",
    });
    expect(flatPayload.packages).toHaveLength(5);
    expect(flatPayload.packages.every((p) => p.hotelOptions === undefined)).toBe(
      true,
    );

    const matrixPayload = buildAlRamlahVendorSyncV2({
      packages: reordered,
      groupByFlightMatrix: true,
      exportedAtIso: "2026-11-28T10:00:00.000Z",
    });

    expect(
      AlRamlahVendorSyncPayloadV2Schema.safeParse(matrixPayload).success,
    ).toBe(true);
    expect(matrixPayload.packages).toHaveLength(3);

    const pkg683 = matrixPayload.packages.find(
      (p) => p.flightGroupKey === "upsky:pkg:683",
    )!;
    expect(pkg683.vendorExternalRef).toBe("upsky:pkg:683");
    // Lead option must be the lowest positive tier price (239,800 on 683:999), not 262,000!
    expect(pkg683.trueNetPkr.sharing).toBe(239_800);
    expect(pkg683.makkahHotel.name).toContain("Mather Al Jewar");
    expect(pkg683.hotelOptions).toHaveLength(2);
    expect(pkg683.hotelOptions?.[0]).toMatchObject({
      optionRef: "upsky:683:999",
      makkahNights: 12,
      madinahNights: 8,
    });
    expect(pkg683.hotelOptions?.[0]?.trueNetPkr.sharing).toBe(239_800);
    expect(pkg683.hotelOptions?.[1]).toMatchObject({
      optionRef: "upsky:683:1000",
    });
    expect(pkg683.hotelOptions?.[1]?.trueNetPkr.sharing).toBe(262_000);
  });

  it("supports limit: 0 unlimited export across >300 packages and >200 tickets plus includeCallNow and exportAlramlah defaults", () => {
    const baseCards = parsePackagesHtml(packagesHtml);
    const seedCard = baseCards[0]!;
    const manyCards = Array.from({ length: 350 }, (_, idx) => ({
      ...seedCard,
      packageId: String(1000 + idx),
      packageCode: `UPV${1000 + idx}`,
      hotelOptions: [seedCard.hotelOptions[0]!],
    }));

    const unlimitedPkgs = searchAndRankPackageOptions(manyCards, { limit: 0 });
    expect(unlimitedPkgs.matchedCount).toBe(350);
    expect(unlimitedPkgs.results).toHaveLength(350);

    const manyTickets: GroupTicketRow[] = Array.from(
      { length: 250 },
      (_, idx) => ({
        ...makeTicketFixture({
          groupId: String(5000 + idx),
          agCode: `AG#${5000 + idx}`,
          bookingStatus: idx === 249 ? "call_now" : "bookable",
          seatsAvailable: idx === 249 ? 0 : 10,
        }),
      }),
    );

    const unlimitedTickets = searchGroupTickets(
      manyTickets,
      {
        includeCallNow: true,
        limit: 0,
      },
      { todayPkt: "2026-12-01" },
    );
    expect(unlimitedTickets.matchedCount).toBe(250);
    expect(unlimitedTickets.results).toHaveLength(250);
    expect(
      unlimitedTickets.results.some(
        (t) => t.groupId === "5249" && t.bookingStatus === "call_now",
      ),
    ).toBe(true);

    const parsedExportDefaults = z.object(shapes.exportAlramlah).parse({});
    expect(parsedExportDefaults.limit).toBe(0);
    expect(parsedExportDefaults.ticketLimit).toBe(100);
    expect(parsedExportDefaults.includeCallNow).toBe(false);
    expect(parsedExportDefaults.groupByFlightMatrix).toBe(true);
    expect(parsedExportDefaults.includeCalculatorCatalog).toBe(false);

    const parsedExportZeroTicketLimit = z
      .object(shapes.exportAlramlah)
      .parse({ limit: 0, ticketLimit: 0, includeCallNow: true });
    expect(parsedExportZeroTicketLimit.ticketLimit).toBe(0);
    expect(parsedExportZeroTicketLimit.includeCallNow).toBe(true);
  });

  it("builds deduplicated calculatorCatalog.hotels from sourcePackages across Makkah & Madinah when includeCalculatorCatalog is true", () => {
    const htmlWithIncompleteCard = packagesHtml.replace(
      "Rou Khair (400m) or similar",
      "—",
    );
    const cards = parsePackagesHtml(htmlWithIncompleteCard);
    const ranked = searchAndRankPackageOptions(cards, {
      sector: "LHE-JED-LHE",
      limit: 0,
    });

    const payload = buildAlRamlahVendorSyncV2({
      packages: ranked.results,
      sourcePackages: cards,
      includeCalculatorCatalog: true,
      exportedAtIso: "2026-11-28T10:05:00.000Z",
    });

    expect(AlRamlahVendorSyncPayloadV2Schema.safeParse(payload).success).toBe(
      true,
    );
    const hotels = payload.calculatorCatalog?.hotels ?? [];

    // Makkah: Ajwa ziafa, Blora Moazan (deduped across 683 & 612), Mather Al Jewar (deduped across 683 & 690)
    // Madinah: Emaar Taiba, Najoom Fiddi, Rou Taiba (deduped across 683 & 690); "—" is skipped!
    expect(hotels).toHaveLength(6);
    expect(hotels.some((h) => h.name === "—")).toBe(false);

    const mather = hotels.find(
      (h) => h.vendorHotelRef === "upsky-hotel:makkah:mather-al-jewar",
    );
    expect(mather).toEqual({
      vendorHotelRef: "upsky-hotel:makkah:mather-al-jewar",
      name: "Mather Al Jewar",
      city: "makkah",
      stars: null,
      distanceMeters: 550,
      isShuttle: false,
      orSimilar: true,
      road: null,
    });

    const ajwa = hotels.find(
      (h) => h.vendorHotelRef === "upsky-hotel:makkah:ajwa-ziafa",
    );
    expect(ajwa).toMatchObject({
      city: "makkah",
      isShuttle: true,
      distanceMeters: 1500,
      road: null,
    });

    const emaar = hotels.find(
      (h) => h.vendorHotelRef === "upsky-hotel:madinah:emaar-taiba",
    );
    expect(emaar).toMatchObject({
      city: "madinah",
      distanceMeters: 150,
      isShuttle: false,
      road: null,
    });
  });
});
