import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { shapes } from "../src/core.js";
import { cleanCatalogHotelName } from "../src/domain/normalize.js";
import {
  DEFAULT_UPSKY_INFANT_NET_PKR,
  RoomAllocationItemSchema,
  computeAllRoomTiersPricing,
  computeInfantRetailPricePkr,
  computeMixedRoomAllocationPricing,
} from "../src/domain/pricing.js";
import { searchAndRankPackageOptions } from "../src/domain/ranking.js";
import {
  AlRamlahVendorSyncPayloadV2Schema,
  buildAlRamlahVendorSyncV2,
  mapUpskyTicketCategory,
} from "../src/formatters/alramlah-studio.js";
import { parseHotelRatesHtml } from "../src/site/hotels.js";
import { parsePackagesHtml } from "../src/site/packages.js";
import {
  parseCompactViewTicketsHtml,
  parseTicketsHtml,
  searchGroupTickets,
  type GroupTicketRow,
} from "../src/site/tickets.js";

function makePackageCardHtml(options: {
  id?: string;
  comType?: "0" | "1";
  airline?: string;
  sector?: string;
  transport?: string;
  flightNumber?: string;
  makkahCellHtml?: string;
  madinahCellHtml?: string;
}): string {
  const id = options.id ?? "813";
  const comType = options.comType ?? "0";
  const airline = options.airline ?? "saudi arabian airlines";
  const sector = options.sector ?? "lhe-jed-lhe";
  const transport = options.transport ?? "";
  const flightNumber = options.flightNumber ?? "SV 735";
  const makkahCellHtml =
    options.makkahCellHtml ??
    `<div class="api-hotel-name">Mather Al Jewar (550m) or similar</div>
     <div class="api-hotel-meta">550 m from Haram • 7 Nights</div>`;
  const madinahCellHtml =
    options.madinahCellHtml ??
    `<div class="api-hotel-name">Rou Taiba (200m) or similar</div>
     <div class="api-hotel-meta">200 m from Haram • 7 Nights</div>`;

  return `
    <div id="packagesList">
      <div class="pkg api-flight-card" data-comtype="${comType}" data-duration="15" data-airline="${airline}" data-sector="${sector}" data-date="2026-12-28" data-minprice="250000" data-seats="12" data-transport="${transport}">
        <div class="api-flight-panel">
          <div class="api-route-row">
            <div class="api-route-end departure">
              <div class="api-city-pill">Lahore</div>
              <span class="api-route-airport">Mon, 28 Dec 2026</span>
              <span class="api-route-time">11:25 AM</span>
            </div>
            <div class="api-leg-mid">
              <div class="api-leg-flight leg-departure">${flightNumber}</div>
              <div class="api-leg-info"><span>23 KG</span><span>Meal Included</span></div>
            </div>
            <div class="api-route-end arrival">
              <div class="api-city-pill">Jeddah</div>
              <span class="api-route-airport">Mon, 28 Dec 2026</span>
              <span class="api-route-time">03:05 PM</span>
            </div>
          </div>
          <div class="api-route-row">
            <div class="api-route-end departure">
              <div class="api-city-pill">Jeddah</div>
              <span class="api-route-airport">Mon, 11 Jan 2027</span>
              <span class="api-route-time">05:15 PM</span>
            </div>
            <div class="api-leg-mid">
              <div class="api-leg-flight leg-arrival">SV 738</div>
              <div class="api-leg-info"><span>46 KG</span><span>Meal Included</span></div>
            </div>
            <div class="api-route-end arrival">
              <div class="api-city-pill">Lahore</div>
              <span class="api-route-airport">Mon, 11 Jan 2027</span>
              <span class="api-route-time">11:55 PM</span>
            </div>
          </div>
        </div>
        <button type="button" class="api-poster-btn" onclick="openPoster(${id})">Make Poster</button>
        <div class="api-detail-tbody">
          <div class="api-detail-tr">
            <div class="api-detail-cell" data-label="Package"><span class="api-pkg-badge">UPV${id}</span></div>
            <div class="api-detail-cell" data-label="Makkah Hotel">${makkahCellHtml}</div>
            <div class="api-detail-cell" data-label="Madinah Hotel">${madinahCellHtml}</div>
            <div class="api-detail-cell" data-label="Sharing" data-base-price="250000" onclick="selectPackageWithMarkup('${id}','101','shared',this,'1')">250,000</div>
            <div class="api-detail-cell" data-label="Quad" data-base-price="260000" onclick="selectPackageWithMarkup('${id}','101','quad',this,'1')">260,000</div>
            <div class="api-detail-cell" data-label="Triple" data-base-price="280000" onclick="selectPackageWithMarkup('${id}','101','triple',this,'1')">280,000</div>
            <div class="api-detail-cell" data-label="Double" data-base-price="320000" onclick="selectPackageWithMarkup('${id}','101','double',this,'1')">320,000</div>
          </div>
        </div>
      </div>
    </div>
  `;
}

