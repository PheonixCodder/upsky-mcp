import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseHotelRatesHtml } from "../../src/site/hotels.js";
import { parsePackagesHtml } from "../../src/site/packages.js";
import {
  parseCompactViewTicketsHtml,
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

// covers: Spec 0003 AC-1 & Spec 0004 AC-1, AC-2
describe("Empirical UpSky HTML parsers (Full Umrah Packages & Group Tickets v2)", () => {
  it("extracts both Non-Commission and Commission cards, flight legs, hotel pairs, and 0-tier room rates", () => {
    const cards = parsePackagesHtml(packagesHtml);
    expect(cards).toHaveLength(3);

    const card1 = cards[0]!;
    expect(card1.packageId).toBe("683");
    expect(card1.packageCode).toBe("UPV683");
    expect(card1.tab).toBe("non_commission");
    expect(card1.sector).toBe("LHE-JED-LHE");
    expect(card1.departureDate).toBe("2026-12-02");
    expect(card1.returnDate).toBe("2026-12-22");
    expect(card1.outboundLeg?.flightNumber).toBe("PA 472");
    expect(card1.returnLeg?.baggageKg).toBe(30);
    expect(card1.hotelOptions).toHaveLength(2);
    expect(card1.hotelOptions[0]?.makkahDistanceM).toBe(550);
    expect(card1.hotelOptions[0]?.madinahDistanceM).toBe(200);
    expect(card1.hotelOptions[0]?.basePricesPkr.double).toBe(0);

    const card2 = cards[1]!;
    expect(card2.packageId).toBe("612");
    expect(card2.tab).toBe("commission");
    expect(card2.returnLeg?.baggageKg).toBe(46);
    expect(card2.hotelOptions[0]?.makkahShuttle).toBe(true);
    expect(card2.hotelOptions[1]?.makkahShuttle).toBe(false);
  });

  it("extracts round-trip Umrah and one-way UAE group tickets with infant fares and live remaining seats", () => {
    const tickets = parseTicketsHtml(ticketsHtml, "all", {
      todayPkt: "2026-12-01",
    });
    expect(tickets).toHaveLength(4);

    const svFirst = tickets[0]!;
    expect(svFirst.groupId).toBe("3640");
    expect(svFirst.agCode).toBe("AG#3640");
    expect(svFirst.outboundDate).toBe("2026-12-03");
    expect(svFirst.returnDate).toBe("2026-12-23");
    expect(svFirst.tripDays).toBe(21);
    expect(svFirst.adultFarePkr).toBe(185_000);
    expect(svFirst.infantFarePkr).toBe(35_000);
    expect(svFirst.seatsAvailable).toBe(1);
    expect(svFirst.returnBaggageKg).toBe(46);

    const oneWay = tickets[3]!;
    expect(oneWay.groupId).toBe("3805");
    expect(oneWay.isRoundTrip).toBe(false);
    expect(oneWay.returnDate).toBeNull();
    expect(oneWay.adultFarePkr).toBe(68_500);

    // Search for family of 2 adults + 1 child + 1 infant requiring >= 3 seats on LHE-JED-LHE
    const filtered = searchGroupTickets(
      tickets,
      {
        sector: "LHE-JED-LHE",
        pax: { adults: 2, children: 1, infants: 1 },
        markup: { type: "fixed_pkr", value: 3_000 },
      },
      { todayPkt: "2026-12-01" },
    );
    // AG#3640 has only 1 seat available, so only AG#3641 (14 seats) matches!
    expect(filtered.matchedCount).toBe(1);
    expect(filtered.results[0]?.groupId).toBe("3641");
    expect(filtered.results[0]?.adultRetailPkr).toBe(185_000);
    expect(filtered.results[0]?.familyRetailTotalPkr).toBe(
      3 * 185_000 + 35_000,
    );
  });

  it("parses compact_view.php fallback table rows (including .callnow) and hotel-rates directory pages", () => {
    const compactHtml = `
      <table class="table">
        <tbody>
          <tr data-depdate="15 Dec 2026">
            <td data-title="Date">15 - 12 - 2026<br>29 - 12 - 2026</td>
            <td data-title="Flight No">SV 739<br>SV 734</td>
            <td data-title="Time">09:00 - 13:00<br>16:00 - 22:30</td>
            <td data-title="Bag">23 KG<br>46 KG</td>
            <td data-title="Meal">YES</td>
            <td data-title="Fare">PKR 179,000</td>
            <td><button class="callnow" data-tour_id="9912" data-adult_pkr="179000" data-currency="PKR" data-group_name="saudi arabian airlines-LHE-JED-LHE" data-group_cat="UMRAH GROUP" data-airline="saudi arabian airlines">Call Now</button></td>
          </tr>
        </tbody>
      </table>
    `;
    const compactRows = parseCompactViewTicketsHtml(compactHtml, {
      todayPkt: "2026-12-01",
    });
    expect(compactRows).toHaveLength(1);
    expect(compactRows[0]).toMatchObject({
      groupId: "9912",
      bookingStatus: "call_now",
      sector: "LHE-JED-LHE",
      isRoundTrip: true,
      adultFarePkr: 179_000,
      seatsAvailable: 0,
    });

    const hotelRatesHtml = `
      <table>
        <tr><th>Hotel Name</th><th>Distance</th><th>Sharing Rate</th></tr>
        <tr><td>Voco Makkah 5* (Shuttle)</td><td>1500m Ibrahim Al Khalil</td><td>PKR 6,500</td></tr>
      </table>
    `;
    const hotels = parseHotelRatesHtml(hotelRatesHtml, "makkah");
    expect(hotels).toHaveLength(1);
    expect(hotels[0]).toMatchObject({
      vendorHotelRef: "upsky-hotel:makkah:voco-makkah",
      name: "Voco Makkah",
      city: "makkah",
      stars: 5,
      distanceMeters: 1500,
      isShuttle: true,
      road: "Ibrahim Al Khalil Road",
      sharingNetNightlyPkr: 6_500,
    });
  });
});
