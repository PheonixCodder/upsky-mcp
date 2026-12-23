import { createServer } from "node:http";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Page, Response } from "playwright-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalCore, type Core, type StatusResult } from "../src/core.js";
import {
  isDirectFlightText,
  matchesAirlineQuery,
  parseFlexibleBaggageKg,
  resolveAirlineMetadata,
  resolveAirportIata,
} from "../src/domain/aliases.js";
import {
  cleanCatalogHotelName,
  extractDistanceMetersFromText,
  isValidIsoCalendarDate,
  normalizeTo24hTime,
  parseIntegerAttr,
  resolveReturnDateWithRollover,
} from "../src/domain/normalize.js";
import { computeRoomTierPricing } from "../src/domain/pricing.js";
import { searchAndRankPackageOptions } from "../src/domain/ranking.js";
import {
  AlRamlahVendorSyncCalculatorCatalogHotelV2Schema,
  AlRamlahVendorSyncHotelOptionV2Schema,
  AlRamlahVendorSyncHotelV2Schema,
  AlRamlahVendorSyncPayloadV2Schema,
  MAX_VENDOR_SYNC_HOTEL_NAME_LENGTH,
  assertAllowedAlRamlahSyncUrl,
  buildAlRamlahVendorSyncV2,
  mapUpskyTicketCategory,
} from "../src/formatters/alramlah-studio.js";
import { TaskTracker } from "../src/patience.js";
import { formatPktTimestamp } from "../src/platform.js";
import { RemoteCore } from "../src/remote.js";
import { startCoordinatorServer } from "../src/server.js";
import { parseHotelRatesHtml } from "../src/site/hotels.js";
import {
  UpskyCooldownError,
  readUpskyCooldownState,
  resetUpskyPacingState,
  resolveJitterBounds,
  tripUpskyCircuitBreaker,
  waitForUpskyPacingSlot,
} from "../src/site/pacing.js";
import {
  clearPackagesCache,
  extractElementsByClass,
  parsePackagesHtml,
} from "../src/site/packages.js";
import {
  ensureAuthenticated,
  evaluateSessionFromDomSnapshot,
  gotoAuthenticatedPortalUrl,
  inspectPortalSession,
} from "../src/site/session.js";
import {
  clearTicketsCache,
  fetchGroupTickets,
  parseCompactViewTicketsHtml,
  parseTicketsHtml,
} from "../src/site/tickets.js";

const mockChromeState: {
  page: Page | null;
} = {
  page: null,
};

vi.mock("../src/chrome.js", () => ({
  CDP_PORT: 9334,
  PROFILE_DIR: "C:/tmp/upsky-hardening-profile",
  isCdpUp: async () => true,
  withBrowserPageLock: async <T>(work: () => Promise<T>): Promise<T> => work(),
  getUpskyPage: async (): Promise<Page> => {
    if (!mockChromeState.page) {
      throw new Error("Mock UpSky Page not configured in test.");
    }
    return mockChromeState.page;
  },
}));

const packagesFixtureHtml = readFileSync(
  resolve(process.cwd(), "tests/fixtures/upsky/packages-sample.html"),
  "utf8",
);
const ticketsFixtureHtml = readFileSync(
  resolve(process.cwd(), "tests/fixtures/upsky/tickets-sample.html"),
  "utf8",
);

