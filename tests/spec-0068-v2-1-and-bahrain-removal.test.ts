import { describe, expect, it } from "vitest";
import { z } from "zod";
import { shapes } from "../src/core.js";
import {
  AlRamlahVendorSyncPayloadV2_1Schema,
  buildAlRamlahVendorSyncV2_1,
} from "../src/formatters/alramlah-studio.js";

describe("Spec 0068 AC-6 — upsky-mcp v2.1 Contract & Dead Bahrain Tab Removal", () => {
  it("rejects dead 'bahrain' and 'bahrain_one_way' tabs while allowing valid upstream tabs", () => {
    const schema = z.object(shapes.exportAlramlah);
    for (const dead of ["bahrain", "bahrain_one_way"]) {
      expect(schema.safeParse({ tab: dead }).success).toBe(false);
      expect(schema.safeParse({ ticketCategory: dead }).success).toBe(false);
      expect(schema.safeParse({ ticketTab: dead }).success).toBe(false);
    }
    for (const valid of ["umrah", "ksa", "uae", "oman", "uk", "all"]) {
      expect(schema.safeParse({ ticketCategory: valid }).success).toBe(true);
    }
  });

  it("emits al-ramlah-vendor-sync/v2.1 locked to vendor='upsky', images.max(20), stays.max(10), nullable ticket mealIncluded & v2.1 metadata", () => {
    const payload = buildAlRamlahVendorSyncV2_1({
      packages: [],
      tickets: [],
      commissionAppliedPkr: 9_500,
      authHealth: {
        authenticated: true,
        authMode: "cdp_session",
        sessionExpiresAtIso: null,
        requiresOperatorLogin: false,
        cooldownActive: false,
        cooldownUntilIso: null,
        reason: null,
      },
      churnedExternalIds: ["upsky:old-1"],
      failedIds: [],
      quarantinedItems: [],
      reconciliation: {
        scopeComplete: true,
        pagination: {
          page: 1,
          pageSize: 100,
          totalPages: 1,
          paginationReliable: true,
          total: 0,
        },
      },
    });

    expect(payload.schemaVersion).toBe("al-ramlah-vendor-sync/v2.1");
    expect(payload.vendor).toBe("upsky");
    expect(payload.pricingModel).toMatchObject({
      supportsCommissionDeduction: true,
      commissionAppliedPkr: 9_500,
    });
    expect(payload.fulfillmentPolicy).toMatchObject({
      supplierTier: "direct",
      seatFulfillmentMode: "held_allotment",
      bankSettlementReady: true,
    });

    // Rejects wrong vendor slug & legacy v2 schemaVersion
    expect(
      AlRamlahVendorSyncPayloadV2_1Schema.safeParse({ ...payload, vendor: "tfctours" })
        .success,
    ).toBe(false);
    expect(
      AlRamlahVendorSyncPayloadV2_1Schema.safeParse({
        ...payload,
        schemaVersion: "al-ramlah-vendor-sync/v2",
      }).success,
    ).toBe(false);

    // Enforces images.max(20)
    expect(
      AlRamlahVendorSyncPayloadV2_1Schema.safeParse({
        ...payload,
        calculatorCatalog: {
          hotels: [
            {
              vendorHotelRef: "upsky-hotel:makkah:cap",
              name: "Cap Hotel",
              city: "makkah",
              stars: 4,
              distanceMeters: 400,
              isShuttle: false,
              road: null,
              images: Array.from({ length: 21 }, (_, i) => `https://cdn.example.com/${i}.jpg`),
            },
          ],
        },
      }).success,
    ).toBe(false);

    // Accepts tri-state mealIncluded: null on tickets
    expect(
      AlRamlahVendorSyncPayloadV2_1Schema.safeParse({
        ...payload,
        tickets: [
          {
            vendorExternalRef: "upsky-tix:null-meal",
            upstreamSource: "umrah",
            category: "umrah",
            isRoundTrip: true,
            originCode: "LHE",
            destinationCode: "JED",
            sector: "LHE-JED-LHE",
            airlineName: "Saudi Arabian Airlines",
            airlineIataCode: "SV",
            outboundFlightNumber: "SV 735",
            outboundDate: "2027-01-20",
            outboundTime: "10:00",
            returnFlightNumber: "SV 738",
            returnDate: "2027-02-04",
            returnTime: "17:00",
            baggage: "23 KG / 46 KG",
            mealIncluded: null,
            seatsAvailable: 10,
            trueNetPkr: { adult: 180_000, child: null, infant: 35_000 },
          },
        ],
      }).success,
    ).toBe(true);
  });
});
