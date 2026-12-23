import { z } from "zod";
import { loadAlRamlahSyncConfig } from "../auth-vault.js";
import {
  resolveAirlineMetadata,
  resolveAirportIata,
} from "../domain/aliases.js";
import {
  cleanCatalogHotelName,
  isBlankHotelName,
  isValidIsoCalendarDate,
  normalizeTo24hTime,
  resolveReturnDateWithRollover,
} from "../domain/normalize.js";
import {
  DEFAULT_UPSKY_INFANT_NET_PKR,
  type RoomTier,
} from "../domain/pricing.js";
import type { RankedPackageOption } from "../domain/ranking.js";
import { logger, redactSecrets } from "../logger.js";
import { formatPktTimestamp, getTodayPktIsoDate } from "../platform.js";
import {
  TRANSPORT_NEGATION_RE,
  type HotelStaySegment,
  type UmrahPackageCard,
} from "../site/packages.js";
import type { GroupTicketRow } from "../site/tickets.js";

export { DEFAULT_UPSKY_INFANT_NET_PKR };

export interface AlRamlahStudioPackageRecord {
  slug: string;
  title: string;
  durationDays: number;
  airline: string;
  sector: string;
  departureDate: string;
  returnDate: string | null;
  seatsAvailable: number;
  flights: {
    outbound: RankedPackageOption["outboundLeg"];
    return: RankedPackageOption["returnLeg"];
  };
  hotels: {
    makkah: {
      name: string;
      distanceFromHaramM: number | null;
      nights: number | null;
      shuttle: boolean;
    };
    madinah: {
      name: string;
      distanceFromNabawiM: number | null;
      nights: number | null;
      shuttle: boolean;
    };
  };
  retailPricingPkr: {
    sharing: number | "On Request";
    quint: number | "On Request";
    quad: number | "On Request";
    triple: number | "On Request";
    double: number | "On Request";
  };
  inclusions: string[];
}

export interface AlRamlahStudioExport {
  schemaVersion: "al-ramlah-studio/v1";
  exportedAtPkt: string;
  agency: "Al Ramlah Travels";
  count: number;
  packages: AlRamlahStudioPackageRecord[];
}

function tierRetailOrOnRequest(
  opt: RankedPackageOption,
  tier: keyof RankedPackageOption["allRoomPricing"],
): number | "On Request" {
  const p = opt.allRoomPricing[tier];
  if (p.status === "On Request" || p.retailUnitPkr === null) {
    return "On Request";
  }
  return p.retailUnitPkr;
}

/**
 * Exports ranked UpSky package options into legacy `al-ramlah-studio/v1` JSON (Spec 0005 AC-3).
 * Excludes wholesale net, commissions, and UpSky supplier codes by design (CONST-SEC-03).
 */
export function exportForAlRamlahStudio(
  options: RankedPackageOption[],
): AlRamlahStudioExport {
  const packages: AlRamlahStudioPackageRecord[] = options.map((opt, idx) => {
    const cleanAir = opt.airline
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const slug = `umrah-${opt.durationDays}d-${opt.sector.toLowerCase()}-${opt.departureDate}-${cleanAir}-${idx + 1}`;

    return {
      slug,
      title: `${opt.durationDays} Days Umrah Package (${opt.sector})`,
      durationDays: opt.durationDays,
      airline: opt.airline,
      sector: opt.sector,
      departureDate: opt.departureDate,
      returnDate: opt.returnDate,
      seatsAvailable: opt.seatsAvailable,
      flights: {
        outbound: opt.outboundLeg,
        return: opt.returnLeg,
      },
      hotels: {
        makkah: {
          name: opt.makkahHotel,
          distanceFromHaramM: opt.makkahDistanceM,
          nights: opt.makkahNights,
          shuttle: opt.makkahShuttle,
        },
        madinah: {
          name: opt.madinahHotel,
          distanceFromNabawiM: opt.madinahDistanceM,
          nights: opt.madinahNights,
          shuttle: opt.madinahShuttle,
        },
      },
      retailPricingPkr: {
        sharing: tierRetailOrOnRequest(opt, "sharing"),
        quint: tierRetailOrOnRequest(opt, "quint"),
        quad: tierRetailOrOnRequest(opt, "quad"),
        triple: tierRetailOrOnRequest(opt, "triple"),
        double: tierRetailOrOnRequest(opt, "double"),
      },
      inclusions: [
        "Umrah Visa",
        "Return Economy Air Ticket",
        "Makkah & Madinah Hotel Accommodation",
        "Ground Transport",
      ],
    };
  });

  return {
    schemaVersion: "al-ramlah-studio/v1",
    exportedAtPkt: formatPktTimestamp(),
    agency: "Al Ramlah Travels",
    count: packages.length,
    packages,
  };
}

// =============================================================================
// Canonical `al-ramlah-vendor-sync/v2.1` Contract & Push Client (Spec 0010, Spec 0068, OD-07)
// =============================================================================

export const ALRAMLAH_VENDOR_SYNC_SCHEMA_VERSION =
  "al-ramlah-vendor-sync/v2.1" as const;

export const ALRAMLAH_VENDOR_SYNC_TICKET_CATEGORIES = [
  "umrah",
  "ksa_one_way",
  "uae_one_way",
  "gulf_other",
  "uk_other",
] as const;

export const PositiveNetOrNullSchema = z.number().positive().nullable();
const NullablePositiveSarSchema = z.number().finite().positive().max(50_000_000).nullable();

const IsoCalendarDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    isValidIsoCalendarDate,
    "Must be a real Gregorian calendar date (YYYY-MM-DD)",
  );

export const MAX_VENDOR_SYNC_HOTEL_NAME_LENGTH = 160;

const NullableAirlineCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .refine(
    (v) => v === null || /^[A-Z0-9]{2,3}$/.test(v),
    "Airline code must be 2–3 alphanumeric IATA/ICAO characters",
  );

const Iata3Schema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, "Must be a 3-letter uppercase IATA airport code");

const HhMmTimeSchema = z
  .string()
  .trim()
  .regex(/^\d{2}:\d{2}$/, "Format: HH:MM");

export const CitySequenceV2_1Schema = z.enum([
  "makkah_madinah",
  "madinah_makkah",
  "makkah_madinah_makkah",
  "madinah_makkah_madinah",
  "makkah_only",
  "madinah_only",
]);

export const AlRamlahVendorSyncAuthHealthV2_1Schema = z.object({
  authenticated: z.boolean(),
  authMode: z.enum([
    "none",
    "session_cookie",
    "bearer_jwt",
    "totp_seed",
    "totp_manual_24h",
    "cdp_session",
  ]),
  sessionExpiresAtIso: z.string().trim().min(1).nullable(),
  requiresOperatorLogin: z.boolean(),
  cooldownActive: z.boolean(),
  cooldownUntilIso: z.string().trim().min(1).nullable(),
  reason: z.string().trim().max(300).nullable(),
});

export const AlRamlahVendorSyncPricingModelV2_1Schema = z.object({
  priceBasis: z.enum(["b2b_net", "commission_gross", "public_retail"]),
  supportsCommissionDeduction: z.boolean(),
  commissionAppliedPkr: z.number().finite().min(0).max(500_000),
  portalMarkupDetectedPkr: z.number().finite().nullable(),
  portalMarkupStrippedPkr: z.number().finite().nullable(),
  preDeductedDiscountPkr: z.number().finite().nullable(),
});

export const AlRamlahVendorSyncFulfillmentPolicyV2_1Schema = z.object({
  supplierTier: z.enum(["direct", "consolidator", "reseller"]),
  seatFulfillmentMode: z.enum(["held_allotment", "prepaid_unheld", "on_request"]),
  holdTtlMinutes: z.number().int().min(0).max(43_200).nullable(),
  bankSettlementReady: z.boolean(),
  warnings: z.array(z.string().trim().min(1).max(300)).max(50),
});

export const AlRamlahVendorSyncDiscountCanaryV2_1Schema = z.object({
  checked: z.boolean(),
  checkedAtIso: z.string().trim().min(1).nullable(),
  discountGroupId: z.string().trim().max(160).nullable(),
  expectedPackageDiscountPkr: z.number().finite().nullable(),
  observedPackageDiscountPkr: z.number().finite().nullable(),
  expectedTicketDiscountPkr: z.number().finite().nullable(),
  observedTicketDiscountPkr: z.number().finite().nullable(),
  observedRoePkrPerSar: z.number().finite().positive().nullable(),
  drifted: z.boolean(),
  note: z.string().trim().max(300).nullable(),
});

export const AlRamlahVendorSyncFlightSegmentV2_1Schema = z.object({
  leg: z.number().int().min(1).max(6),
  carrierIata: NullableAirlineCodeSchema,
  flightNumber: z.string().trim().min(1).max(32),
  originCode: Iata3Schema,
  destinationCode: Iata3Schema,
  departureDate: IsoCalendarDateSchema,
  departureTime: HhMmTimeSchema.nullable(),
  arrivalDate: IsoCalendarDateSchema.nullable(),
  arrivalTime: HhMmTimeSchema.nullable(),
  arrivesNextDay: z.boolean(),
  equipment: z.string().trim().max(64).nullable(),
});