// covers: Spec 0047 / E-083..E-102 + Shared Daemon Symmetry Contract
describe("Spec 0047 UpSky MCP Hardening (E-083..E-102, 100% Offline)", () => {
  const tempDirs: string[] = [];
  let prevHomeEnv: string | undefined;

  beforeEach(() => {
    prevHomeEnv = process.env.UPSKY_MCP_HOME;
    const dir = mkdtempSync(join(tmpdir(), "upsky-spec0047-"));
    tempDirs.push(dir);
    process.env.UPSKY_MCP_HOME = dir;
    mockChromeState.page = null;
    clearPackagesCache();
    clearTicketsCache();
    resetUpskyPacingState();
  });

  afterEach(() => {
    resetUpskyPacingState();
    clearPackagesCache();
    clearTicketsCache();
    if (prevHomeEnv === undefined) {
      delete process.env.UPSKY_MCP_HOME;
    } else {
      process.env.UPSKY_MCP_HOME = prevHomeEnv;
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
  });

  it("E-083: exports 0-seat bookable packages & tickets as sold_out instead of dropping them, and waits for jQuery.active === 0 + 2 stable AJAX ticks", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T12:00:00.000Z"));
    try {
      const zeroSeatPkgHtml = packagesFixtureHtml.replace(
        'data-seats="16"',
        'data-seats="0"',
      );
      const zeroSeatTixHtml = ticketsFixtureHtml.replace(
        'data-ava_seats="1"',
        'data-ava_seats="0"',
      );

      const visited: string[] = [];
      let currentUrl = "https://upsky.pk/index.php";
      const ajaxStates = [
        { loadingVisible: true, rowCount: 1, jqueryActive: 1 },
        { loadingVisible: false, rowCount: 2, jqueryActive: 1 },
        { loadingVisible: false, rowCount: 4, jqueryActive: 0 },
        { loadingVisible: false, rowCount: 4, jqueryActive: 0 },
        { loadingVisible: false, rowCount: 4, jqueryActive: 0 },
      ];
      let evalCallIdx = 0;

      mockChromeState.page = {
        url: () => currentUrl,
        isClosed: () => false,
        goto: async (url: string) => {
          visited.push(url);
          currentUrl = url;
          return { status: () => 200 } as unknown as Response;
        },
        content: async () =>
          currentUrl.includes("package2") ? zeroSeatPkgHtml : zeroSeatTixHtml,
        waitForTimeout: async () => undefined,
        evaluate: async (_fn: unknown, arg?: unknown) => {
          if (typeof arg === "object" && arg !== null && "groupsDataSel" in arg) {
            const state =
              ajaxStates[Math.min(evalCallIdx, ajaxStates.length - 1)]!;
            evalCallIdx += 1;
            return state;
          }
          return {
            hasPasswordInput: false,
            hasLoginNowLink: false,
            detectedAgencyName: "Al Ramlah Travels",
            hasPortalShellSignal: true,
            isChallengeOrErrorPage: false,
          };
        },
        locator: () => ({
          count: async () => 0,
          first: () => ({
            waitFor: async () => undefined,
            innerText: async () => "",
          }),
        }),
      } as unknown as Page;

      const core = new LocalCore();
      const exported = await core.exportAlramlah({
        includePackages: true,
        includeTickets: true,
        ticketCategory: "all",
        ticketLimit: 0,
        refresh: true,
      });

      // Waited past partial AJAX ticks (1 + 2 + 4 + 4 + 4 => 5 polls)
      expect(evalCallIdx).toBe(5);
      expect(visited.some((u) => u.includes("package2"))).toBe(true);
      expect(visited.some((u) => u.includes("groups"))).toBe(true);
      const pkg683 = exported.packages.find(
        (p) => p.flightGroupKey === "upsky:pkg:683",
      );
      expect(pkg683?.seatsAvailable).toBe(0);
      const tix3640 = exported.tickets.find(
        (t) => t.vendorExternalRef === "upsky-tix:3640",
      );
      expect(tix3640?.seatsAvailable).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("E-084, E-086, E-100: clamps negative attributes, parses commas, validates Gregorian dates, handles Dec->Jan rollover, normalizes times/IATAs, and isolates bad rows", () => {
    expect(parseIntegerAttr("-2")).toBe(0);
    expect(parseIntegerAttr("185,000")).toBe(185_000);
    expect(isValidIsoCalendarDate("2026-02-29")).toBe(false);
    expect(isValidIsoCalendarDate("2026-11-31")).toBe(false);
    expect(isValidIsoCalendarDate("2026-12-28")).toBe(true);
    expect(
      resolveReturnDateWithRollover("2026-12-28", "2026-01-12"),
    ).toEqual({ returnDate: "2027-01-12", invalidBeforeOutbound: false });
    expect(
      resolveReturnDateWithRollover("2026-12-28", "2026-06-01"),
    ).toEqual({ returnDate: null, invalidBeforeOutbound: true });
    expect(normalizeTo24hTime("11:25 AM - 03:05 PM", 16)).toBe(
      "11:25 - 15:05",
    );

    // Negative data-seats="-2", comma fare "185,000", invalid 31-11-2026 date row isolated cleanly
    const brokenAndValidTicketsHtml = `
      <div id="groups-data">
        <div class="groups-container" data-airline="saudi arabian airlines" data-sector="ISLAMABAD-JEDDAH">
          <h5>ISLAMABAD JEDDAH</h5>
          <table>
            <tr class="single-group">
              <td data-title="Date">31 - 11 - 2026<br>10 - 12 - 2026</td>
              <td data-title="Flight No">SV735<br>SV738</td>
              <td data-title="Time">11:25 AM - 03:05 PM<br>05:15 PM - 11:55 PM</td>
              <td data-title="Bag">23+23 KG<br>23+23 KG</td>
              <td data-title="Meal">YES</td>
              <td data-title="Fare">PKR 185,000</td>
              <td><button class="booknow" data-tour_id="9001" data-adult_pkr="185,000" data-ava_seats="-2">Book Now</button></td>
            </tr>
            <tr class="single-group">
              <td data-title="Date">28 - 12 - 2026<br>12 - 01 - 2026</td>
              <td data-title="Flight No">SV735<br>SV738</td>
              <td data-title="Time">11:25 AM - 03:05 PM<br>05:15 PM - 11:55 PM</td>
              <td data-title="Bag">23+23 KG<br>20+7 KG</td>
              <td data-title="Meal">YES</td>
              <td data-title="Fare">PKR 185,000</td>
              <td><button class="booknow" data-tour_id="9002" data-adult_pkr="185,000" data-ava_seats="-2" data-tot_seats="-5">Book Now</button></td>
            </tr>
          </table>
        </div>
      </div>
    `;

    const parsedTickets = parseTicketsHtml(brokenAndValidTicketsHtml, "umrah");
    expect(parsedTickets).toHaveLength(1);
    expect(parsedTickets[0]).toMatchObject({
      groupId: "9002",
      outboundDate: "2026-12-28",
      returnDate: "2027-01-12",
      adultFarePkr: 185_000,
      seatsAvailable: 0,
      totalSeats: null,
      outboundBaggageKg: 46,
      returnBaggageKg: 20,
    });

    const v2 = buildAlRamlahVendorSyncV2({
      tickets: parsedTickets,
      exportedAtIso: "2026-12-09T00:00:00.000Z",
    });
    expect(v2.tickets).toHaveLength(1);
    expect(v2.tickets[0]).toMatchObject({
      originCode: "ISB",
      destinationCode: "JED",
      airlineIataCode: "SV",
      outboundTime: "11:25 - 15:05",
      returnTime: "17:15 - 23:55",
      returnDate: "2027-01-12",
    });

    // Negative data-seats="-2" & comma prices on package cards
    const negPkgHtml = packagesFixtureHtml
      .replace('data-seats="16"', 'data-seats="-2"')
      .replace('data-base-price="239800"', 'data-base-price="239,800"');
    const pkgs = parsePackagesHtml(negPkgHtml);
    expect(pkgs).toHaveLength(3);
    expect(pkgs[0]?.seatsAvailable).toBe(0);
    expect(pkgs[0]?.hotelOptions[0]?.basePricesPkr.sharing).toBe(239_800);
  });

  it("E-085: ranks complete dual-Haram stays ahead of cheaper incomplete rows and never emits literal '—' as makkahHotel", () => {
    const htmlWithMissingMakkah = packagesFixtureHtml.replace(
      "Mather Al Jewar (550m) or similar",
      "—",
    );
    const cards = parsePackagesHtml(htmlWithMissingMakkah);
    const ranked = searchAndRankPackageOptions(cards, {
      sector: "LHE-JED-LHE",
      tab: "non_commission",
      includeIncompleteStays: true,
      roomTypes: ["sharing", "quad"],
      minSeats: 0,
      limit: 0,
    });

    const v2 = buildAlRamlahVendorSyncV2({
      packages: ranked.results,
      groupByFlightMatrix: true,
      exportedAtIso: "2026-12-09T00:00:00.000Z",
    });

    const pkg683 = v2.packages.find(
      (p) => p.flightGroupKey === "upsky:pkg:683",
    )!;
    // Complete Blora Moazan (262,000) beats cheaper broken Makkah="—" row (239,800) as lead!
    expect(pkg683.makkahHotel.name).toBe("Blora Moazan");
    expect(pkg683.hotelOptions?.[0]?.makkahHotel.name).toBe("Blora Moazan");
    expect(pkg683.hotelOptions?.[1]?.makkahHotel.name).not.toBe("—");
  });

  it("E-088 & E-093: blocks 2026/AG# fares and ONE-WAY/NON-REF sectors in compact_view.php, and excludes Gulf/EUR non-PKR fares", () => {
    const trickyCompactHtml = `
      <table>
        <tbody>
          <tr data-depdate="15 Dec 2026">
            <td>NON-REF</td>
            <td>ONE-WAY</td>
            <td>15 - 12 - 2026</td>
            <td>SV 739</td>
            <td>AG#3640</td>
            <td><button class="booknow" data-tour_id="7701" data-ava_seats="5">Book Now</button></td>
          </tr>
          <tr data-depdate="15 Dec 2026">
            <td data-title="Date">15 - 12 - 2026</td>
            <td data-title="Flight No">WY 344</td>
            <td data-title="Time">09:00 - 11:00</td>
            <td data-title="Bag">30 KG</td>
            <td data-title="Meal">YES</td>
            <td data-title="Fare">OMR 45</td>
            <td><button class="booknow" data-tour_id="7702" data-group_name="oman air-ISB-MCT" data-ava_seats="5">Book Now</button></td>
          </tr>
          <tr data-depdate="16 Dec 2026">
            <td data-title="Date">16 - 12 - 2026</td>
            <td data-title="Flight No">SV 731</td>
            <td data-title="Time">10:00 - 14:00</td>
            <td data-title="Bag">23 KG</td>
            <td data-title="Meal">YES</td>
            <td data-title="Fare">SR 2500</td>
            <td><button class="booknow" data-tour_id="7703" data-group_name="saudia-LHE-JED" data-ava_seats="5">Book Now</button></td>
          </tr>
        </tbody>
      </table>
    `;

    const rows = parseCompactViewTicketsHtml(trickyCompactHtml, {
      todayPkt: "2026-12-01",
    });
    expect(rows.some((r) => r.groupId === "7701")).toBe(false);
    const omr = rows.find((r) => r.groupId === "7702");
    expect(omr?.currency).toBe("OMR");
    const sar = rows.find((r) => r.groupId === "7703");
    expect(sar?.currency).toBe("SAR");

    // Non-PKR rows must never export in v2
    const v2 = buildAlRamlahVendorSyncV2({
      tickets: rows.filter((r) => r.currency === "PKR"),
      exportedAtIso: "2026-12-09T00:00:00.000Z",
    });
    expect(v2.tickets).toHaveLength(0);
  });

  it("E-089: classifies inbound non-KSA routes (DXB-LHE, LHR-ISB, MCT-KHI) accurately by inspecting BOTH originCode and destinationCode", () => {
    const makeRow = (groupId: string, sector: string) => ({
      groupId,
      agCode: `AG#${groupId}`,
      bookingStatus: "bookable" as const,
      currency: "PKR",
      category: "all" as const,
      groupCategoryLabel: "ALL",
      airline: "emirates",
      sector,
      routeLabel: sector,
      isRoundTrip: false,
      outboundDate: "2026-12-20",
      departureDayOfWeek: "sun" as const,
      outboundTimeWindow: "morning" as const,
      returnTimeWindow: null,
      returnDate: null,
      tripDays: null,
      outboundFlight: "EK 623",
      returnFlight: null,
      outboundTime: "09:00 - 11:30",
      returnTime: null,
      outboundBaggageKg: 30,
      returnBaggageKg: null,
      mealIncluded: true,
      isDirect: true,
      adultFarePkr: 90_000,
      childFarePkr: 90_000,
      infantFarePkr: 0,
      seatsAvailable: 10,
      totalSeats: 20,
    });

    expect(
      mapUpskyTicketCategory(makeRow("1", "DXB-LHE"), "DXB", "LHE"),
    ).toBe("uae_one_way");
    expect(
      mapUpskyTicketCategory(makeRow("2", "LHR-ISB"), "LHR", "ISB"),
    ).toBe("uk_other");
    expect(
      mapUpskyTicketCategory(makeRow("3", "MCT-KHI"), "MCT", "KHI"),
    ).toBe("gulf_other");
  });

  it("E-090, E-091, E-095: rejects Bootstrap .card-header/.card-body UI panels, maps <th> columns, parses '1,500 m'/'from Nabawi', strips comments/quoted '>', and unifies cleanCatalogHotelName", () => {
    const hotelHtml = `
      <div class="card">
        <div class="card-header"><h4>Filter Hotels</h4></div>
        <div class="card-body"><form><select><option>All</option></select></form></div>
      </div>
      <table>
        <tr><th>Hotel Name</th><th>Distance</th><th>Sharing</th><th>Private Room</th></tr>
        <tr>
          <td>Voco Makkah 5* (Shuttle)</td>
          <td>1,500 m from Nabawi · Ibrahim Al Khalil</td>
          <td>PKR 6,500</td>
          <td>PKR 24,000</td>
        </tr>
        <tr>
          <td>Al Kiswah + Al Kiswah n</td>
          <td>1.5 km</td>
          <td>SAR 120</td>
          <td>PKR 19,500</td>
        </tr>
      </table>
    `;
    const hotels = parseHotelRatesHtml(hotelHtml, "madinah");
    expect(hotels).toHaveLength(2);
    expect(hotels.some((h) => /filter/i.test(h.name))).toBe(false);
    expect(hotels[0]).toMatchObject({
      vendorHotelRef: "upsky-hotel:madinah:voco-makkah",
      name: "Voco Makkah",
      stars: 5,
      distanceMeters: 1500,
      isShuttle: true,
      sharingNetNightlyPkr: 6_500,
      privateRoomNetNightlyPkr: 24_000,
    });
    expect(hotels[1]).toMatchObject({
      vendorHotelRef: "upsky-hotel:madinah:al-kiswah",
      name: "Al Kiswah",
      distanceMeters: 1500,
      privateRoomNetNightlyPkr: 19_500,
    });
    expect(hotels[1]?.sharingNetNightlyPkr).toBeUndefined();

    expect(cleanCatalogHotelName("Mather Al Jewar (550m) or similar")).toEqual({
      cleanName: "Mather Al Jewar",
      orSimilar: true,
      isBlank: false,
    });
    // E-091 regression: parenthetical "(OR SIMILAR)", mixed "(550m, or similar)", and trailing unbalanced "(" / "["
    expect(cleanCatalogHotelName("AL KISWAH TOWER (OR SIMILAR)")).toEqual({
      cleanName: "AL KISWAH TOWER",
      orSimilar: true,
      isBlank: false,
    });
    expect(cleanCatalogHotelName("Mather Al Jewar (550m, or similar)")).toEqual({
      cleanName: "Mather Al Jewar",
      orSimilar: true,
      isBlank: false,
    });
    expect(
      cleanCatalogHotelName("Mather Al Jewar (1.5 km, Shuttle Service, or similar)"),
    ).toEqual({
      cleanName: "Mather Al Jewar",
      orSimilar: true,
      isBlank: false,
    });
    expect(cleanCatalogHotelName("AL KISWAH TOWER [OR SIMILAR]")).toEqual({
      cleanName: "AL KISWAH TOWER",
      orSimilar: true,
      isBlank: false,
    });
    expect(cleanCatalogHotelName("AL KISWAH TOWER (OR SIMILAR")).toEqual({
      cleanName: "AL KISWAH TOWER",
      orSimilar: true,
      isBlank: false,
    });
    expect(cleanCatalogHotelName("Mather Al Jewar (550m, or similar")).toEqual({
      cleanName: "Mather Al Jewar",
      orSimilar: true,
      isBlank: false,
    });
    expect(cleanCatalogHotelName("AL KISWAH TOWER (")).toEqual({
      cleanName: "AL KISWAH TOWER",
      orSimilar: false,
      isBlank: false,
    });
    expect(cleanCatalogHotelName("AL KISWAH TOWER [")).toEqual({
      cleanName: "AL KISWAH TOWER",
      orSimilar: false,
      isBlank: false,
    });
    // Valid balanced parenthetical hotel qualifiers must remain intact
    expect(cleanCatalogHotelName("Pullman Zamzam (Clock Tower)")).toEqual({
      cleanName: "Pullman Zamzam (Clock Tower)",
      orSimilar: false,
      isBlank: false,
    });
    expect(
      cleanCatalogHotelName("Pullman Zamzam (Clock Tower) (OR SIMILAR)"),
    ).toEqual({
      cleanName: "Pullman Zamzam (Clock Tower)",
      orSimilar: true,
      isBlank: false,
    });
    expect(
      cleanCatalogHotelName("Pullman Zamzam (Clock Tower, or similar)"),
    ).toEqual({
      cleanName: "Pullman Zamzam (Clock Tower)",
      orSimilar: true,
      isBlank: false,
    });
    // Verify canonical vendorHotelRef never fragments on "(OR SIMILAR)" or "(550m, or similar)"
    const parentheticalHtml = `
      <table>
        <tr><th>Hotel Name</th><th>Sharing</th></tr>
        <tr><td>AL KISWAH TOWER (OR SIMILAR)</td><td>PKR 6,000</td></tr>
        <tr><td>Mather Al Jewar (550m, or similar)</td><td>PKR 7,500</td></tr>
      </table>
    `;
    const parentheticalHotels = parseHotelRatesHtml(parentheticalHtml, "makkah");
    expect(parentheticalHotels).toHaveLength(2);
    expect(parentheticalHotels[0]).toMatchObject({
      vendorHotelRef: "upsky-hotel:makkah:al-kiswah-tower",
      name: "AL KISWAH TOWER",
      orSimilar: true,
    });
    expect(parentheticalHotels[1]).toMatchObject({
      vendorHotelRef: "upsky-hotel:makkah:mather-al-jewar",
      name: "Mather Al Jewar",
      distanceMeters: 550,
      orSimilar: true,
    });
    expect(extractDistanceMetersFromText("1,500 m from Nabawi")).toBe(1500);

    // E-095: comment stripping and quoted '>' in attribute values
    const commentedHtml = `
      <!-- <div class="pkg api-flight-card" data-seats="99"><div>Broken</div></div> -->
      <div class="pkg api-flight-card" title="Best > Value"><span>Live Card</span></div>
    `;
    const extracted = extractElementsByClass(
      commentedHtml,
      "div",
      "api-flight-card",
    );
    expect(extracted).toHaveLength(1);
    expect(extracted[0]?.innerHtml).toContain("Live Card");
  });

  it("E-092, E-096, E-098, E-099, E-102: disambiguates duplicate hotelOptionId with entryNo, derives durationDays & includesTransport, parses 23+23/No Meal/transit isDirect, and handles trueNetPkr<=0 & commission portalMeta", () => {
    // E-096
    expect(parseFlexibleBaggageKg("23+23 KG")).toBe(46);
    expect(parseFlexibleBaggageKg("23+23+7 KG")).toBe(46);
    expect(parseFlexibleBaggageKg("20+7 KG")).toBe(20);
    expect(parseFlexibleBaggageKg("Hand Carry 7 KG")).toBe(0);
    expect(parseFlexibleBaggageKg("0 Stops")).toBeNull();
    expect(isDirectFlightText("FZ 360 - FZ 835", "0 Stops")).toBe(false);
    expect(isDirectFlightText("EK 623", "", "LHE-DXB-JED")).toBe(false);
    expect(isDirectFlightText("SV 735", "0 Stops", "LHE-JED-LHE")).toBe(true);

    // E-100 aliases
    expect(matchesAirlineQuery("saudia", ["SV735"], "SV")).toBe(true);
    expect(resolveAirlineMetadata("", ["PA472"]).airlineIataCode).toBe("PA");
    expect(resolveAirlineMetadata("Flyadeal", ["F3101"]).airlineIataCode).toBe("F3");
    expect(resolveAirlineMetadata("Turkish Airlines").airlineIataCode).toBe("TK");
    expect(resolveAirlineMetadata("SriLankan Airlines").airlineIataCode).toBe("UL");
    expect(resolveAirlineMetadata("British Airways").airlineIataCode).toBe("BA");
    expect(resolveAirportIata("Dera Ghazi Khan")).toBe("DGK");
    expect(resolveAirportIata("Rahim Yar Khan")).toBe("RYK");
    expect(resolveAirportIata("Bahawalpur")).toBe("BWP");

    // E-098 trueNetPkr <= 0 -> "On Request"
    const invalidNet = computeRoomTierPricing({
      tier: "quad",
      rawBasePkr: 20_000,
      tab: "commission",
      commissionPerPersonPkr: 22_000,
    });
    expect(invalidNet.status).toBe("On Request");
    expect(invalidNet.trueNetPkr).toBeNull();

    // E-092 duplicate hotelOptionId disambiguated by entryNo + E-098 untrimmed data-comtype=" 1 " + E-096 No Meal + E-102 missing data-duration
    const dupHtml = packagesFixtureHtml
      .replace('data-comtype="0"', 'data-comtype=" 1 "')
      .replace('data-duration="21"', "")
      .replace("<span>Meal Included</span>", "<span>No Meal Included</span>")
      .replaceAll("'1000'", "'999'");
    const dupCards = parsePackagesHtml(dupHtml);
    expect(dupCards[0]?.tab).toBe("commission");
    expect(dupCards[0]?.durationDays).toBe(21);
    expect(dupCards[0]?.outboundLeg?.mealIncluded).toBe(false);
    expect(dupCards[0]?.hotelOptions[0]?.hotelOptionId).toBe("999~1707");
    expect(dupCards[0]?.hotelOptions[1]?.hotelOptionId).toBe("999~1708");

    // E-098/E-103 portalMeta emitted whenever packages.length > 0 && effectiveCommissionMeta !== undefined, E-099 dynamic includesTransport
    const nonCommCard = dupCards[0]!;
    const rankedNonComm = searchAndRankPackageOptions([dupCards[0]!], {
      tab: "commission",
      minSeats: 0,
    });
    // Also test pure non-commission card UPV683 from clean fixture
    const cleanCards = parsePackagesHtml(packagesFixtureHtml);
    const onlyNonComm = searchAndRankPackageOptions([cleanCards[0]!], {
      tab: "non_commission",
    });
    const noCommPayload = buildAlRamlahVendorSyncV2({
      packages: onlyNonComm.results,
      upskyCommissionAppliedPkr: 22_000,
      exportedAtIso: "2026-12-09T00:00:00.000Z",
    });
    expect(noCommPayload.portalMeta).toEqual({
      commissionAppliedPkr: 22_000,
      upskyCommissionAppliedPkr: 22_000,
      priceBasis: "b2b_net",
    });
    expect(noCommPayload.packages[0]?.includesTransport).toBe(true);
    expect(nonCommCard.packageId).toBe("683");
    expect(rankedNonComm.results[0]?.optionKey).toContain("683:999");

    // Card 2 (UPV612) has data-transport="" -> Spec 0064 MCP-01 defaults package2 with_flight cards to includesTransport: true
    const card612Ranked = searchAndRankPackageOptions([cleanCards[1]!], {
      tab: "commission",
    });
    const payload612 = buildAlRamlahVendorSyncV2({
      packages: card612Ranked.results,
      upskyCommissionAppliedPkr: 22_000,
      exportedAtIso: "2026-12-09T00:00:00.000Z",
    });
    expect(payload612.packages[0]?.includesTransport).toBe(true);
    expect(payload612.portalMeta).toEqual({
      commissionAppliedPkr: 22_000,
      upskyCommissionAppliedPkr: 22_000,
      priceBasis: "commission_gross",
    });
  });

  it("E-097: reuses packagesCache in fetchUpskyHotelRates when includePackages=false and skips caching 0-row 'all' tickets", async () => {
    let pkgVisits = 0;
    let ticketVisits = 0;
    let currentUrl = "https://upsky.pk/index.php";

    mockChromeState.page = {
      url: () => currentUrl,
      isClosed: () => false,
      goto: async (url: string) => {
        currentUrl = url;
        if (url.includes("package2")) pkgVisits += 1;
        if (url.includes("groups-by-filter") || url.includes("compact_view")) {
          ticketVisits += 1;
        }
        return { status: () => 200 } as unknown as Response;
      },
      content: async () => {
        if (currentUrl.includes("package2")) return packagesFixtureHtml;
        if (currentUrl.includes("hotels-rates")) {
          return `<table><tr><th>Hotel Name</th><th>Sharing</th></tr><tr><td>Emaar Taiba</td><td>PKR 7,000</td></tr></table>`;
        }
        return `<div id="groups-data"></div>`;
      },
      waitForTimeout: async () => undefined,
      evaluate: async (_fn: unknown, arg?: unknown) => {
        if (typeof arg === "object" && arg !== null && "groupsDataSel" in arg) {
          return { loadingVisible: false, rowCount: 0, jqueryActive: 0 };
        }
        return {
          hasPasswordInput: false,
          hasLoginNowLink: false,
          detectedAgencyName: "Al Ramlah Travels",
          hasPortalShellSignal: true,
          isChallengeOrErrorPage: false,
        };
      },
      locator: () => ({
        count: async () => 0,
        first: () => ({
          waitFor: async () => undefined,
          innerText: async () => "",
        }),
      }),
    } as unknown as Page;

    const core = new LocalCore();
    // 1. Summary populates packagesCache
    await core.exportAlramlah({
      includePackages: true,
      includeTickets: false,
      refresh: true,
    });
    expect(pkgVisits).toBe(1);

    // 2. Hotel rates call with includePackages: false & refresh: true MUST reuse packagesCache (no 2nd package2 visit)
    const ratesRes = await core.exportAlramlah({
      includePackages: false,
      includeTickets: false,
      includeCalculatorCatalog: true,
      includeHotelRates: true,
      refresh: true,
    });
    expect(pkgVisits).toBe(1);
    expect(ratesRes.calculatorCatalog?.hotels?.length).toBeGreaterThan(0);

    // 3. Empty "all" tickets are NOT cached for 180s
    await fetchGroupTickets({ category: "all" });
    const firstVisits = ticketVisits;
    await fetchGroupTickets({ category: "all" });
    expect(ticketVisits).toBeGreaterThan(firstVisits);
  });

  it("E-087, E-094, E-101, E-102: coordinator returns role:'none' on dead port, blocks prototype RPC, serializes 429 COOLDOWN_ACTIVE, formats h23 midnight, and TTL/LRU evicts TaskTracker", async () => {
    // 1. Dead/foreign TCP port -> role: "none" (never "client")
    const foreignServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ name: "other-app" }));
    });
    await new Promise<void>((r) => foreignServer.listen(0, "127.0.0.1", r));
    const foreignAddr = foreignServer.address();
    const foreignPort =
      typeof foreignAddr === "object" && foreignAddr ? foreignAddr.port : 0;
    try {
      const deadProbe = await startCoordinatorServer(
        {
          status: async () => {
            throw new Error("should not call");
          },
        } as unknown as Core,
        { port: foreignPort, probeRetries: 1 },
      );
      expect(deadProbe.role).toBe("none");
    } finally {
      await new Promise<void>((r) => foreignServer.close(() => r()));
    }

    // 2. Owner coordinator: prototype allowlist block + structured HTTP 429 COOLDOWN_ACTIVE + token unlink
    const dir = tempDirs[0]!;
    const tokenFile = join(dir, "coord-token");
    const fakeCooldownCore: Core = {
      status: async (_args): Promise<StatusResult> => {
        throw new UpskyCooldownError({
          status: 429,
          reason: "HTTP 429 Too Many Requests",
          cooldownUntilIso: "2026-12-09T14:00:00.000Z",
        });
      },
    } as unknown as Core;

    const owner = await startCoordinatorServer(fakeCooldownCore, {
      port: 0,
      tokenFile,
    });
    expect(owner.role).toBe("owner");
    expect(existsSync(tokenFile)).toBe(true);
    const token = readFileSync(tokenFile, "utf8").trim();

    try {
      // Prototype dispatch blocked (404)
      const protoRes = await fetch(
        `http://127.0.0.1:${owner.port}/api/toString`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-upsky-token": token,
          },
          body: "{}",
        },
      );
      expect(protoRes.status).toBe(404);

      // Structured 429 COOLDOWN_ACTIVE reconstructed by RemoteCore
      const remote = new RemoteCore(owner.port, tokenFile);
      await expect(remote.status({ detailed: true })).rejects.toMatchObject({
        name: "UpskyCooldownError",
        status: 429,
        cooldownUntilIso: "2026-12-09T14:00:00.000Z",
        reason: "HTTP 429 Too Many Requests",
      });
    } finally {
      await owner.close();
    }
    expect(existsSync(tokenFile)).toBe(false);

    // 3. Midnight h23 format (never "24:xx:xx PKT")
    expect(formatPktTimestamp(new Date("2026-12-09T19:00:00.000Z"))).toBe(
      "2026-12-10 00:00:00 PKT",
    );

    // 4. TaskTracker TTL & max-50 LRU eviction
    let trackerNow = 10_000;
    const tracker = new TaskTracker(20, {
      maxCompleted: 2,
      completedTtlMs: 1_000,
      nowFn: () => trackerNow,
    });
    let res1!: (v: string) => void;
    let res2!: (v: string) => void;
    let res3!: (v: string) => void;
    const slow1 = new Promise<string>((r) => {
      res1 = r;
    });
    const slow2 = new Promise<string>((r) => {
      res2 = r;
    });
    const slow3 = new Promise<string>((r) => {
      res3 = r;
    });
    const [h1, h2, h3] = (await Promise.all([
      tracker.runPatient("t1", slow1),
      tracker.runPatient("t2", slow2),
      tracker.runPatient("t3", slow3),
    ])) as Array<{ task_id: string }>;
    expect(h1.task_id).toBeTruthy();
    expect(h2.task_id).toBeTruthy();
    expect(h3.task_id).toBeTruthy();

    res1("one");
    await Promise.resolve();
    res2("two");
    await Promise.resolve();
    res3("three");
    await new Promise((r) => setTimeout(r, 15));

    // Max 2 completed => h1 evicted!
    const summariesAfterMax = tracker.listSummaries();
    expect(summariesAfterMax).toHaveLength(2);
    expect(summariesAfterMax.some((t) => t.task_id === h1.task_id)).toBe(false);
    expect(summariesAfterMax.some((t) => t.task_id === h2.task_id)).toBe(true);
    expect(summariesAfterMax.some((t) => t.task_id === h3.task_id)).toBe(true);
    // Advance clock past TTL => h2 and h3 evicted
    trackerNow += 2_000;
    expect(tracker.listSummaries()).toHaveLength(0);

    // 5. Cloudflare / HTTP 500 session & breaker + [::1] + strict upsky vendor literal
    expect(() =>
      assertAllowedAlRamlahSyncUrl("http://[::1]:3000/api/admin/vendor-sync"),
    ).not.toThrow();
    expect(
      AlRamlahVendorSyncPayloadV2Schema.safeParse({
        schemaVersion: "al-ramlah-vendor-sync/v2.1",
        vendor: "upsky",
        exportedAtIso: "2026-12-09T00:00:00.000Z",
        packages: [],
        tickets: [],
      }).success,
    ).toBe(true);
    expect(
      AlRamlahVendorSyncPayloadV2Schema.safeParse({
        schemaVersion: "al-ramlah-vendor-sync/v2.1",
        vendor: "jinnah",
        exportedAtIso: "2026-12-09T00:00:00.000Z",
        packages: [],
        tickets: [],
      }).success,
    ).toBe(false);

    // Positive portal signal required for signedIn: true (HTTP 500 or blank page rejected)
    expect(
      evaluateSessionFromDomSnapshot({
        url: "https://upsky.pk/package2/index.php",
        hasPasswordInput: false,
        hasLoginNowLink: false,
        detectedAgencyName: null,
        hasPortalShellSignal: false,
      }),
    ).toEqual({ signedIn: false, inPortal: false, agencyName: null });

    expect(
      evaluateSessionFromDomSnapshot({
        url: "https://upsky.pk/package2/index.php",
        hasPasswordInput: false,
        hasLoginNowLink: false,
        detectedAgencyName: "Al Ramlah Travels",
        httpStatus: 500,
      }),
    ).toEqual({ signedIn: false, inPortal: false, agencyName: null });

    // CF challenge & HTTP 500 trip 0-retry breaker & PHPSESSID reload re-verifies inspectPortalSession
    const cfCooldownFile = join(dir, "cf-cooldown.json");
    const cfPage = {
      url: () => "https://upsky.pk/package2/index.php",
      isClosed: () => false,
      goto: async () => ({ status: () => 200 }) as unknown as Response,
      content: async () =>
        "<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={};</script></body></html>",
      waitForTimeout: async () => undefined,
      evaluate: async () => ({
        hasPasswordInput: false,
        hasLoginNowLink: false,
        detectedAgencyName: null,
      }),
      locator: () => ({ count: async () => 0 }),
    } as unknown as Page;

    const cfInspect = await inspectPortalSession(cfPage);
    expect(cfInspect.signedIn).toBe(false);

    await expect(
      gotoAuthenticatedPortalUrl(
        {
          ...cfPage,
          url: () => "https://upsky.pk/index.php",
          goto: async () => ({ status: () => 500 }) as unknown as Response,
          content: async () => packagesFixtureHtml,
          evaluate: async () => ({
            hasPasswordInput: false,
            hasLoginNowLink: false,
            detectedAgencyName: "Al Ramlah Travels",
            hasPortalShellSignal: true,
          }),
        } as unknown as Page,
        "https://upsky.pk/package2/index.php",
        "domcontentloaded",
        { cooldownFilePath: cfCooldownFile },
      ),
    ).rejects.toBeInstanceOf(UpskyCooldownError);

    expect(readUpskyCooldownState({ cooldownFilePath: cfCooldownFile })?.status).toBe(
      500,
    );

    // Pacing persisted slot across cold-process disk reload & VITEST-only jitter bypass
    const slotCooldownFile = join(dir, "slot-persist.json");
    let nowVal = 50_000;
    const sleeps: number[] = [];
    // Simulate prior process having written .slot.json to disk while this process has NO in-memory entry yet
    writeFileSync(
      `${slotCooldownFile}.slot.json`,
      JSON.stringify({ lastSlotAtMs: nowVal }),
      "utf8",
    );
    const w2 = await waitForUpskyPacingSlot({
      cooldownFilePath: slotCooldownFile,
      nowFn: () => nowVal,
      sleepFn: async (ms) => {
        sleeps.push(ms);
        nowVal += ms;
      },
      randomFn: () => 0.5,
    });
    expect(w2).toBe(7_000);
    expect(sleeps).toEqual([7_000]);
    expect(existsSync(`${slotCooldownFile}.slot.json`)).toBe(true);

    // Zero-jitter test bypass is gated strictly on VITEST, NOT NODE_ENV=test
    const prevVitest = process.env.VITEST;
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      expect(resolveJitterBounds()).toEqual({ minMs: 0, maxMs: 0 });
      delete process.env.VITEST;
      process.env.NODE_ENV = "test";
      expect(resolveJitterBounds()).toEqual({ minMs: 5_000, maxMs: 9_000 });
    } finally {
      if (prevVitest === undefined) delete process.env.VITEST;
      else process.env.VITEST = prevVitest;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
    // Ensure ensureAuthenticated is imported & exercised cleanly with tripUpskyCircuitBreaker
    const authCooldownFile = join(dir, "auth-cb.json");
    tripUpskyCircuitBreaker({
      status: 522,
      reason: "Cloudflare 522 Connection timed out",
      cooldownFilePath: authCooldownFile,
    });
    await expect(
      ensureAuthenticated(cfPage, { cooldownFilePath: authCooldownFile }),
    ).rejects.toBeInstanceOf(UpskyCooldownError);
  });

  it("E-103: always emits portalMeta for non-empty package exports with explicit commission and enforces <=160-char hotel name parity", () => {
    const cleanCards = parsePackagesHtml(packagesFixtureHtml);
    const onlyNonComm = searchAndRankPackageOptions([cleanCards[0]!], {
      tab: "non_commission",
    });

    // 1. Explicit 0 commission on non-commission-only package export still emits portalMeta
    const zeroCommPayload = buildAlRamlahVendorSyncV2({
      packages: onlyNonComm.results,
      upskyCommissionAppliedPkr: 0,
      exportedAtIso: "2026-12-14T00:00:00.000Z",
    });
    expect(zeroCommPayload.portalMeta).toEqual({
      commissionAppliedPkr: 0,
      upskyCommissionAppliedPkr: 0,
      priceBasis: "b2b_net",
    });

    // 2. Undefined commission on non-commission-only package export omits portalMeta
    const undefinedCommPayload = buildAlRamlahVendorSyncV2({
      packages: onlyNonComm.results,
      exportedAtIso: "2026-12-14T00:00:00.000Z",
    });
    expect(undefinedCommPayload.portalMeta).toBeUndefined();

    // 3. Empty packages (ticket-only export) omits portalMeta even when commission is passed
    const emptyPackagesPayload = buildAlRamlahVendorSyncV2({
      packages: [],
      tickets: [],
      upskyCommissionAppliedPkr: 22_000,
      exportedAtIso: "2026-12-14T00:00:00.000Z",
    });
    expect(emptyPackagesPayload.portalMeta).toBeUndefined();

    // 4. >=161-char hotel names are sliced to <= 160 chars across domain, hotels scraper, and v2 sync export
    expect(MAX_VENDOR_SYNC_HOTEL_NAME_LENGTH).toBe(160);
    const overlongMakkah = `Grand Haramain Royal Residence Tower ${"M".repeat(165)}`;
    const overlongMadinah = `Madinah Prophet Mosque Front Suite ${"D".repeat(165)}`;
    expect(overlongMakkah.length).toBeGreaterThan(180);

    const cleaned = cleanCatalogHotelName(overlongMakkah);
    expect(cleaned.cleanName.length).toBeLessThanOrEqual(160);

    const scrapedHotels = parseHotelRatesHtml(
      `<table><tr><td>${overlongMakkah}</td><td>Makkah</td><td>250m</td><td>35,000</td><td>18,000</td></tr></table>`,
      "makkah",
    );
    expect(scrapedHotels).toHaveLength(1);
    expect(scrapedHotels[0]!.name.length).toBeLessThanOrEqual(160);

    const baseOpt = onlyNonComm.results[0]!;
    const mutatedOpt = {
      ...baseOpt,
      makkahHotel: overlongMakkah,
      madinahHotel: overlongMadinah,
    };
    const mutatedCard = {
      ...cleanCards[0]!,
      hotelOptions: cleanCards[0]!.hotelOptions.map((h, idx) =>
        idx === 0
          ? {
              ...h,
              makkah: { ...h.makkah, name: overlongMakkah },
              madinah: { ...h.madinah, name: overlongMadinah },
            }
          : h,
      ),
    };

    const clampedPayload = buildAlRamlahVendorSyncV2({
      packages: [mutatedOpt],
      sourcePackages: [mutatedCard],
      extraCatalogHotels: [
        {
          vendorHotelRef: "upsky-hotel:makkah:overlong-extra",
          name: overlongMakkah,
          city: "makkah",
          stars: 5,
          distanceMeters: 250,
          isShuttle: false,
          road: "Ajyad Street",
          sharingNetNightlyPkr: 18_000,
          privateRoomNetNightlyPkr: 35_000,
        },
      ],
      includeCalculatorCatalog: true,
      upskyCommissionAppliedPkr: 22_000,
      exportedAtIso: "2026-12-14T00:00:00.000Z",
    });

    expect(clampedPayload.packages).toHaveLength(1);
    expect(clampedPayload.packages[0]!.makkahHotel.name.length).toBeLessThanOrEqual(
      160,
    );
    expect(
      clampedPayload.packages[0]!.madinahHotel?.name.length ?? 0,
    ).toBeLessThanOrEqual(160);
    expect(
      clampedPayload.packages[0]!.hotelOptions?.[0]?.makkahHotel.name.length ?? 0,
    ).toBeLessThanOrEqual(160);
    for (const catHotel of clampedPayload.calculatorCatalog?.hotels ?? []) {
      expect(catHotel.name.length).toBeLessThanOrEqual(160);
    }

    // Raw >160-char schemas reject deterministically matching web/lib/validations/vendor-sync.ts
    expect(
      AlRamlahVendorSyncHotelV2Schema.safeParse({
        name: "H".repeat(161),
        stars: 4,
        distanceMeters: 400,
        isShuttle: false,
        road: null,
      }).success,
    ).toBe(false);
    expect(
      AlRamlahVendorSyncHotelOptionV2Schema.safeParse({
        optionRef: "opt-overlong",
        title: "Option Overlong",
        makkahNights: 7,
        madinahNights: 7,
        makkahHotel: {
          name: "H".repeat(161),
          stars: null,
          distanceMeters: 400,
          isShuttle: false,
          road: null,
        },
        madinahHotel: null,
        trueNetPkr: {
          sharing: 210_000,
          quint: null,
          quad: 220_000,
          triple: 235_000,
          double: 260_000,
          childWithoutBed: null,
          infant: null,
        },
      }).success,
    ).toBe(false);
    expect(
      AlRamlahVendorSyncCalculatorCatalogHotelV2Schema.safeParse({
        vendorHotelRef: "ref-overlong",
        name: "H".repeat(161),
        city: "makkah",
        stars: 4,
        distanceMeters: 400,
        isShuttle: false,
        road: null,
      }).success,
    ).toBe(false);
  });
});