// covers: Spec 0064 AC-2 (MCP-01, MCP-02, MCP-04, MCP-10, MCP-15)
describe("Spec 0064 AC-2 UpSky MCP v2 data-integrity & contract unification", () => {
  it("MCP-01: defaults includesTransport to true on package2 with_flight cards unless explicitly negated", () => {
    const emptyAttrCards = parsePackagesHtml(
      makePackageCardHtml({ id: "701", transport: "" }),
    );
    expect(emptyAttrCards[0]?.includesTransport).toBe(true);
    const emptyAttrRanked = searchAndRankPackageOptions(emptyAttrCards, {
      limit: 0,
    });
    const emptyAttrPayload = buildAlRamlahVendorSyncV2({
      packages: emptyAttrRanked.results,
      exportedAtIso: "2026-12-21T12:00:00.000Z",
    });
    expect(emptyAttrPayload.packages[0]?.includesTransport).toBe(true);

    for (const neg of [
      "no",
      "None",
      "N/A",
      "nil",
      "without transport",
      "Not Included",
    ]) {
      const negCards = parsePackagesHtml(
        makePackageCardHtml({ id: "702", transport: neg }),
      );
      expect(negCards[0]?.includesTransport).toBe(false);
      const negPayload = buildAlRamlahVendorSyncV2({
        packages: searchAndRankPackageOptions(negCards, { limit: 0 }).results,
        exportedAtIso: "2026-12-21T12:00:00.000Z",
      });
      expect(negPayload.packages[0]?.includesTransport).toBe(false);
    }

    const landOnlyRanked = emptyAttrRanked.results.map((opt) => ({
      ...opt,
      sector: "",
      outboundLeg: null,
      returnLeg: null,
      transportRoute: null,
      includesTransport: undefined,
    }));
    const landOnlyPayload = buildAlRamlahVendorSyncV2({
      packages: landOnlyRanked,
      exportedAtIso: "2026-12-21T12:00:00.000Z",
    });
    expect(landOnlyPayload.packages[0]?.packageMode).toBe("land_only");
    expect(landOnlyPayload.packages[0]?.includesTransport).toBe(false);
    expect(landOnlyPayload.packages[0]?.trueNetPkr.infant).toBeNull();
  });

  it("MCP-02: exposes PKR 72,000 default infant net, supports override/disable, and unifies infant markup math", () => {
    expect(DEFAULT_UPSKY_INFANT_NET_PKR).toBe(72_000);

    const cards = parsePackagesHtml(makePackageCardHtml({ id: "710" }));
    const ranked = searchAndRankPackageOptions(cards, { limit: 0 }).results;

    const defaultPayload = buildAlRamlahVendorSyncV2({
      packages: ranked,
      groupByFlightMatrix: true,
      exportedAtIso: "2026-12-21T12:00:00.000Z",
    });
    expect(defaultPayload.packages[0]?.trueNetPkr.infant).toBe(72_000);
    expect(
      defaultPayload.packages[0]?.hotelOptions?.[0]?.trueNetPkr.infant,
    ).toBe(72_000);

    const overridePayload = buildAlRamlahVendorSyncV2({
      packages: ranked,
      infantBaseNetPkr: 76_500,
      exportedAtIso: "2026-12-21T12:00:00.000Z",
    });
    expect(overridePayload.packages[0]?.trueNetPkr.infant).toBe(76_500);

    const disabledNullPayload = buildAlRamlahVendorSyncV2({
      packages: ranked,
      infantBaseNetPkr: null,
      exportedAtIso: "2026-12-21T12:00:00.000Z",
    });
    expect(disabledNullPayload.packages[0]?.trueNetPkr.infant).toBeNull();

    const disabledZeroPayload = buildAlRamlahVendorSyncV2({
      packages: ranked,
      infantBaseNetPkr: 0,
      exportedAtIso: "2026-12-21T12:00:00.000Z",
    });
    expect(disabledZeroPayload.packages[0]?.trueNetPkr.infant).toBeNull();

    // Unified infant markup math: zero markup -> +0 (no phantom floor)
    expect(
      computeInfantRetailPricePkr(72_000, { type: "none", value: 0 }),
    ).toEqual({ retailInfantPkr: 72_000, markupPerInfantPkr: 0 });
    expect(
      computeInfantRetailPricePkr(72_000, { type: "fixed_pkr", value: 0 }),
    ).toEqual({ retailInfantPkr: 72_000, markupPerInfantPkr: 0 });
    expect(
      computeInfantRetailPricePkr(72_000, { type: "percent", value: 0 }),
    ).toEqual({ retailInfantPkr: 72_000, markupPerInfantPkr: 0 });

    // Positive percent markup uses max(2500, round(net * pct / 100))
    expect(
      computeInfantRetailPricePkr(72_000, { type: "percent", value: 2 }),
    ).toEqual({ retailInfantPkr: 74_500, markupPerInfantPkr: 2_500 });
    expect(
      computeInfantRetailPricePkr(72_000, { type: "percent", value: 5 }),
    ).toEqual({ retailInfantPkr: 75_600, markupPerInfantPkr: 3_600 });

    // Positive flat markup uses max(2500, round(flat * 0.25))
    expect(
      computeInfantRetailPricePkr(72_000, { type: "fixed_pkr", value: 6_000 }),
    ).toEqual({ retailInfantPkr: 74_500, markupPerInfantPkr: 2_500 });
    expect(
      computeInfantRetailPricePkr(72_000, { type: "fixed_pkr", value: 20_000 }),
    ).toEqual({ retailInfantPkr: 77_000, markupPerInfantPkr: 5_000 });

    // Explicit infantMarkupPkr override & null/0 net guard
    expect(
      computeInfantRetailPricePkr(
        72_000,
        { type: "fixed_pkr", value: 20_000 },
        3_200,
      ),
    ).toEqual({ retailInfantPkr: 75_200, markupPerInfantPkr: 3_200 });
    expect(
      computeInfantRetailPricePkr(0, { type: "percent", value: 10 }),
    ).toEqual({ retailInfantPkr: null, markupPerInfantPkr: 0 });
    expect(
      computeInfantRetailPricePkr(null, { type: "fixed_pkr", value: 20_000 }),
    ).toEqual({ retailInfantPkr: null, markupPerInfantPkr: 0 });
  });

  it("MCP-04: filters expired V2 tickets (fixid=3769 on 2026-12-18 < todayPKT 2026-12-21) across parsers, search, and sync export", () => {
    const html = `
      <div id="groups-data">
        <div class="groups-container" data-airline="saudi arabian airlines" data-sector="LHE-JED-LHE">
          <h5>LAHORE JEDDAH LAHORE</h5>
          <table>
            <tr class="single-group" data-depdate="18 Dec 2026">
              <td data-title="Date">18 - 12 - 2026<br>02 - 01 - 2027</td>
              <td data-title="Flight No">SV 739<br>SV 734</td>
              <td data-title="Time">01:35 - 05:15<br>03:05 - 09:45</td>
              <td data-title="Bag">23 KG<br>46 KG</td>
              <td data-title="Meal">YES</td>
              <td data-title="Fare">PKR 180,000</td>
              <td><button class="booknow" data-tour_id="3769" data-fixid="3769" data-adult_pkr="180000" data-currency="PKR" data-ava_seats="8">Book Now</button></td>
            </tr>
            <tr class="single-group" data-depdate="21 Dec 2026">
              <td data-title="Date">21 - 12 - 2026<br>05 - 01 - 2027</td>
              <td data-title="Flight No">SV 735<br>SV 738</td>
              <td data-title="Time">11:25 - 15:05<br>17:15 - 23:55</td>
              <td data-title="Bag">23 KG<br>46 KG</td>
              <td data-title="Meal">YES</td>
              <td data-title="Fare">PKR 182,000</td>
              <td><button class="booknow" data-tour_id="3770" data-fixid="3770" data-adult_pkr="182000" data-currency="PKR" data-ava_seats="10">Book Now</button></td>
            </tr>
            <tr class="single-group" data-depdate="22 Dec 2026">
              <td data-title="Date">22 - 12 - 2026<br>06 - 01 - 2027</td>
              <td data-title="Flight No">SV 735<br>SV 738</td>
              <td data-title="Time">11:25 - 15:05<br>17:15 - 23:55</td>
              <td data-title="Bag">23 KG<br>46 KG</td>
              <td data-title="Meal">YES</td>
              <td data-title="Fare">PKR 184,000</td>
              <td><button class="booknow" data-tour_id="3771" data-fixid="3771" data-adult_pkr="184000" data-currency="PKR" data-ava_seats="12">Book Now</button></td>
            </tr>
          </table>
        </div>
      </div>
    `;

    const parsed = parseTicketsHtml(html, "umrah", { todayPkt: "2026-12-21" });
    expect(parsed.map((t) => t.groupId)).toEqual(["3770", "3771"]);

    const compactFallbackHtml = `
      <table>
        <tr data-depdate="18 Dec 2026">
          <td data-title="Date">18 - 12 - 2026</td>
          <td data-title="Flight No">PA 410</td>
          <td data-title="Time">09:00 - 11:00</td>
          <td data-title="Bag">30 KG</td>
          <td data-title="Meal">YES</td>
          <td data-title="Fare">PKR 68,500</td>
          <td><button class="booknow" data-tour_id="3769" data-group_name="airblue-LHE-DXB" data-ava_seats="5">Book Now</button></td>
        </tr>
        <tr data-depdate="22 Dec 2026">
          <td data-title="Date">22 - 12 - 2026</td>
          <td data-title="Flight No">PA 410</td>
          <td data-title="Time">09:00 - 11:00</td>
          <td data-title="Bag">30 KG</td>
          <td data-title="Meal">YES</td>
          <td data-title="Fare">PKR 68,500</td>
          <td><button class="booknow" data-tour_id="3772" data-group_name="airblue-LHE-DXB" data-ava_seats="5">Book Now</button></td>
        </tr>
      </table>
    `;
    const compactRows = parseCompactViewTicketsHtml(compactFallbackHtml, {
      todayPkt: "2026-12-21",
    });
    expect(compactRows.map((t) => t.groupId)).toEqual(["3772"]);

    const allIncludingExpired: GroupTicketRow[] = parseTicketsHtml(
      html,
      "umrah",
      { todayPkt: "2026-12-01" },
    );
    expect(allIncludingExpired).toHaveLength(3);

    const searched = searchGroupTickets(
      allIncludingExpired,
      { limit: 0 },
      { todayPkt: "2026-12-21" },
    );
    expect(searched.results.map((t) => t.groupId)).toEqual(["3770", "3771"]);

    const v2 = buildAlRamlahVendorSyncV2({
      tickets: allIncludingExpired,
      todayPkt: "2026-12-21",
      exportedAtIso: "2026-12-21T12:00:00.000Z",
    });
    expect(v2.tickets.map((t) => t.vendorExternalRef)).toEqual([
      "upsky-tix:3770",
      "upsky-tix:3771",
    ]);
  });

  it("MCP-10: parses 3-leg MAK->MAD->MAK split stays into ordered stays[] and strips mid-string ' n' & ' x ' separators", () => {
    expect(cleanCatalogHotelName("Hotel A n + Hotel B n")).toEqual({
      cleanName: "Hotel A + Hotel B",
      orSimilar: false,
      isBlank: false,
    });
    expect(cleanCatalogHotelName("Hotel A n x Hotel B n")).toEqual({
      cleanName: "Hotel A + Hotel B",
      orSimilar: false,
      isBlank: false,
    });
    expect(cleanCatalogHotelName("Hotel A n (550m) + Hotel B n (350m)")).toEqual({
      cleanName: "Hotel A + Hotel B",
      orSimilar: false,
      isBlank: false,
    });
    expect(cleanCatalogHotelName("Hotel A n + Hotel A n")).toEqual({
      cleanName: "Hotel A",
      orSimilar: false,
      isBlank: false,
    });

    const splitStayHtml = makePackageCardHtml({
      id: "820",
      makkahCellHtml: `
        <div class="api-hotel-name">Mather Al Jewar n (550m) or similar</div>
        <div class="api-hotel-meta">550 m from Haram • 4 Nights</div>
        <div class="api-hotel-name">Blora Moazan n 4* (350m)</div>
        <div class="api-hotel-meta">350 m from Haram • 3 Nights</div>
      `,
      madinahCellHtml: `
        <div class="api-hotel-name">Emaar Taiba (150m)</div>
        <div class="api-hotel-meta">150 m from Nabawi • 7 Nights</div>
      `,
    });

    const cards = parsePackagesHtml(splitStayHtml);
    const opt = cards[0]!.hotelOptions[0]!;
    expect(opt.makkahHotel).toBe("Mather Al Jewar + Blora Moazan");
    expect(opt.makkahNights).toBe(7);
    expect(opt.madinahNights).toBe(7);
    expect(opt.totalHotelNights).toBe(14);
    expect(opt.stays).toEqual([
      {
        leg: 1,
        city: "makkah",
        hotelName: "Mather Al Jewar",
        stars: null,
        distanceMeters: 550,
        isShuttle: false,
        orSimilar: true,
        nights: 4,
      },
      {
        leg: 2,
        city: "madinah",
        hotelName: "Emaar Taiba",
        stars: null,
        distanceMeters: 150,
        isShuttle: false,
        nights: 7,
      },
      {
        leg: 3,
        city: "makkah",
        hotelName: "Blora Moazan",
        stars: 4,
        distanceMeters: 350,
        isShuttle: false,
        nights: 3,
      },
    ]);

    const ranked = searchAndRankPackageOptions(cards, { limit: 0 }).results;
    const payload = buildAlRamlahVendorSyncV2({
      packages: ranked,
      sourcePackages: cards,
      groupByFlightMatrix: true,
      includeCalculatorCatalog: true,
      exportedAtIso: "2026-12-21T12:00:00.000Z",
    });

    expect(payload.packages[0]?.stays).toHaveLength(3);
    expect(payload.packages[0]?.hotelOptions?.[0]?.stays).toHaveLength(3);
    const catalogNames =
      payload.calculatorCatalog?.hotels?.map((h) => h.name) ?? [];
    expect(catalogNames).toContain("Mather Al Jewar");
    expect(catalogNames).toContain("Blora Moazan");
    expect(catalogNames).toContain("Emaar Taiba");
  });

  it("UPV813, bahrain_one_way removal, QA hotel filter, whole-room multiples, SIGINT/SIGTERM cleanup & v2 schema parity", () => {
    // 1. UPV813 blank data-airline="" fallback from outboundLeg.flightNumber
    const blankAirlineCards = parsePackagesHtml(
      makePackageCardHtml({ id: "813", airline: "", flightNumber: "SV 735" }),
    );
    expect(blankAirlineCards[0]?.airline).toBe("Saudi Arabian Airlines");
    const saudiaHits = searchAndRankPackageOptions(blankAirlineCards, {
      airline: "Saudia",
    });
    expect(saudiaHits.matchedCount).toBe(1);

    // 2. Dead bahrain & bahrain_one_way tabs removed from exportAlramlah schema while BAH airport fallback still classifies as gulf_other
    const exportSchema = z.object(shapes.exportAlramlah);
    expect(
      exportSchema.safeParse({ ticketCategory: "bahrain_one_way" }).success,
    ).toBe(false);
    expect(
      exportSchema.safeParse({ ticketTab: "bahrain_one_way" }).success,
    ).toBe(false);
    expect(
      exportSchema.safeParse({ tab: "bahrain_one_way" }).success,
    ).toBe(false);
    expect(exportSchema.safeParse({ ticketCategory: "bahrain" }).success).toBe(
      false,
    );
    expect(exportSchema.safeParse({ ticketTab: "bahrain" }).success).toBe(false);
    expect(exportSchema.safeParse({ tab: "bahrain" }).success).toBe(false);
    const dummyTicket: GroupTicketRow = {
      groupId: "99",
      agCode: "AG#99",
      bookingStatus: "bookable",
      currency: "PKR",
      category: "all",
      groupCategoryLabel: "BAHRAIN ONE WAY",
      airline: "gulf air",
      sector: "LHE-BAH",
      routeLabel: "LHE-BAH",
      isRoundTrip: false,
      outboundDate: "2026-12-28",
      departureDayOfWeek: "mon",
      outboundTimeWindow: "morning",
      returnTimeWindow: null,
      returnDate: null,
      tripDays: null,
      outboundFlight: "GF 765",
      returnFlight: null,
      outboundTime: "09:00 - 11:00",
      returnTime: null,
      outboundBaggageKg: 30,
      returnBaggageKg: null,
      mealIncluded: true,
      isDirect: true,
      adultFarePkr: 74_000,
      childFarePkr: 74_000,
      infantFarePkr: 15_000,
      seatsAvailable: 10,
      totalSeats: 20,
    };
    expect(
      mapUpskyTicketCategory(
        { ...dummyTicket, tabCategory: "all" },
        "LHE",
        "BAH",
      ),
    ).toBe("gulf_other");

    // 3. QA junk hotel filter
    const junkAndValidHotelsHtml = `
      <table>
        <tr><th>Hotel Name</th><th>Distance</th><th>Sharing Rate</th></tr>
        <tr><td>ABC HOTEL</td><td>300m</td><td>PKR 5,000</td></tr>
        <tr><td>XYZ Tower</td><td>400m</td><td>PKR 5,500</td></tr>
        <tr><td>Makkah Testing Hotel</td><td>500m</td><td>PKR 6,000</td></tr>
        <tr><td>Abraj Al Bait</td><td>100m</td><td>PKR 22,000</td></tr>
      </table>
    `;
    const hotels = parseHotelRatesHtml(junkAndValidHotelsHtml, "makkah");
    expect(hotels.map((h) => h.name)).toEqual(["Abraj Al Bait"]);

    // 4. Whole-room multiples guard
    expect(
      RoomAllocationItemSchema.safeParse({ tier: "sharing", beds: 1 }).success,
    ).toBe(true);
    expect(
      RoomAllocationItemSchema.safeParse({ tier: "double", beds: 2 }).success,
    ).toBe(true);
    expect(
      RoomAllocationItemSchema.safeParse({ tier: "triple", beds: 3 }).success,
    ).toBe(true);
    expect(
      RoomAllocationItemSchema.safeParse({ tier: "quad", beds: 4 }).success,
    ).toBe(true);
    expect(
      RoomAllocationItemSchema.safeParse({ tier: "quint", beds: 5 }).success,
    ).toBe(true);
    expect(
      RoomAllocationItemSchema.safeParse({ tier: "double", beds: 1 }).success,
    ).toBe(false);
    expect(
      RoomAllocationItemSchema.safeParse({ tier: "triple", beds: 2 }).success,
    ).toBe(false);
    expect(
      RoomAllocationItemSchema.safeParse({ tier: "quad", beds: 3 }).success,
    ).toBe(false);
    expect(
      RoomAllocationItemSchema.safeParse({ tier: "quint", beds: 4 }).success,
    ).toBe(false);

    const allRoomPricing = computeAllRoomTiersPricing({
      basePrices: {
        sharing: 240_000,
        quint: 250_000,
        quad: 260_000,
        triple: 280_000,
        double: 320_000,
      },
      tab: "non_commission",
    });
    expect(() =>
      computeMixedRoomAllocationPricing({
        allRoomPricing,
        allocations: [{ tier: "double", beds: 1 }],
      }),
    ).toThrow(/multiple of 2/i);
    expect(() =>
      computeMixedRoomAllocationPricing({
        allRoomPricing,
        allocations: [{ tier: "triple", beds: 4 }],
      }),
    ).toThrow(/multiple of 3/i);
    expect(() =>
      computeMixedRoomAllocationPricing({
        allRoomPricing,
        allocations: [{ tier: "quad", beds: 2 }],
      }),
    ).toThrow(/multiple of 4/i);

    // 5. SIGINT/SIGTERM cleanup wired in src/index.ts
    const indexSource = readFileSync(
      resolve(process.cwd(), "src/index.ts"),
      "utf8",
    );
    expect(indexSource).toMatch(/process\.once\(\s*["']SIGINT["']/);
    expect(indexSource).toMatch(/process\.once\(\s*["']SIGTERM["']/);
    expect(indexSource).toMatch(/coordinator\s*\.\s*close\(\)/);

    // 6. Local v2 schema parity (all new optional fields + strict airlineIataCode 2-3 chars)
    const commCards = parsePackagesHtml(
      makePackageCardHtml({ id: "880", comType: "1" }),
    );
    const commRanked = searchAndRankPackageOptions(commCards, { limit: 0 }).results;
    const commPayload = buildAlRamlahVendorSyncV2({
      packages: commRanked,
      reconciliation: {
        activePackageRefs: ["upsky:pkg:880"],
        scopeComplete: true,
        reconcileWithFlight: true,
      },
      exportedAtIso: "2026-12-21T12:00:00.000Z",
    });
    expect(commPayload.portalMeta?.priceBasis).toBe("commission_gross");

    const enrichedPayload = {
      ...commPayload,
      packages: commPayload.packages.map((p) => ({
        ...p,
        outboundFlight: p.outboundFlight
          ? { ...p.outboundFlight, arrivesNextDay: true }
          : null,
        returnFlight: p.returnFlight
          ? { ...p.returnFlight, arrivesNextDay: false }
          : null,
        giftedInclusions: ["Complimentary Makkah Ziyarat"],
        makkahHotel: {
          ...p.makkahHotel,
          googleMapsUrl: "https://maps.google.com/?q=21.4225,39.8262",
          latitude: 21.4225,
          longitude: 39.8262,
          vendorHotelRef: "upsky-hotel:makkah:mather-al-jewar",
        },
      })),
      calculatorCatalog: {
        hotels: [
          {
            vendorHotelRef: "upsky-hotel:makkah:mather-al-jewar",
            name: "Mather Al Jewar",
            city: "makkah" as const,
            stars: 3,
            distanceMeters: 550,
            isShuttle: false,
            road: null,
            googleMapsUrl: "https://maps.google.com/?q=21.4225,39.8262",
            latitude: 21.4225,
            longitude: 39.8262,
            images: ["https://cdn.example.com/mather.jpg"],
          },
        ],
      },
    };
    expect(
      AlRamlahVendorSyncPayloadV2Schema.safeParse(enrichedPayload).success,
    ).toBe(true);

    // Reject 4-char airlineIataCode and >160-char hotel name
    const badAirlinePayload = {
      ...enrichedPayload,
      packages: enrichedPayload.packages.map((p) => ({
        ...p,
        airlineIataCode: "SVXX",
      })),
    };
    expect(
      AlRamlahVendorSyncPayloadV2Schema.safeParse(badAirlinePayload).success,
    ).toBe(false);
    const badHotelPayload = {
      ...enrichedPayload,
      packages: enrichedPayload.packages.map((p) => ({
        ...p,
        makkahHotel: { ...p.makkahHotel, name: "A".repeat(161) },
      })),
    };
    expect(
      AlRamlahVendorSyncPayloadV2Schema.safeParse(badHotelPayload).success,
    ).toBe(false);
  });
});