export const AlRamlahVendorSyncRoomOccupancyRulesV2_1Schema = z.object({
  doubleMultiple: z.number().int().min(1).max(10).optional(),
  tripleMultiple: z.number().int().min(1).max(10).optional(),
  quadMultiple: z.number().int().min(1).max(10).optional(),
  quintMultiple: z.number().int().min(1).max(10).optional(),
});

export const AlRamlahVendorSyncQuarantinedItemV2_1Schema = z.object({
  itemKind: z.enum(["umrah_package", "group_ticket", "catalog_rate"]),
  vendorExternalRef: z.string().trim().min(1).max(160),
  reason: z.string().trim().min(1).max(300),
});

export const AlRamlahVendorSyncStayV2Schema = z.object({
  leg: z.number().int().min(1).max(10),
  city: z.enum(["makkah", "madinah"]),
  hotelName: z.string().trim().min(1).max(MAX_VENDOR_SYNC_HOTEL_NAME_LENGTH),
  vendorHotelRef: z.string().trim().max(160).nullable().optional(),
  stars: z.number().finite().min(0).max(7).nullable(),
  distanceMeters: z.number().int().min(0).max(50_000).nullable(),
  isShuttle: z.boolean(),
  orSimilar: z.boolean().optional(),
  nights: z.number().int().min(0).max(90),
  checkInDate: IsoCalendarDateSchema.nullable().optional(),
  checkOutDate: IsoCalendarDateSchema.nullable().optional(),
  mealPlan: z.string().trim().max(64).nullable().optional(),
});

export type AlRamlahVendorSyncStayV2 = z.infer<
  typeof AlRamlahVendorSyncStayV2Schema
>;

export const AlRamlahVendorSyncHotelV2Schema = z.object({
  name: z.string().trim().min(1).max(MAX_VENDOR_SYNC_HOTEL_NAME_LENGTH),
  stars: z.number().finite().min(0).max(7).nullable(),
  distanceMeters: z.number().int().min(0).max(50_000).nullable(),
  isShuttle: z.boolean(),
  road: z.string().trim().max(160).nullable(),
  orSimilar: z.boolean().optional(),
  googleMapsUrl: z.string().trim().max(2048).nullable().optional(),
  latitude: z.number().finite().min(-90).max(90).nullable().optional(),
  longitude: z.number().finite().min(-180).max(180).nullable().optional(),
  vendorHotelRef: z.string().trim().min(1).max(160).optional(),
});

export const AlRamlahVendorSyncHotelOptionV2Schema = z.object({
  optionRef: z.string().trim().min(1).max(160),
  title: z.string().trim().min(1).max(240),
  makkahNights: z.number().int().min(0).max(90),
  madinahNights: z.number().int().min(0).max(90),
  makkahHotel: AlRamlahVendorSyncHotelV2Schema,
  madinahHotel: AlRamlahVendorSyncHotelV2Schema.nullable(),
  stays: z.array(AlRamlahVendorSyncStayV2Schema).max(10).optional(),
  hotelMealPlan: z.string().trim().max(64).nullable().optional(),
  upstreamRefs: z.record(z.string(), z.string()).optional(),
  trueNetPkr: z.object({
    sharing: PositiveNetOrNullSchema,
    quint: PositiveNetOrNullSchema,
    quad: PositiveNetOrNullSchema,
    triple: PositiveNetOrNullSchema,
    double: PositiveNetOrNullSchema,
    childWithoutBed: PositiveNetOrNullSchema,
    infant: PositiveNetOrNullSchema,
  }),
});

export type AlRamlahVendorSyncHotelOptionV2 = z.infer<
  typeof AlRamlahVendorSyncHotelOptionV2Schema
>;

export const AlRamlahVendorSyncCalculatorCatalogHotelV2Schema = z.object({
  vendorHotelRef: z.string().trim().min(1).max(160),
  name: z.string().trim().min(1).max(MAX_VENDOR_SYNC_HOTEL_NAME_LENGTH),
  city: z.enum(["makkah", "madinah"]),
  stars: z.number().finite().min(0).max(7).nullable(),
  distanceMeters: z.number().int().min(0).max(50_000).nullable(),
  isShuttle: z.boolean(),
  orSimilar: z.boolean().optional(),
  road: z.string().trim().max(160).nullable(),
  googleMapsUrl: z.string().trim().max(2048).nullable().optional(),
  latitude: z.number().finite().min(-90).max(90).nullable().optional(),
  longitude: z.number().finite().min(-180).max(180).nullable().optional(),
  images: z.array(z.string().trim().min(1).max(2048)).max(20).optional(),
  sharingNetNightlyPkr: PositiveNetOrNullSchema.optional(),
  privateRoomNetNightlyPkr: PositiveNetOrNullSchema.optional(),
  currency: z.enum(["PKR", "SAR"]).optional(),
  roePkrPerSar: z.number().finite().positive().nullable().optional(),
  validFrom: IsoCalendarDateSchema.nullable().optional(),
  validUntil: IsoCalendarDateSchema.nullable().optional(),
  mealPlan: z.string().trim().max(64).nullable().optional(),
  nightlyRatesSar: z
    .object({
      sharing: NullablePositiveSarSchema.optional(),
      quint: NullablePositiveSarSchema.optional(),
      quad: NullablePositiveSarSchema.optional(),
      triple: NullablePositiveSarSchema.optional(),
      double: NullablePositiveSarSchema.optional(),
      room: NullablePositiveSarSchema.optional(),
      hexa: NullablePositiveSarSchema.optional(),
    })
    .optional(),
});

export type AlRamlahCalculatorCatalogHotelV2 = z.infer<
  typeof AlRamlahVendorSyncCalculatorCatalogHotelV2Schema
>;

export const AlRamlahVendorSyncCalculatorCatalogV2Schema = z.object({
  hotels: z.array(AlRamlahVendorSyncCalculatorCatalogHotelV2Schema).optional(),
  visas: z
    .array(
      z.object({
        vendorVisaRef: z.string().min(1),
        title: z.string().min(1),
        includesTransport: z.boolean(),
        adultNetPkr: z.number().positive(),
        childNetPkr: PositiveNetOrNullSchema,
        infantNetPkr: PositiveNetOrNullSchema,
        currency: z.enum(["PKR", "SAR"]).optional(),
        roePkrPerSar: z.number().finite().positive().nullable().optional(),
        validFrom: IsoCalendarDateSchema.nullable().optional(),
        validUntil: IsoCalendarDateSchema.nullable().optional(),
        adultNetSar: NullablePositiveSarSchema.optional(),
        childNetSar: NullablePositiveSarSchema.optional(),
        infantNetSar: NullablePositiveSarSchema.optional(),
      }),
    )
    .optional(),
  transports: z
    .array(
      z.object({
        vendorTransportRef: z.string().min(1),
        vehicle: z.string().min(1),
        route: z.string().min(1),
        netPkr: z.number().positive(),
        currency: z.enum(["PKR", "SAR"]).optional(),
        roePkrPerSar: z.number().finite().positive().nullable().optional(),
        validFrom: IsoCalendarDateSchema.nullable().optional(),
        validUntil: IsoCalendarDateSchema.nullable().optional(),
        netSar: NullablePositiveSarSchema.optional(),
      }),
    )
    .optional(),
});

export type AlRamlahVendorSyncCalculatorCatalogV2 = z.infer<
  typeof AlRamlahVendorSyncCalculatorCatalogV2Schema
>;

export const AlRamlahVendorSyncPackageV2Schema = z
  .object({
    vendorExternalRef: z.string().trim().min(1).max(160),
    flightGroupKey: z.string().trim().min(1).max(160),
    upstreamSource: z.string().trim().max(64).nullable(),
    packageMode: z.enum(["with_flight", "land_only"]),
    isLandOnly: z.boolean().optional(),
    citySequence: CitySequenceV2_1Schema.optional(),
    title: z.string().trim().min(1).max(240),
    durationDays: z.number().int().min(1).max(120),
    makkahNights: z.number().int().nonnegative().max(90),
    madinahNights: z.number().int().nonnegative().max(90),
    gatewayCode: z.string().trim().min(2).max(8),
    arrivalAirportCode: z.string().trim().min(2).max(8),
    returnAirportCode: z.string().trim().max(8).nullable(),
    sectorSummary: z.string().trim().min(1).max(120),
    airlineName: z.string().trim().min(1).max(120),
    airlineIataCode: NullableAirlineCodeSchema,
    outboundFlight: z
      .object({
        flightNumber: z.string().trim().min(1).max(32),
        departureDate: IsoCalendarDateSchema,
        departureTime: z.string().trim().max(32).nullable(),
        arrivalTime: z.string().trim().max(32).nullable(),
        arrivesNextDay: z.boolean().optional(),
        baggage: z.string().trim().max(160).nullable(),
        mealIncluded: z.boolean().nullable(),
        isDirect: z.boolean(),
        stops: z.number().int().min(0).max(3).optional(),
        viaAirportCode: Iata3Schema.nullable().optional(),
        segments: z.array(AlRamlahVendorSyncFlightSegmentV2_1Schema).max(6).optional(),
      })
      .nullable(),
    returnFlight: z
      .object({
        flightNumber: z.string().trim().min(1).max(32),
        departureDate: IsoCalendarDateSchema,
        departureTime: z.string().trim().max(32).nullable(),
        arrivalTime: z.string().trim().max(32).nullable(),
        arrivesNextDay: z.boolean().optional(),
        baggage: z.string().trim().max(160).nullable(),
        segments: z.array(AlRamlahVendorSyncFlightSegmentV2_1Schema).max(6).optional(),
      })
      .nullable(),
    seatsAvailable: z.number().int().nonnegative().max(2000),
    seatsPlus: z.boolean().optional(),
    seatsEstimated: z.boolean().optional(),
    makkahHotel: AlRamlahVendorSyncHotelV2Schema,
    madinahHotel: AlRamlahVendorSyncHotelV2Schema.nullable(),
    stays: z.array(AlRamlahVendorSyncStayV2Schema).max(10).optional(),
    roomOccupancyRules: AlRamlahVendorSyncRoomOccupancyRulesV2_1Schema.optional(),
    hotelMealPlan: z.string().trim().max(64).nullable().optional(),
    includesVisa: z.boolean(),
    includesTransport: z.boolean(),
    includesZiyarat: z.boolean(),
    giftedInclusions: z
      .array(z.string().trim().min(1).max(160))
      .max(20)
      .optional(),
    upstreamRefs: z.record(z.string(), z.string()).optional(),
    trueNetPkr: z.object({
      sharing: PositiveNetOrNullSchema,
      quint: PositiveNetOrNullSchema,
      quad: PositiveNetOrNullSchema,
      triple: PositiveNetOrNullSchema,
      double: PositiveNetOrNullSchema,
      childWithoutBed: PositiveNetOrNullSchema,
      infant: PositiveNetOrNullSchema,
    }),
    hotelOptions: z.array(AlRamlahVendorSyncHotelOptionV2Schema).max(2000).optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.outboundFlight &&
      data.returnFlight &&
      data.returnFlight.departureDate < data.outboundFlight.departureDate
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["returnFlight", "departureDate"],
        message: `returnFlight departureDate (${data.returnFlight.departureDate}) must be >= outboundFlight departureDate (${data.outboundFlight.departureDate})`,
      });
    }
  });

export const AlRamlahVendorSyncTicketV2Schema = z
  .object({
    vendorExternalRef: z.string().trim().min(1).max(160),
    upstreamSource: z.string().trim().max(64).nullable(),
    category: z.enum(ALRAMLAH_VENDOR_SYNC_TICKET_CATEGORIES),
    isRoundTrip: z.boolean(),
    originCode: z.string().trim().min(2).max(8),
    destinationCode: z.string().trim().min(2).max(8),
    sector: z.string().trim().min(3).max(64),
    airlineName: z.string().trim().min(1).max(120),
    airlineIataCode: NullableAirlineCodeSchema,
    outboundFlightNumber: z.string().trim().min(1).max(32),
    outboundDate: IsoCalendarDateSchema,
    outboundTime: z.string().trim().max(16).nullable(),
    outboundArrivesNextDay: z.boolean().optional(),
    returnFlightNumber: z.string().trim().max(32).nullable(),
    returnDate: IsoCalendarDateSchema.nullable(),
    returnTime: z.string().trim().max(16).nullable(),
    returnArrivesNextDay: z.boolean().optional(),
    isDirect: z.boolean().optional(),
    stops: z.number().int().min(0).max(3).optional(),
    viaAirportCode: Iata3Schema.nullable().optional(),
    outboundSegments: z.array(AlRamlahVendorSyncFlightSegmentV2_1Schema).max(6).optional(),
    returnSegments: z.array(AlRamlahVendorSyncFlightSegmentV2_1Schema).max(6).optional(),
    baggage: z.string().trim().max(160).nullable(),
    outboundBaggageKg: z.number().int().min(0).max(200).nullable().optional(),
    returnBaggageKg: z.number().int().min(0).max(200).nullable().optional(),
    mealIncluded: z.boolean().nullable(),
    seatsAvailable: z.number().int().nonnegative().max(2000),
    seatsPlus: z.boolean().optional(),
    seatsEstimated: z.boolean().optional(),
    adultOnly: z.boolean().optional(),
    allowsChildren: z.boolean().optional(),
    allowsInfants: z.boolean().optional(),
    infantPolicy: z.enum(["priced", "on_call", "not_allowed"]).optional(),
    upstreamRefs: z.record(z.string(), z.string()).optional(),
    trueNetPkr: z.object({
      adult: z.number().positive(),
      child: z.number().positive().nullable(),
      infant: z.number().positive().nullable(),
    }),
  })
  .superRefine((data, ctx) => {
    if (data.isRoundTrip && (!data.returnDate || data.returnDate.trim() === "")) {
      ctx.addIssue({
        code: "custom",
        path: ["returnDate"],
        message: "returnDate is required for round-trip tickets",
      });
    }
    if (data.returnDate && data.returnDate < data.outboundDate) {
      ctx.addIssue({
        code: "custom",
        path: ["returnDate"],
        message: `returnDate (${data.returnDate}) must be >= outboundDate (${data.outboundDate})`,
      });
    }
  });

export const AlRamlahVendorSyncPortalMetaV2Schema = z.object({
  portalMarkupStrippedPkr: z.number().finite().optional(),
  portalMarkupDetectedPkr: z.number().finite().optional(),
  commissionAppliedPkr: z.number().finite().min(0).max(500_000).optional(),
  upskyCommissionAppliedPkr: z.number().finite().optional(),
  priceBasis: z
    .enum(["b2b_net", "commission_gross", "public_retail"])
    .optional(),
  warnings: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
});

export const AlRamlahVendorSyncReconciliationPaginationV2_1Schema = z.object({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  totalPages: z.number().int().min(0).nullable(),
  paginationReliable: z.boolean(),
  total: z.number().int().min(0).nullable(),
});

export const AlRamlahVendorSyncReconciliationV2Schema = z.object({
  activePackageRefs: z
    .array(z.string().trim().min(1).max(160))
    .max(10_000)
    .optional(),
  activeTicketRefs: z
    .array(z.string().trim().min(1).max(160))
    .max(20_000)
    .optional(),
  scopeComplete: z.boolean().optional(),
  reconcileWithFlight: z.boolean().optional(),
  reconcileLandOnly: z.boolean().optional(),
  reconcileTickets: z.boolean().optional(),
  pagination: AlRamlahVendorSyncReconciliationPaginationV2_1Schema.optional(),
});

export type AlRamlahVendorSyncReconciliationV2 = z.infer<
  typeof AlRamlahVendorSyncReconciliationV2Schema
>;

export const AlRamlahVendorSyncPayloadV2_1Schema = z.object({
  schemaVersion: z.literal(ALRAMLAH_VENDOR_SYNC_SCHEMA_VERSION),
  vendor: z.literal("upsky"),
  exportedAtIso: z.string().min(1),
  authHealth: AlRamlahVendorSyncAuthHealthV2_1Schema.optional(),
  pricingModel: AlRamlahVendorSyncPricingModelV2_1Schema.optional(),
  fulfillmentPolicy: AlRamlahVendorSyncFulfillmentPolicyV2_1Schema.optional(),
  discountCanary: AlRamlahVendorSyncDiscountCanaryV2_1Schema.optional(),
  portalMeta: AlRamlahVendorSyncPortalMetaV2Schema.optional(),
  packages: z.array(AlRamlahVendorSyncPackageV2Schema),
  tickets: z.array(AlRamlahVendorSyncTicketV2Schema),
  calculatorCatalog: AlRamlahVendorSyncCalculatorCatalogV2Schema.optional(),
  reconciliation: AlRamlahVendorSyncReconciliationV2Schema.optional(),
  churnedExternalIds: z.array(z.string().trim().min(1).max(160)).max(5000).optional(),
  failedIds: z.array(z.string().trim().min(1).max(160)).max(5000).optional(),
  quarantineWarnings: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  quarantinedItems: z.array(AlRamlahVendorSyncQuarantinedItemV2_1Schema).max(200).optional(),
});

export const AlRamlahVendorSyncPayloadV2Schema = AlRamlahVendorSyncPayloadV2_1Schema;

export type AlRamlahVendorSyncAuthHealthV2_1 = z.infer<
  typeof AlRamlahVendorSyncAuthHealthV2_1Schema
>;
export type AlRamlahVendorSyncPricingModelV2_1 = z.infer<
  typeof AlRamlahVendorSyncPricingModelV2_1Schema
>;
export type AlRamlahVendorSyncFulfillmentPolicyV2_1 = z.infer<
  typeof AlRamlahVendorSyncFulfillmentPolicyV2_1Schema
>;
export type AlRamlahVendorSyncDiscountCanaryV2_1 = z.infer<
  typeof AlRamlahVendorSyncDiscountCanaryV2_1Schema
>;
export type AlRamlahVendorSyncPayloadV2_1 = z.infer<
  typeof AlRamlahVendorSyncPayloadV2_1Schema
>;
export type AlRamlahVendorSyncPayloadV2 = AlRamlahVendorSyncPayloadV2_1;

export type TicketSyncInput = GroupTicketRow & {
  tabCategory?: string;
};

export interface BuildAlRamlahVendorSyncV2Input {
  packages?: ReadonlyArray<RankedPackageOption>;
  sourcePackages?: ReadonlyArray<UmrahPackageCard>;
  tickets?: ReadonlyArray<TicketSyncInput>;
  commissionAppliedPkr?: number;
  upskyCommissionAppliedPkr?: number;
  infantBaseNetPkr?: number | null;
  priceBasis?: "b2b_net" | "commission_gross" | "public_retail";
  authHealth?: AlRamlahVendorSyncAuthHealthV2_1;
  pricingModel?: AlRamlahVendorSyncPricingModelV2_1;
  fulfillmentPolicy?: AlRamlahVendorSyncFulfillmentPolicyV2_1;
  discountCanary?: AlRamlahVendorSyncDiscountCanaryV2_1;
  reconciliation?: AlRamlahVendorSyncReconciliationV2;
  churnedExternalIds?: string[];
  failedIds?: string[];
  quarantineWarnings?: string[];
  quarantinedItems?: AlRamlahVendorSyncPayloadV2_1["quarantinedItems"];
  todayPkt?: string;
  exportedAtIso?: string;
  groupByFlightMatrix?: boolean;
  includeCalculatorCatalog?: boolean;
  extraCatalogHotels?: ReadonlyArray<AlRamlahCalculatorCatalogHotelV2>;
}

function toPositiveNetOrNull(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return null;
  }
  const rounded = Math.round(value);
  return rounded > 0 ? rounded : null;
}

function resolveTierTrueNetPkr(
  opt: RankedPackageOption,
  tier: RoomTier,
  upskyCommissionAppliedPkr?: number,
): number | null {
  const pricing = opt.allRoomPricing[tier];
  if (
    pricing.status === "On Request" ||
    pricing.publishedBasePkr === null ||
    pricing.publishedBasePkr <= 0
  ) {
    return null;
  }
  if (opt.tab !== "commission") {
    return toPositiveNetOrNull(pricing.publishedBasePkr);
  }
  const commission =
    upskyCommissionAppliedPkr !== undefined
      ? Math.max(0, Math.round(upskyCommissionAppliedPkr))
      : pricing.commissionDeductedPkr;
  return toPositiveNetOrNull(pricing.publishedBasePkr - commission);
}

function extractHotelStars(name: string): number | null {
  const m = name.match(/\b([1-5])\s*(?:★|☆|-?\s*stars?\b|\*(?=\s|$|[),.;:]))/i);
  return m ? Number.parseInt(m[1]!, 10) : null;
}

const KNOWN_HARAMAIN_ROADS: readonly [RegExp, string][] = [
  [/ibrahim\s+al\s+khalil/i, "Ibrahim Al Khalil Road"],
  [/\bajyad\b/i, "Ajyad Road"],
  [/\bhijrah\b/i, "Al Hijrah Road"],
  [/\bmisfalah\b/i, "Al Misfalah"],
  [/jabal\s+omar/i, "Jabal Omar"],
  [/\bsalam\b/i, "Al Salam Road"],
  [/\bmarkaziy?a\b/i, "Central Area (Markazia)"],
  [/\baziziyah\b/i, "Aziziyah"],
  [/\bsittin\b/i, "Al Sittin Street"],
  [/mahbas\s+al\s+jinn/i, "Mahbas Al Jinn"],
];

function extractHotelRoad(name: string): string | null {
  for (const [pattern, label] of KNOWN_HARAMAIN_ROADS) {
    if (pattern.test(name)) return label;
  }
  return null;
}

function clampDistanceMeters(val: number | null | undefined): number | null {
  if (val === null || val === undefined || !Number.isFinite(val) || val < 0) {
    return null;
  }
  return Math.min(50_000, Math.round(val));
}

function normalizeCodeBound(raw: string | null | undefined, fallback: string): string {
  const resolved = resolveAirportIata(raw) ?? (raw?.trim().toUpperCase() ?? "");
  const clean = resolved.replace(/[^A-Z0-9]/g, "").slice(0, 8);
  return clean.length >= 2 ? clean : fallback;
}

function extractPackageAirports(opt: RankedPackageOption): {
  gatewayCode: string;
  arrivalAirportCode: string;
  returnAirportCode: string | null;
  sectorSummary: string;
} {
  const rawSector = opt.sector.trim().toUpperCase();
  const segments = rawSector
    .split(/[-/\s]+/)
    .map((s) => resolveAirportIata(s) ?? s.trim())
    .filter((s) => /^[A-Z0-9]{2,8}$/.test(s));

  const gatewayCode = normalizeCodeBound(
    segments[0] ?? resolveAirportIata(opt.outboundLeg?.fromCity),
    "OWN",
  );
  const arrivalAirportCode = normalizeCodeBound(
    segments[1] ?? resolveAirportIata(opt.outboundLeg?.toCity),
    "JED",
  );
  const rawReturnCode = opt.returnLeg
    ? (resolveAirportIata(opt.returnLeg.fromCity) ??
      (segments.length >= 3 ? segments[segments.length - 2]! : null))
    : segments.length >= 3
      ? segments[segments.length - 2]!
      : null;
  const returnAirportCode = rawReturnCode
    ? normalizeCodeBound(rawReturnCode, "JED").slice(0, 8)
    : null;
  const sectorSummary =
    (rawSector.length > 0 ? rawSector : `${gatewayCode}-${arrivalAirportCode}`).slice(
      0,
      120,
    );

  return {
    gatewayCode,
    arrivalAirportCode,
    returnAirportCode,
    sectorSummary,
  };
}

export function mapUpskyTicketCategory(
  ticket: TicketSyncInput,
  originOrDestCode: string,
  destinationCodeArg?: string,
): "umrah" | "ksa_one_way" | "uae_one_way" | "gulf_other" | "uk_other" {
  const rawTab = (ticket.tabCategory ?? ticket.category).trim().toLowerCase();
  const label = ticket.groupCategoryLabel.trim().toLowerCase();

  let orig = "";
  let dest = "";
  if (destinationCodeArg !== undefined) {
    orig = originOrDestCode.trim().toUpperCase();
    dest = destinationCodeArg.trim().toUpperCase();
  } else {
    const sectorParts = ticket.sector
      .trim()
      .toUpperCase()
      .split(/[-/\s]+/)
      .map((p) => resolveAirportIata(p) ?? p)
      .filter(Boolean);
    orig = sectorParts[0] ?? "";
    dest = originOrDestCode.trim().toUpperCase();
  }
  const endpoints = [orig, dest].filter(Boolean);

  if (rawTab === "umrah") return "umrah";
  if (rawTab === "uae" || rawTab === "uae_one_way") return "uae_one_way";
  if (rawTab === "oman" || rawTab === "oman_one_way") {
    return "gulf_other";
  }
  if (rawTab === "uk" || rawTab === "uk_one_way") return "uk_other";
  if (rawTab === "ksa" || rawTab === "ksa_one_way") {
    if (ticket.isRoundTrip && /\bumrah\b/i.test(label)) {
      return "umrah";
    }
    return "ksa_one_way";
  }

  // Fallback for "all" tab inspecting BOTH originCode and destinationCode (E-089)
  if (
    /\buae\b|dubai|sharjah|abu\s*dhabi/i.test(label) ||
    endpoints.some((c) => ["DXB", "SHJ", "AUH", "DWC"].includes(c))
  ) {
    return "uae_one_way";
  }
  if (
    /\b(?:oman|bahrain|gulf|qatar|doha|kuwait)\b/i.test(label) ||
    endpoints.some((c) => ["MCT", "SLL", "BAH", "DOH", "KWI"].includes(c))
  ) {
    return "gulf_other";
  }
  if (
    /\b(?:uk|united\s+kingdom|london|manchester|birmingham)\b/i.test(label) ||
    endpoints.some((c) => ["LHR", "LGW", "MAN", "BHX", "STN"].includes(c))
  ) {
    return "uk_other";
  }
  if (/\bksa\b|\bsaudi\b/i.test(label)) {
    return ticket.isRoundTrip && /\bumrah\b/i.test(label)
      ? "umrah"
      : "ksa_one_way";
  }
  if (/\bumrah\b/i.test(label)) {
    return "umrah";
  }
  if (endpoints.some((c) => ["JED", "MED"].includes(c))) {
    return ticket.isRoundTrip ? "umrah" : "ksa_one_way";
  }
  if (endpoints.some((c) => ["RUH", "DMM", "TIF", "YNB", "AHB", "GIZ", "ELQ"].includes(c))) {
    return "ksa_one_way";
  }
  return ticket.isRoundTrip ? "umrah" : "ksa_one_way";
}

function formatTicketBaggage(ticket: TicketSyncInput): string | null {
  const out = ticket.outboundBaggageKg;
  const ret = ticket.returnBaggageKg;
  if (out !== null && ret !== null) {
    return out === ret ? `${out} KG` : `${out} KG / ${ret} KG`;
  }
  if (out !== null) return `${out} KG`;
  if (ret !== null) return `${ret} KG`;
  return null;
}

function lowestPositiveTierPrice(
  trueNetPkr: AlRamlahVendorSyncHotelOptionV2["trueNetPkr"],
): number {
  const prices = [
    trueNetPkr.sharing,
    trueNetPkr.quint,
    trueNetPkr.quad,
    trueNetPkr.triple,
    trueNetPkr.double,
  ].filter((v): v is number => typeof v === "number" && v > 0);
  return prices.length > 0 ? Math.min(...prices) : Number.MAX_SAFE_INTEGER;
}

function buildHotelOptionTitle(
  pkg: AlRamlahVendorSyncPayloadV2["packages"][number],
): string {
  const rawTitle = pkg.madinahHotel
    ? `${pkg.makkahHotel.name} (${pkg.makkahNights}N) + ${pkg.madinahHotel.name} (${pkg.madinahNights}N)`
    : `${pkg.makkahHotel.name} (${pkg.makkahNights}N)`;
  return rawTitle.slice(0, 240);
}

function slugifyCatalogHotel(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "hotel"
  );
}

function buildCalculatorCatalogHotels(input: {
  sourcePackages?: ReadonlyArray<UmrahPackageCard>;
  rankedPackages: ReadonlyArray<RankedPackageOption>;
  extraHotels?: ReadonlyArray<AlRamlahCalculatorCatalogHotelV2>;
}): AlRamlahCalculatorCatalogHotelV2[] {
  const byRef = new Map<string, AlRamlahCalculatorCatalogHotelV2>();

  const upsert = (
    rawName: string,
    city: "makkah" | "madinah",
    distanceMeters: number | null,
    isShuttle: boolean,
    explicitStars?: number | null,
    explicitOrSimilar?: boolean,
  ): void => {
    if (isBlankHotelName(rawName)) return;
    const cleaned = cleanCatalogHotelName(rawName);
    if (cleaned.isBlank || !cleaned.cleanName) return;
    const slug = slugifyCatalogHotel(cleaned.cleanName);
    const vendorHotelRef = `upsky-hotel:${city}:${slug}`.slice(0, 160);
    const stars =
      explicitStars ??
      extractHotelStars(rawName) ??
      extractHotelStars(cleaned.cleanName);
    const road = extractHotelRoad(rawName) ?? extractHotelRoad(cleaned.cleanName);
    const orSimilar = Boolean(explicitOrSimilar || cleaned.orSimilar);
    const safeDistance = clampDistanceMeters(distanceMeters);

    const existing = byRef.get(vendorHotelRef);
    const candidate = {
      vendorHotelRef,
      name: cleaned.cleanName.slice(0, MAX_VENDOR_SYNC_HOTEL_NAME_LENGTH).trim(),
      city,
      stars: existing ? (existing.stars ?? stars) : stars,
      distanceMeters: existing
        ? (existing.distanceMeters ?? safeDistance)
        : safeDistance,
      isShuttle: existing ? existing.isShuttle || isShuttle : isShuttle,
      ...(existing?.orSimilar || orSimilar ? { orSimilar: true } : {}),
      road: existing ? (existing.road ?? road) : road,
    };

    const validated =
      AlRamlahVendorSyncCalculatorCatalogHotelV2Schema.safeParse(candidate);
    if (!validated.success) {
      logger.warn("Skipping malformed catalog hotel entry", {
        vendorHotelRef,
        issues: validated.error.issues.map((i) => i.message),
      });
      return;
    }
    byRef.set(vendorHotelRef, validated.data);
  };

  if (input.sourcePackages) {
    for (const card of input.sourcePackages) {
      for (const opt of card.hotelOptions) {
        if (opt.stays && opt.stays.length > 0) {
          for (const stay of opt.stays) {
            upsert(
              stay.hotelName,
              stay.city,
              stay.distanceMeters,
              stay.isShuttle,
              stay.stars,
              stay.orSimilar,
            );
          }
        } else {
          upsert(
            opt.makkahHotel,
            "makkah",
            opt.makkahDistanceM,
            opt.makkahShuttle,
            opt.makkahStars,
            opt.makkahOrSimilar,
          );
          if (!opt.isMakkahOnly) {
            upsert(
              opt.madinahHotel,
              "madinah",
              opt.madinahDistanceM,
              opt.madinahShuttle,
              opt.madinahStars,
              opt.madinahOrSimilar,
            );
          }
        }
      }
    }
  }

  for (const opt of input.rankedPackages) {
    if (opt.stays && opt.stays.length > 0) {
      for (const stay of opt.stays) {
        upsert(
          stay.hotelName,
          stay.city,
          stay.distanceMeters,
          stay.isShuttle,
          stay.stars,
          stay.orSimilar,
        );
      }
    } else {
      upsert(
        opt.makkahHotel,
        "makkah",
        opt.makkahDistanceM,
        opt.makkahShuttle,
      );
      if (!opt.isMakkahOnly) {
        upsert(
          opt.madinahHotel,
          "madinah",
          opt.madinahDistanceM,
          opt.madinahShuttle,
        );
      }
    }
  }

  if (input.extraHotels) {
    for (const h of input.extraHotels) {
      const cleanedExtra = cleanCatalogHotelName(h.name);
      const safeName = cleanedExtra.isBlank ? h.name : cleanedExtra.cleanName;
      const normalizedRef =
        h.vendorHotelRef.startsWith("upsky-hotel:")
          ? `upsky-hotel:${h.city}:${slugifyCatalogHotel(safeName)}`.slice(
              0,
              160,
            )
          : h.vendorHotelRef.slice(0, 160);
      const existing = byRef.get(normalizedRef);
      const merged = {
        ...h,
        vendorHotelRef: normalizedRef,
        name: safeName.slice(0, MAX_VENDOR_SYNC_HOTEL_NAME_LENGTH).trim(),
        stars: existing?.stars ?? h.stars ?? extractHotelStars(h.name),
        distanceMeters:
          existing?.distanceMeters ?? clampDistanceMeters(h.distanceMeters),
        isShuttle: Boolean(existing?.isShuttle || h.isShuttle),
        ...(existing?.orSimilar || h.orSimilar || cleanedExtra.orSimilar
          ? { orSimilar: true }
          : {}),
        road: existing?.road ?? h.road ?? extractHotelRoad(h.name),
        ...(h.sharingNetNightlyPkr !== undefined
          ? { sharingNetNightlyPkr: h.sharingNetNightlyPkr }
          : existing?.sharingNetNightlyPkr !== undefined
            ? { sharingNetNightlyPkr: existing.sharingNetNightlyPkr }
            : {}),
        ...(h.privateRoomNetNightlyPkr !== undefined
          ? { privateRoomNetNightlyPkr: h.privateRoomNetNightlyPkr }
          : existing?.privateRoomNetNightlyPkr !== undefined
            ? { privateRoomNetNightlyPkr: existing.privateRoomNetNightlyPkr }
            : {}),
      };
      const validated =
        AlRamlahVendorSyncCalculatorCatalogHotelV2Schema.safeParse(merged);
      if (validated.success) {
        byRef.set(normalizedRef, validated.data);
      }
    }
  }

  return Array.from(byRef.values())
    .sort((a, b) => a.city.localeCompare(b.city) || a.name.localeCompare(b.name))
    .slice(0, 1000);
}

function isCompleteDualHaramPkg(
  pkg: AlRamlahVendorSyncPayloadV2["packages"][number],
  completenessByRef: ReadonlyMap<string, boolean>,
): boolean {
  const optComplete = completenessByRef.get(pkg.vendorExternalRef);
  if (optComplete === false) return false;
  if (isBlankHotelName(pkg.makkahHotel.name)) return false;
  if (pkg.makkahHotel.name === "Makkah Hotel TBA") return false;
  if (!pkg.madinahHotel || isBlankHotelName(pkg.madinahHotel.name)) return false;
  return true;
}

/**
 * Builds and Zod-validates the canonical `al-ramlah-vendor-sync/v2` payload (`packages[]` + `tickets[]` with trueNetPkr).
 * Enforces CONST-DOM-01 (<=0 tiers become null = "On Request"), per-row `.safeParse()` isolation (E-084),
 * complete dual-Haram lead ranking (E-085), canonical hotel cleaning (E-091), and OD-07 contract.
 */
export function buildAlRamlahVendorSyncV2(
  input: BuildAlRamlahVendorSyncV2Input,
): AlRamlahVendorSyncPayloadV2 {
  const packagesInput = input.packages ?? [];
  const ticketsInput = input.tickets ?? [];
  const todayPkt = input.todayPkt ?? getTodayPktIsoDate();

  const sourceHotelMetaByOptionKey = new Map<
    string,
    {
      makkahStars?: number | null;
      makkahOrSimilar?: boolean;
      madinahStars?: number | null;
      madinahOrSimilar?: boolean;
      stays?: HotelStaySegment[];
    }
  >();
  if (input.sourcePackages) {
    for (const card of input.sourcePackages) {
      for (const opt of card.hotelOptions) {
        sourceHotelMetaByOptionKey.set(`${card.packageId}:${opt.hotelOptionId}`, {
          makkahStars: opt.makkahStars,
          makkahOrSimilar: opt.makkahOrSimilar,
          madinahStars: opt.madinahStars,
          madinahOrSimilar: opt.madinahOrSimilar,
          stays: opt.stays,
        });
      }
    }
  }

  let maxObservedCommission = 0;
  const completenessByRef = new Map<string, boolean>();
  const mappedPackages: AlRamlahVendorSyncPayloadV2["packages"] = [];

  for (const opt of packagesInput) {
    const airports = extractPackageAirports(opt);
    const airlineMeta = resolveAirlineMetadata(opt.airline, [
      opt.outboundLeg?.flightNumber,
      opt.returnLeg?.flightNumber,
    ]);
    const packageMode: "with_flight" | "land_only" =
      opt.sector.trim().length === 0 &&
      opt.outboundLeg === null &&
      opt.returnLeg === null
        ? "land_only"
        : "with_flight";

    if (opt.tab === "commission") {
      for (const t of ["sharing", "quint", "quad", "triple", "double"] as const) {
        const ded = opt.allRoomPricing[t].commissionDeductedPkr;
        if (ded > maxObservedCommission) maxObservedCommission = ded;
      }
    }

    const makkahClean = cleanCatalogHotelName(opt.makkahHotel);
    const madinahClean = cleanCatalogHotelName(opt.madinahHotel);
    const makkahMissing = makkahClean.isBlank || isBlankHotelName(opt.makkahHotel);
    const madinahMissing =
      opt.isMakkahOnly ||
      madinahClean.isBlank ||
      isBlankHotelName(opt.madinahHotel);
    const srcMeta = sourceHotelMetaByOptionKey.get(opt.optionKey);

    const outboundDepDate =
      opt.outboundLeg?.departureDateIso ?? opt.departureDate;
    if (!isValidIsoCalendarDate(outboundDepDate)) {
      logger.warn("Skipping UpSky v2 package option with invalid outboundDate", {
        optionKey: opt.optionKey,
        departureDate: outboundDepDate,
      });
      continue;
    }

    const outboundDepTime = opt.outboundLeg
      ? (opt.outboundLeg.departureTime.trim().length <= 32
          ? opt.outboundLeg.departureTime.trim() || null
          : normalizeTo24hTime(opt.outboundLeg.departureTime, 32))
      : null;
    const outboundArrTime = opt.outboundLeg
      ? (opt.outboundLeg.arrivalTime.trim().length <= 32
          ? opt.outboundLeg.arrivalTime.trim() || null
          : normalizeTo24hTime(opt.outboundLeg.arrivalTime, 32))
      : null;

    const outboundFlight: AlRamlahVendorSyncPayloadV2["packages"][number]["outboundFlight"] =
      opt.outboundLeg
        ? {
            flightNumber:
              (opt.outboundLeg.flightNumber.trim() || "TBD").slice(0, 32),
            departureDate: outboundDepDate,
            departureTime: outboundDepTime,
            arrivalTime: outboundArrTime,
            baggage:
              opt.outboundLeg.baggageKg !== null
                ? `${opt.outboundLeg.baggageKg} KG`.slice(0, 160)
                : null,
            mealIncluded: opt.outboundLeg.mealIncluded,
            isDirect: opt.outboundLeg.isDirect,
          }
        : null;

    const rawReturnDepDate =
      opt.returnLeg?.departureDateIso ?? opt.returnDate ?? null;
    const rolloverReturn = resolveReturnDateWithRollover(
      outboundDepDate,
      rawReturnDepDate,
    );
    const returnDepDate = rolloverReturn.returnDate;
    const returnDepTime = opt.returnLeg
      ? (opt.returnLeg.departureTime.trim().length <= 32
          ? opt.returnLeg.departureTime.trim() || null
          : normalizeTo24hTime(opt.returnLeg.departureTime, 32))
      : null;
    const returnArrTime = opt.returnLeg
      ? (opt.returnLeg.arrivalTime.trim().length <= 32
          ? opt.returnLeg.arrivalTime.trim() || null
          : normalizeTo24hTime(opt.returnLeg.arrivalTime, 32))
      : null;

    const returnFlight: AlRamlahVendorSyncPayloadV2["packages"][number]["returnFlight"] =
      opt.returnLeg && returnDepDate
        ? {
            flightNumber:
              (opt.returnLeg.flightNumber.trim() || "TBD").slice(0, 32),
            departureDate: returnDepDate,
            departureTime: returnDepTime,
            arrivalTime: returnArrTime,
            baggage:
              opt.returnLeg.baggageKg !== null
                ? `${opt.returnLeg.baggageKg} KG`.slice(0, 160)
                : null,
          }
        : null;

    const makkahName = (
      makkahMissing ? "Makkah Hotel TBA" : makkahClean.cleanName
    )
      .slice(0, MAX_VENDOR_SYNC_HOTEL_NAME_LENGTH)
      .trim();
    const madinahName = madinahMissing
      ? null
      : madinahClean.cleanName
          .slice(0, MAX_VENDOR_SYNC_HOTEL_NAME_LENGTH)
          .trim() || null;

    const makkahStars =
      srcMeta?.makkahStars ?? extractHotelStars(opt.makkahHotel);
    const makkahOrSimilar = Boolean(
      srcMeta?.makkahOrSimilar || makkahClean.orSimilar,
    );
    const madinahStars = madinahMissing
      ? null
      : (srcMeta?.madinahStars ?? extractHotelStars(opt.madinahHotel));
    const madinahOrSimilar = madinahMissing
      ? false
      : Boolean(srcMeta?.madinahOrSimilar || madinahClean.orSimilar);

    const vendorExternalRef = `upsky:${opt.optionKey}`.slice(0, 160);
    const flightGroupKey = `upsky:pkg:${opt.packageId}`.slice(0, 160);
    const trimmedTransport = opt.transportRoute?.trim() ?? "";
    const includesTransport =
      trimmedTransport.length > 0
        ? !TRANSPORT_NEGATION_RE.test(trimmedTransport)
        : opt.includesTransport !== undefined
          ? opt.includesTransport
          : packageMode === "with_flight";
    const resolvedInfantNetPkr =
      packageMode === "land_only"
        ? null
        : input.infantBaseNetPkr === null
          ? null
          : input.infantBaseNetPkr !== undefined
            ? toPositiveNetOrNull(input.infantBaseNetPkr)
            : DEFAULT_UPSKY_INFANT_NET_PKR;
    const rawStays =
      opt.stays && opt.stays.length > 0 ? opt.stays : srcMeta?.stays;
    const mappedStays: AlRamlahVendorSyncStayV2[] | undefined =
      rawStays && rawStays.length > 0
        ? rawStays.slice(0, 10).map((s, idx) => ({
            leg: s.leg > 0 ? s.leg : idx + 1,
            city: s.city,
            hotelName: s.hotelName
              .slice(0, MAX_VENDOR_SYNC_HOTEL_NAME_LENGTH)
              .trim(),
            stars: s.stars,
            distanceMeters: clampDistanceMeters(s.distanceMeters),
            isShuttle: s.isShuttle,
            ...(s.orSimilar ? { orSimilar: true } : {}),
            nights: Math.min(90, Math.max(0, Math.round(s.nights ?? 0))),
          }))
        : undefined;

    const inferredCitySequence: z.infer<typeof CitySequenceV2_1Schema> | undefined =
      (() => {
        if (mappedStays && mappedStays.length > 0) {
          const collapsed: Array<"makkah" | "madinah"> = [];
          for (const s of mappedStays) {
            if (collapsed[collapsed.length - 1] !== s.city) {
              collapsed.push(s.city);
            }
          }
          const key = collapsed.join("_");
          if (
            key === "makkah_madinah" ||
            key === "madinah_makkah" ||
            key === "makkah_madinah_makkah" ||
            key === "madinah_makkah_madinah"
          ) {
            return key;
          }
          if (key === "makkah") return "makkah_only";
          if (key === "madinah") return "madinah_only";
        }
        if (!madinahMissing) return "makkah_madinah";
        return "makkah_only";
      })();

    const effectiveCommissionOverride =
      input.commissionAppliedPkr ?? input.upskyCommissionAppliedPkr;

    const candidatePkg = {
      vendorExternalRef,
      flightGroupKey,
      upstreamSource: opt.tab,
      packageMode,
      isLandOnly: packageMode === "land_only",
      ...(inferredCitySequence ? { citySequence: inferredCitySequence } : {}),
      title: `${opt.durationDays} Days Umrah Package (${airports.sectorSummary})`.slice(
        0,
        240,
      ),
      durationDays: Math.min(120, Math.max(1, Math.round(opt.durationDays))),
      makkahNights: Math.min(90, Math.max(0, Math.round(opt.makkahNights ?? 0))),
      madinahNights: madinahMissing
        ? 0
        : Math.min(90, Math.max(0, Math.round(opt.madinahNights ?? 0))),
      gatewayCode: airports.gatewayCode,
      arrivalAirportCode: airports.arrivalAirportCode,
      returnAirportCode: airports.returnAirportCode,
      sectorSummary: airports.sectorSummary,
      airlineName: airlineMeta.airlineName.slice(0, 120),
      airlineIataCode: airlineMeta.airlineIataCode
        ? airlineMeta.airlineIataCode.slice(0, 3).toUpperCase()
        : null,
      outboundFlight,
      returnFlight,
      seatsAvailable: Math.min(
        2_000,
        Math.max(0, Math.round(opt.seatsAvailable)),
      ),
      makkahHotel: {
        name: makkahName,
        stars: makkahStars,
        distanceMeters: clampDistanceMeters(opt.makkahDistanceM),
        isShuttle: opt.makkahShuttle,
        ...(makkahOrSimilar ? { orSimilar: true } : {}),
        road: extractHotelRoad(opt.makkahHotel),
      },
      madinahHotel: madinahName
        ? {
            name: madinahName,
            stars: madinahStars,
            distanceMeters: clampDistanceMeters(opt.madinahDistanceM),
            isShuttle: opt.madinahShuttle,
            ...(madinahOrSimilar ? { orSimilar: true } : {}),
            road: extractHotelRoad(opt.madinahHotel),
          }
        : null,
      ...(mappedStays ? { stays: mappedStays } : {}),
      roomOccupancyRules: {
        doubleMultiple: 2,
        tripleMultiple: 3,
        quadMultiple: 4,
        quintMultiple: 5,
      },
      includesVisa: true,
      includesTransport,
      includesZiyarat: /\bziyarat\b/i.test(
        `${opt.makkahHotel} ${opt.madinahHotel} ${opt.transportRoute ?? ""}`,
      ),
      upstreamRefs: {
        packageId: opt.packageId,
        optionKey: opt.optionKey,
      },
      trueNetPkr: {
        sharing: resolveTierTrueNetPkr(
          opt,
          "sharing",
          effectiveCommissionOverride,
        ),
        quint: resolveTierTrueNetPkr(
          opt,
          "quint",
          effectiveCommissionOverride,
        ),
        quad: resolveTierTrueNetPkr(
          opt,
          "quad",
          effectiveCommissionOverride,
        ),
        triple: resolveTierTrueNetPkr(
          opt,
          "triple",
          effectiveCommissionOverride,
        ),
        double: resolveTierTrueNetPkr(
          opt,
          "double",
          effectiveCommissionOverride,
        ),
        childWithoutBed: null,
        infant: resolvedInfantNetPkr,
      },
    };

    const parsedPkg = AlRamlahVendorSyncPackageV2Schema.safeParse(candidatePkg);
    if (!parsedPkg.success) {
      logger.warn("Skipping malformed UpSky v2 package row", {
        vendorExternalRef,
        issues: parsedPkg.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      });
      continue;
    }

    completenessByRef.set(
      vendorExternalRef,
      opt.isCompleteDualHaramStay && !makkahMissing && !madinahMissing,
    );
    mappedPackages.push(parsedPkg.data);
  }

  let packages: AlRamlahVendorSyncPayloadV2["packages"];
  if (input.groupByFlightMatrix) {
    const grouped = new Map<
      string,
      AlRamlahVendorSyncPayloadV2["packages"]
    >();
    for (const pkg of mappedPackages) {
      const list = grouped.get(pkg.flightGroupKey);
      if (list) {
        list.push(pkg);
      } else {
        grouped.set(pkg.flightGroupKey, [pkg]);
      }
    }

    packages = [];
    for (const [flightGroupKey, groupItems] of grouped.entries()) {
      const sorted = [...groupItems].sort((a, b) => {
        const completeDiff =
          (isCompleteDualHaramPkg(a, completenessByRef) ? 0 : 1) -
          (isCompleteDualHaramPkg(b, completenessByRef) ? 0 : 1);
        if (completeDiff !== 0) return completeDiff;
        const priceDiff =
          lowestPositiveTierPrice(a.trueNetPkr) -
          lowestPositiveTierPrice(b.trueNetPkr);
        if (priceDiff !== 0) return priceDiff;
        return a.vendorExternalRef.localeCompare(b.vendorExternalRef);
      });
      const lead = sorted[0];
      if (!lead) continue;

      const seenOptionRefs = new Set<string>();
      const hotelOptions: AlRamlahVendorSyncHotelOptionV2[] = [];
      for (const item of sorted.slice(0, 2000)) {
        let optionRef = item.vendorExternalRef;
        if (seenOptionRefs.has(optionRef)) {
          optionRef = `${optionRef}~${seenOptionRefs.size + 1}`.slice(0, 160);
        }
        seenOptionRefs.add(optionRef);
        const optCandidate = {
          optionRef,
          title: buildHotelOptionTitle(item),
          makkahNights: item.makkahNights,
          madinahNights: item.madinahNights,
          makkahHotel: item.makkahHotel,
          madinahHotel: item.madinahHotel,
          ...(item.stays && item.stays.length > 0 ? { stays: item.stays } : {}),
          trueNetPkr: item.trueNetPkr,
        };
        const parsedOpt =
          AlRamlahVendorSyncHotelOptionV2Schema.safeParse(optCandidate);
        if (parsedOpt.success) {
          hotelOptions.push(parsedOpt.data);
        } else {
          logger.warn("Skipping malformed hotelOption in flight matrix", {
            flightGroupKey,
            optionRef,
            issues: parsedOpt.error.issues.map((i) => i.message),
          });
        }
      }

      if (hotelOptions.length === 0) continue;
      packages.push({
        ...lead,
        vendorExternalRef: flightGroupKey,
        hotelOptions,
      });
    }
  } else {
    packages = mappedPackages;
  }

  const ticketsByRef = new Map<
    string,
    AlRamlahVendorSyncPayloadV2["tickets"][number]
  >();
  for (const ticket of ticketsInput) {
    if (!isValidIsoCalendarDate(ticket.outboundDate)) {
      logger.warn("Skipping UpSky v2 ticket with invalid outboundDate", {
        groupId: ticket.groupId,
        outboundDate: ticket.outboundDate,
      });
      continue;
    }
    if (ticket.outboundDate < todayPkt) {
      logger.warn("Skipping expired UpSky v2 ticket with outboundDate < todayPKT", {
        groupId: ticket.groupId,
        outboundDate: ticket.outboundDate,
        todayPkt,
      });
      continue;
    }

    const rawParts = ticket.sector
      .trim()
      .toUpperCase()
      .split(/[-/\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const originCode = normalizeCodeBound(rawParts[0], "OWN");
    const destinationCode = normalizeCodeBound(rawParts[1], "JED");
    const normalizedSector =
      rawParts
        .map((p) => resolveAirportIata(p) ?? p)
        .join("-")
        .slice(0, 64) || `${originCode}-${destinationCode}`;

    const airlineMeta = resolveAirlineMetadata(ticket.airline, [
      ticket.outboundFlight,
      ticket.returnFlight,
    ]);

    const rolloverReturn = resolveReturnDateWithRollover(
      ticket.outboundDate,
      ticket.returnDate,
    );
    if (ticket.isRoundTrip && !rolloverReturn.returnDate) {
      logger.warn("Skipping malformed round-trip UpSky v2 ticket missing valid returnDate", {
        groupId: ticket.groupId,
        outboundDate: ticket.outboundDate,
        returnDate: ticket.returnDate,
      });
      continue;
    }
    const isRoundTrip = Boolean(ticket.isRoundTrip && rolloverReturn.returnDate);

    const outboundTime = normalizeTo24hTime(ticket.outboundTime, 16);
    const returnTime = isRoundTrip
      ? normalizeTo24hTime(ticket.returnTime, 16)
      : null;

    const infantNet = toPositiveNetOrNull(ticket.infantFarePkr);
    const vendorExternalRef = `upsky-tix:${ticket.groupId}`.slice(0, 160);
    const candidateTicket = {
      vendorExternalRef,
      upstreamSource: (ticket.tabCategory ?? ticket.category).slice(0, 64),
      category: mapUpskyTicketCategory(ticket, originCode, destinationCode),
      isRoundTrip,
      originCode,
      destinationCode,
      sector: normalizedSector,
      airlineName: airlineMeta.airlineName.slice(0, 120),
      airlineIataCode: airlineMeta.airlineIataCode
        ? airlineMeta.airlineIataCode.slice(0, 3).toUpperCase()
        : null,
      outboundFlightNumber: (ticket.outboundFlight.trim() || "TBD").slice(0, 32),
      outboundDate: ticket.outboundDate,
      outboundTime,
      returnFlightNumber: isRoundTrip
        ? ((ticket.returnFlight?.trim() || null)?.slice(0, 32) ?? null)
        : null,
      returnDate: isRoundTrip ? rolloverReturn.returnDate : null,
      returnTime,
      isDirect: ticket.isDirect,
      stops: ticket.isDirect ? 0 : 1,
      baggage: formatTicketBaggage(ticket)?.slice(0, 160) ?? null,
      outboundBaggageKg: ticket.outboundBaggageKg,
      returnBaggageKg: ticket.returnBaggageKg,
      mealIncluded: ticket.mealIncluded,
      seatsAvailable: Math.min(
        2_000,
        Math.max(0, Math.round(ticket.seatsAvailable)),
      ),
      allowsChildren: true,
      allowsInfants: true,
      infantPolicy: infantNet !== null ? ("priced" as const) : ("on_call" as const),
      upstreamRefs: {
        groupId: ticket.groupId,
        agCode: ticket.agCode,
      },
      trueNetPkr: {
        adult: Math.round(ticket.adultFarePkr),
        child: toPositiveNetOrNull(ticket.childFarePkr),
        infant: infantNet,
      },
    };

    const parsedTicket =
      AlRamlahVendorSyncTicketV2Schema.safeParse(candidateTicket);
    if (!parsedTicket.success) {
      logger.warn("Skipping malformed UpSky v2 ticket row", {
        vendorExternalRef,
        issues: parsedTicket.error.issues.map(
          (i) => `${i.path.join(".")}: ${i.message}`,
        ),
      });
      continue;
    }

    const existing = ticketsByRef.get(vendorExternalRef);
    if (!existing || parsedTicket.data.seatsAvailable > existing.seatsAvailable) {
      ticketsByRef.set(vendorExternalRef, parsedTicket.data);
    }
  }
  const tickets = Array.from(ticketsByRef.values());

  const explicitCommissionInput =
    input.commissionAppliedPkr ?? input.upskyCommissionAppliedPkr;
  const effectiveCommissionMeta =
    explicitCommissionInput !== undefined
      ? Math.max(0, Math.round(explicitCommissionInput))
      : maxObservedCommission > 0
        ? maxObservedCommission
        : undefined;

  const allCommission =
    packages.length > 0 &&
    packages.every((p) => p.upstreamSource === "commission");
  const allNonCommission =
    packages.length > 0 &&
    packages.every((p) => p.upstreamSource === "non_commission");
  const inferredPriceBasis: "b2b_net" | "commission_gross" | "public_retail" | undefined =
    input.priceBasis ??
    (allCommission
      ? "commission_gross"
      : allNonCommission && effectiveCommissionMeta !== undefined
        ? "b2b_net"
        : undefined);

  const emitPortalMeta =
    packages.length > 0 &&
    (effectiveCommissionMeta !== undefined || inferredPriceBasis !== undefined);

  const calculatorCatalog = input.includeCalculatorCatalog
    ? {
        hotels: buildCalculatorCatalogHotels({
          sourcePackages: input.sourcePackages,
          rankedPackages: packagesInput,
          extraHotels: input.extraCatalogHotels,
        }),
      }
    : undefined;

  const pricingModel: AlRamlahVendorSyncPricingModelV2_1 =
    input.pricingModel ?? {
      priceBasis: inferredPriceBasis ?? "commission_gross",
      supportsCommissionDeduction: true,
      commissionAppliedPkr: effectiveCommissionMeta ?? 0,
      portalMarkupDetectedPkr: null,
      portalMarkupStrippedPkr: null,
      preDeductedDiscountPkr: null,
    };

  const fulfillmentPolicy: AlRamlahVendorSyncFulfillmentPolicyV2_1 =
    input.fulfillmentPolicy ?? {
      supplierTier: "direct",
      seatFulfillmentMode: "held_allotment",
      holdTtlMinutes: null,
      bankSettlementReady: true,
      warnings: [],
    };

  const candidate: AlRamlahVendorSyncPayloadV2 = {
    schemaVersion: ALRAMLAH_VENDOR_SYNC_SCHEMA_VERSION,
    vendor: "upsky",
    exportedAtIso: input.exportedAtIso ?? new Date().toISOString(),
    ...(input.authHealth ? { authHealth: input.authHealth } : {}),
    pricingModel,
    fulfillmentPolicy,
    ...(input.discountCanary ? { discountCanary: input.discountCanary } : {}),
    ...(emitPortalMeta
      ? {
          portalMeta: {
            ...(effectiveCommissionMeta !== undefined
              ? {
                  commissionAppliedPkr: effectiveCommissionMeta,
                  upskyCommissionAppliedPkr: effectiveCommissionMeta,
                }
              : {}),
            ...(inferredPriceBasis !== undefined
              ? { priceBasis: inferredPriceBasis }
              : {}),
          },
        }
      : {}),
    packages,
    tickets,
    ...(calculatorCatalog ? { calculatorCatalog } : {}),
    ...(input.reconciliation ? { reconciliation: input.reconciliation } : {}),
    ...(input.churnedExternalIds ? { churnedExternalIds: input.churnedExternalIds } : {}),
    ...(input.failedIds ? { failedIds: input.failedIds } : {}),
    ...(input.quarantineWarnings ? { quarantineWarnings: input.quarantineWarnings } : {}),
    ...(input.quarantinedItems ? { quarantinedItems: input.quarantinedItems } : {}),
  };

  return AlRamlahVendorSyncPayloadV2_1Schema.parse(candidate);
}

export const buildAlRamlahVendorSyncV2_1 = buildAlRamlahVendorSyncV2;

/**
 * Validates the target Al Ramlah Travels vendor-sync endpoint URL.
 * Permits ONLY localhost / 127.0.0.1 / https://alramlahtravels.com, and strictly forbids upsky.pk (CONST-SEC-01).
 */
export function assertAllowedAlRamlahSyncUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid ALRAMLAH_SYNC_URL: "${rawUrl}".`);
  }

  const host = parsed.hostname.toLowerCase();
  if (host === "upsky.pk" || host.endsWith(".upsky.pk")) {
    throw new Error(
      "CONST-SEC-01 violation: pushAlRamlahVendorSync must never target upsky.pk.",
    );
  }

  const isLoopback =
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    (host === "localhost" ||
      host === "127.0.0.1" ||
      host === "[::1]" ||
      host === "::1");
  const isAlRamlahHttps =
    parsed.protocol === "https:" &&
    (host === "alramlahtravels.com" || host.endsWith(".alramlahtravels.com"));

  if (!isLoopback && !isAlRamlahHttps) {
    throw new Error(
      `Forbidden ALRAMLAH_SYNC_URL origin "${parsed.origin}". Only http://localhost:..., http://127.0.0.1:..., or https://alramlahtravels.com/... are allowed.`,
    );
  }

  return parsed;
}

export interface PushAlRamlahConfigOverride {
  syncUrl?: string;
  syncToken?: string | null;
  credentialsFile?: string;
  fetchFn?: typeof fetch;
}

export interface PushAlRamlahVendorSyncResult {
  ok: boolean;
  status: number;
  syncUrl: string;
  schemaVersion: "al-ramlah-vendor-sync/v2.1";
  packagesPushed: number;
  ticketsPushed: number;
  pushedAtIso: string;
  response: unknown;
}

/**
 * Validates and POSTs an `al-ramlah-vendor-sync/v2` payload with Bearer auth to Al Ramlah Travels (OD-07).
 * Never targets upsky.pk (CONST-SEC-01) and scrubs Bearer/sync tokens from all logs and error messages (CONST-SEC-02).
 */
export async function pushAlRamlahVendorSync(
  payload: AlRamlahVendorSyncPayloadV2,
  configOverride?: PushAlRamlahConfigOverride,
): Promise<PushAlRamlahVendorSyncResult> {
  const validated = AlRamlahVendorSyncPayloadV2Schema.parse(payload);
  const loaded = loadAlRamlahSyncConfig(configOverride?.credentialsFile);

  const rawUrl = configOverride?.syncUrl ?? loaded.syncUrl;
  const validatedUrl = assertAllowedAlRamlahSyncUrl(rawUrl);

  const rawToken =
    configOverride?.syncToken !== undefined
      ? configOverride.syncToken
      : loaded.syncToken;
  const token = rawToken?.trim() ?? "";

  if (!token) {
    throw new Error(
      "Missing ALRAMLAH_SYNC_TOKEN. Set ALRAMLAH_SYNC_TOKEN in process.env or ~/.upsky-mcp/.env (outside Git) before pushing to Al Ramlah Travels.",
    );
  }

  const fetchImpl = configOverride?.fetchFn ?? globalThis.fetch;
  logger.info("Pushing al-ramlah-vendor-sync/v2 payload", {
    syncUrl: validatedUrl.origin + validatedUrl.pathname,
    packagesCount: validated.packages.length,
    ticketsCount: validated.tickets.length,
  });

  const res = await fetchImpl(validatedUrl.toString(), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(validated),
    signal: AbortSignal.timeout(60_000),
  });

  const rawText = await res.text();
  let parsedResponse: unknown = null;
  if (rawText.trim().length > 0) {
    try {
      parsedResponse = JSON.parse(rawText) as unknown;
    } catch {
      parsedResponse = { rawText };
    }
  }

  if (!res.ok) {
    const detail =
      typeof parsedResponse === "object" &&
      parsedResponse !== null &&
      "error" in parsedResponse
        ? String((parsedResponse as { error?: unknown }).error ?? rawText)
        : rawText || res.statusText;
    const safeMsg = redactSecrets(
      `Al Ramlah vendor-sync HTTP ${res.status}: ${detail}`,
      [token],
    );
    throw new Error(safeMsg);
  }

  return {
    ok: true,
    status: res.status,
    syncUrl: validatedUrl.toString(),
    schemaVersion: ALRAMLAH_VENDOR_SYNC_SCHEMA_VERSION,
    packagesPushed: validated.packages.length,
    ticketsPushed: validated.tickets.length,
    pushedAtIso: new Date().toISOString(),
    response: parsedResponse,
  };
}
