import { z } from "zod";
import {
  DAYS_OF_WEEK,
  ROUTE_PATTERNS,
  TIME_WINDOWS,
  matchesAirlineQuery,
  matchesSectorQuery,
  parseDepartureClockMinutes,
  type DayOfWeek,
  type RoutePattern,
  type TimeWindow,
} from "./aliases.js";
import {
  FamilyPaxSchema,
  MarkupSchema,
  ROOM_TIERS,
  RoomAllocationItemSchema,
  computeAllRoomTiersPricing,
  computeMixedRoomAllocationPricing,
  type AllRoomTierPricing,
  type MarkupConfig,
  type MixedRoomPricing,
  type PackageTab,
  type RoomTier,
  type RoomTierPricing,
} from "./pricing.js";
import type {
  FlightLeg,
  HotelStaySegment,
  UmrahHotelOption,
  UmrahPackageCard,
} from "../site/packages.js";

export const DISTANCE_BANDS = [
  "prime_le_500m",
  "near_501_600m",
  "walkable_601_800m",
  "extended_801_1200m",
  "shuttle_or_far",
  "unlisted_distance",
] as const;

export type DistanceBand = (typeof DISTANCE_BANDS)[number];

export const SORT_MODES = [
  "lowest_true_net",
  "distance_tier_then_price",
  "lowest_family_total",
  "nearest_haram",
  "earliest_departure",
  "best_value",
] as const;

export type SortMode = (typeof SORT_MODES)[number];

export const PackagesSearchFilterSchema = z.object({
  tab: z
    .enum(["both", "non_commission", "commission"])
    .default("both")
    .describe(
      "Portal tab filter. Defaults to 'both' so Non-Commission and Commission packages are ranked side by side on trueNetPkr (OD-04).",
    ),
  sector: z
    .string()
    .optional()
    .describe(
      "Origin-anchored route or city alias (e.g. 'LHE-JED-LHE', 'Lahore to Jeddah', 'Lahore', 'Pindi', 'ISB', 'Multan').",
    ),
  sectors: z
    .array(z.string())
    .optional()
    .describe(
      "Multi-sector OR filter (e.g. ['ISB', 'LHE'] or ['Rawalpindi', 'Lahore']).",
    ),
  originCity: z
    .string()
    .optional()
    .describe(
      "Departure city filter with alias support (e.g. 'Lahore', 'Islamabad', 'Rawalpindi', 'Pindi', 'Multan').",
    ),
  airline: z
    .string()
    .optional()
    .describe(
      "Airline name or 2-letter IATA alias (e.g. 'Saudia', 'SV', 'Airblue', 'PA', 'Flynas', 'XY').",
    ),
  airlines: z
    .array(z.string())
    .optional()
    .describe("Multi-airline OR filter (e.g. ['Saudia', 'Airblue'])."),
  departureDateFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Earliest departure date inclusive (YYYY-MM-DD)."),
  departureDateTo: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Latest departure date inclusive (YYYY-MM-DD)."),
  returnDateFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Earliest return flight date inclusive (YYYY-MM-DD)."),
  returnDateTo: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe(
      "Latest return flight date inclusive (YYYY-MM-DD), e.g. '2026-12-28' when leave/holidays end.",
    ),
  departureDaysOfWeek: z
    .array(z.enum(DAYS_OF_WEEK))
    .optional()
    .describe("Allowed departure weekdays (e.g. ['fri', 'sat', 'sun'] for weekend departures)."),
  outboundTimeWindows: z
    .array(z.enum(TIME_WINDOWS))
    .optional()
    .describe("Allowed outbound departure time windows ('morning' | 'afternoon' | 'evening' | 'late_night')."),
  excludeLateNightDeparture: z
    .boolean()
    .default(false)
    .describe("When true, excludes red-eye / late-night outbound departures between 23:00 and 04:59."),
  returnTimeWindows: z
    .array(z.enum(TIME_WINDOWS))
    .optional()
    .describe("Allowed return-leg departure windows ('morning' | 'afternoon' | 'evening' | 'late_night')."),
  excludeLateNightReturn: z
    .boolean()
    .default(false)
    .describe(
      "When true, excludes post-midnight / early-dawn return flights (23:00 to 05:59) so pilgrims avoid 1 AM hotel checkouts.",
    ),
  onlyDirectFlights: z
    .boolean()
    .default(false)
    .describe("When true, excludes connecting/stopover flights."),
  routePattern: z
    .enum(ROUTE_PATTERNS)
    .optional()
    .describe("Filter by landing/return pattern: 'makkah_first_jed', 'madinah_first_med', or 'madinah_return'."),
  requireTransport: z
    .boolean()
    .default(false)
    .describe("When true, only returns cards with an explicit data-transport route string."),
  durationDays: z
    .union([z.number().int().positive(), z.array(z.number().int().positive())])
    .optional()
    .describe("Exact duration in days (e.g. 15 or 21) or array of allowed durations."),
  minMakkahNights: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Minimum hotel nights in Makkah."),
  minMadinahNights: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Minimum hotel nights in Madinah (e.g. 8 or 9 for 40 Salah / Arbain)."),
  includeIncompleteStays: z
    .boolean()
    .default(false)
    .describe(
      "When false (default), excludes incomplete or Makkah-only supplier rows such as Madinah='—' or missing nights (UPV596:677).",
    ),
  roomType: z
    .enum(ROOM_TIERS)
    .default("quad")
    .describe("Primary room tier ('sharing' | 'quint' | 'quad' | 'triple' | 'double'). Ignored if roomTypes is provided."),
  roomTypes: z
    .array(z.enum(ROOM_TIERS))
    .optional()
    .describe(
      "Multi-room OR filter (e.g. ['double', 'sharing']). Matches an option if ANY listed room tier satisfies availability and budget, returning perTierMatchCounts and nearMisses.",
    ),
  roomAllocations: z
    .array(RoomAllocationItemSchema)
    .optional()
    .describe(
      "Optional split-room group allocation (e.g. [{ tier: 'triple', beds: 3 }, { tier: 'double', beds: 2 }]) for multi-room family pricing.",
    ),
  includeOnRequest: z
    .boolean()
    .default(false)
    .describe("When true, includes options whose selected roomType is 0 / 'On Request' at the bottom of results."),
  minTrueNetPkr: z
    .number()
    .positive()
    .optional()
    .describe("Minimum per-person wholesale True-Net PKR floor (e.g. 350000 for VIP/5-star packages)."),
  maxTrueNetPkr: z
    .number()
    .positive()
    .optional()
    .describe("Maximum per-person wholesale True-Net PKR on the matching room tier."),
  minRetailPkr: z
    .number()
    .positive()
    .optional()
    .describe("Minimum per-person Retail PKR floor."),
  maxRetailPkr: z
    .number()
    .positive()
    .optional()
    .describe("Maximum per-person Retail PKR (after markup) on the matching room tier."),
  clientBudgetPkr: z
    .number()
    .positive()
    .optional()
    .describe(
      "Pilgrim's per-person retail budget ceiling in PKR (e.g. 300000). Combined with minMarginPerPersonPkr to cap wholesale net at clientBudgetPkr - minMarginPerPersonPkr.",
    ),
  minMarginPerPersonPkr: z
    .number()
    .min(0)
    .default(0)
    .describe(
      "Minimum Al Ramlah Travels profit per person in PKR beneath clientBudgetPkr (auto-applied as fixed_pkr markup when markup.type is 'none').",
    ),
  minSeats: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Minimum remaining airline seats required. Defaults automatically to allocated beds or adults + children."),
  preferredDistanceM: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "Preferred walking distance target in meters (e.g. 500) ranked ahead of fallback bands when sortBy='distance_tier_then_price'.",
    ),
  maxMakkahDistanceM: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Maximum walking distance from Masjid al-Haram in Makkah (meters, e.g. 800)."),
  maxMadinahDistanceM: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Maximum walking distance from Masjid an-Nabawi in Madinah (meters, e.g. 800)."),
  includeUnknownDistance: z
    .boolean()
    .default(false)
    .describe("When true, retains hotel options where UpSky omitted distance text instead of dropping them on max distance filters."),
  excludeShuttle: z
    .boolean()
    .default(false)
    .describe("When true, excludes hotel pairs marked '(Shuttle)' in Makkah or Madinah."),
  minOutboundBaggageKg: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Minimum outbound-leg checked baggage allowance in KG."),
  minReturnBaggageKg: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Minimum return-leg checked baggage allowance in KG (e.g. 46 for Saudia)."),
  hotelQuery: z
    .string()
    .optional()
    .describe(
      "Case-insensitive hotel query across Makkah/Madinah (comma or '+' separated terms are matched as AND, e.g. 'Blora, Rou Khair').",
    ),
  makkahHotelQuery: z
    .string()
    .optional()
    .describe("Case-insensitive substring required specifically in the Makkah hotel name."),
  madinahHotelQuery: z
    .string()
    .optional()
    .describe("Case-insensitive substring required specifically in the Madinah hotel name."),
  excludeHotelQuery: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .describe(
      "Blacklisted hotel substring or array of substrings excluded across Makkah and Madinah (e.g. 'Jafria').",
    ),
  commissionPerPersonPkr: z
    .number()
    .min(0)
    .default(0)
    .describe(
      "Agent commission per bed-occupying pax deducted ONLY from 'commission' tab packages to compute trueNetPkr (CONST-DOM-01).",
    ),
  markup: MarkupSchema.default({ type: "none", value: 0 }),
  pax: FamilyPaxSchema.default({
    adults: 1,
    children: 0,
    infants: 0,
    infantPricePkr: 0,
  }),
  sortBy: z.enum(SORT_MODES).default("lowest_true_net"),
  groupByFlightCard: z
    .boolean()
    .default(false)
    .describe("When true, populates flightGroups grouping matching hotel rows under their shared flight schedule."),
  limit: z
    .number()
    .int()
    .min(0)
    .max(50000)
    .default(50)
    .describe("Maximum number of ranked options to return (0 returns all matched options without slicing)."),
  refresh: z
    .boolean()
    .default(false)
    .describe("Set true to bypass the 180s in-memory portal snapshot cache."),
});

export type PackagesSearchFilter = z.input<typeof PackagesSearchFilterSchema>;

export interface RankedPackageOption {
  optionKey: string;
  packageId: string;
  packageCode: string;
  hotelOptionId: string;
  entryNo: string | null;
  tab: PackageTab;
  durationDays: number;
  airline: string;
  sector: string;
  routePattern: RoutePattern;
  departureDate: string;
  departureDayOfWeek: DayOfWeek | null;
  outboundTimeWindow: TimeWindow | null;
  returnTimeWindow: TimeWindow | null;
  returnDate: string | null;
  seatsAvailable: number;
  lowSeatWarning: boolean;
  transportRoute: string | null;
  includesTransport?: boolean;
  outboundLeg: FlightLeg | null;
  returnLeg: FlightLeg | null;
  makkahHotel: string;
  makkahDistanceM: number | null;
  makkahNights: number | null;
  makkahShuttle: boolean;
  madinahHotel: string;
  madinahDistanceM: number | null;
  madinahNights: number | null;
  madinahShuttle: boolean;
  totalHotelNights: number | null;
  isMakkahOnly: boolean;
  isCompleteDualHaramStay: boolean;
  stays?: HotelStaySegment[];
  dataWarnings: string[];
  totalHaramDistanceM: number | null;
  distanceBand: DistanceBand;
  matchedRoomTypes: RoomTier[];
  selectedRoomType: RoomTier;
  selectedPricing: RoomTierPricing;
  allRoomPricing: AllRoomTierPricing;
  mixedRoomPricing?: MixedRoomPricing;
}

export interface NearMissOption {
  optionKey: string;
  packageCode: string;
  tier: RoomTier;
  tab: PackageTab;
  airline: string;
  sector: string;
  departureDate: string;
  returnDate: string | null;
  seatsAvailable: number;
  makkahHotel: string;
  makkahDistanceM: number | null;
  madinahHotel: string;
  madinahDistanceM: number | null;
  trueNetPkr: number;
  retailUnitPkr: number;
  missReasons: string[];
}

export interface FlightGroupedPackage {
  packageId: string;
  packageCode: string;
  tab: PackageTab;
  durationDays: number;
  airline: string;
  sector: string;
  routePattern: RoutePattern;
  departureDate: string;
  returnDate: string | null;
  seatsAvailable: number;
  lowSeatWarning: boolean;
  outboundLeg: FlightLeg | null;
  returnLeg: FlightLeg | null;
  matchedHotelOptionsCount: number;
  hotelOptions: RankedPackageOption[];
}

function normalizeDistanceSum(opt: UmrahHotelOption): number | null {
  if (opt.makkahDistanceM === null && opt.madinahDistanceM === null) return null;
  return (opt.makkahDistanceM ?? 2_000) + (opt.madinahDistanceM ?? 2_000);
}

export function classifyDistanceBand(opt: UmrahHotelOption): {
  band: DistanceBand;
  rankOrder: number;
  maxKnownDistanceM: number | null;
} {
  if (opt.makkahShuttle || opt.madinahShuttle) {
    const maxKnown =
      opt.makkahDistanceM !== null || opt.madinahDistanceM !== null
        ? Math.max(opt.makkahDistanceM ?? 0, opt.madinahDistanceM ?? 0)
        : null;
    return { band: "shuttle_or_far", rankOrder: 5, maxKnownDistanceM: maxKnown };
  }
  if (opt.makkahDistanceM === null && opt.madinahDistanceM === null) {
    return { band: "unlisted_distance", rankOrder: 4, maxKnownDistanceM: null };
  }
  const maxD = Math.max(opt.makkahDistanceM ?? 0, opt.madinahDistanceM ?? 0);
  if (maxD <= 500) {
    return { band: "prime_le_500m", rankOrder: 0, maxKnownDistanceM: maxD };
  }
  if (maxD <= 600) {
    return { band: "near_501_600m", rankOrder: 1, maxKnownDistanceM: maxD };
  }
  if (maxD <= 800) {
    return { band: "walkable_601_800m", rankOrder: 2, maxKnownDistanceM: maxD };
  }
  if (maxD <= 1_200) {
    return { band: "extended_801_1200m", rankOrder: 3, maxKnownDistanceM: maxD };
  }
  return { band: "shuttle_or_far", rankOrder: 5, maxKnownDistanceM: maxD };
}

function minDefined(a?: number, b?: number): number | undefined {
  if (a !== undefined && b !== undefined) return Math.min(a, b);
  return a ?? b;
}

function isLateNightOrEarlyDawnReturn(
  returnTime: string | undefined,
  returnWindow: TimeWindow | null,
): boolean {
  if (returnWindow === "late_night") return true;
  const mins = parseDepartureClockMinutes(returnTime);
  return mins !== null && (mins >= 1380 || mins < 360); // 23:00 .. 05:59
}

export function searchAndRankPackageOptions(
  packages: UmrahPackageCard[],
  rawFilters: PackagesSearchFilter = {},
): {
  totalCardsScanned: number;
  totalHotelOptionsScanned: number;
  excludedIncompleteCount: number;
  matchedCount: number;
  effectiveMarkup: MarkupConfig;
  perTierMatchCounts: Partial<Record<RoomTier, number>>;
  distanceBandCounts: Partial<Record<DistanceBand, number>>;
  advisories: string[];
  nearMisses: NearMissOption[];
  flightGroups?: FlightGroupedPackage[];
  results: RankedPackageOption[];
} {
  const f = PackagesSearchFilterSchema.parse(rawFilters);
  const targetTiers: RoomTier[] =
    f.roomTypes && f.roomTypes.length > 0
      ? Array.from(new Set(f.roomTypes))
      : [f.roomType];

  const effectiveMarkup: MarkupConfig =
    f.markup.type === "none" && f.minMarginPerPersonPkr > 0
      ? { type: "fixed_pkr", value: f.minMarginPerPersonPkr }
      : f.markup;

  const budgetWholesaleCap =
    f.clientBudgetPkr !== undefined
      ? Math.max(0, f.clientBudgetPkr - f.minMarginPerPersonPkr)
      : undefined;
  const effectiveMaxNetPkr = minDefined(f.maxTrueNetPkr, budgetWholesaleCap);
  const effectiveMaxRetailPkr = minDefined(f.maxRetailPkr, f.clientBudgetPkr);

  const allocatedBeds =
    f.roomAllocations && f.roomAllocations.length > 0
      ? f.roomAllocations.reduce((acc, item) => acc + item.beds, 0)
      : null;
  const seatsRequired =
    f.minSeats ?? allocatedBeds ?? f.pax.adults + f.pax.children;

  const allowedDurations =
    f.durationDays === undefined
      ? null
      : Array.isArray(f.durationDays)
        ? new Set(f.durationDays)
        : new Set([f.durationDays]);

  const allowedWeekdays = f.departureDaysOfWeek
    ? new Set(f.departureDaysOfWeek)
    : null;
  const allowedTimeWindows = f.outboundTimeWindows
    ? new Set(f.outboundTimeWindows)
    : null;
  const allowedReturnWindows = f.returnTimeWindows
    ? new Set(f.returnTimeWindows)
    : null;

  const excludedHotelTerms = (
    f.excludeHotelQuery === undefined
      ? []
      : Array.isArray(f.excludeHotelQuery)
        ? f.excludeHotelQuery
        : [f.excludeHotelQuery]
  )
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const hotelAndTokens = f.hotelQuery
    ? f.hotelQuery
        .split(/[,+]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    : [];

  const perTierMatchCounts: Partial<Record<RoomTier, number>> = {};
  for (const t of targetTiers) perTierMatchCounts[t] = 0;
  const distanceBandCounts: Partial<Record<DistanceBand, number>> = {};

  let totalHotelOptionsScanned = 0;
  let excludedIncompleteCount = 0;
  const candidates: Array<{
    item: RankedPackageOption;
    bandOrder: number;
    maxKnownDist: number | null;
  }> = [];

  const flightEligibleCards: UmrahPackageCard[] = [];

  for (const card of packages) {
    totalHotelOptionsScanned += card.hotelOptions.length;

    if (f.tab !== "both" && card.tab !== f.tab) continue;

    if (
      !matchesSectorQuery(
        card.sector,
        [
          card.outboundLeg?.fromCity ?? "",
          card.outboundLeg?.toCity ?? "",
          card.returnLeg?.fromCity ?? "",
          card.returnLeg?.toCity ?? "",
        ],
        f.sector,
        f.sectors,
      )
    ) {
      continue;
    }

    if (f.originCity) {
      const originCode = card.sector.split("-")[0] ?? "";
      if (
        !matchesSectorQuery(
          originCode,
          [card.outboundLeg?.fromCity ?? ""],
          f.originCity,
        )
      ) {
        continue;
      }
    }

    if (
      !matchesAirlineQuery(
        card.airline,
        [
          card.outboundLeg?.flightNumber ?? "",
          card.returnLeg?.flightNumber ?? "",
        ],
        f.airline,
        f.airlines,
      )
    ) {
      continue;
    }

    if (f.departureDateFrom && card.departureDate < f.departureDateFrom) continue;
    if (f.departureDateTo && card.departureDate > f.departureDateTo) continue;
    if (
      f.returnDateFrom &&
      (!card.returnDate || card.returnDate < f.returnDateFrom)
    ) {
      continue;
    }
    if (
      f.returnDateTo &&
      (!card.returnDate || card.returnDate > f.returnDateTo)
    ) {
      continue;
    }

    if (
      allowedWeekdays &&
      (!card.departureDayOfWeek || !allowedWeekdays.has(card.departureDayOfWeek))
    ) {
      continue;
    }

    const outWindow = card.outboundLeg?.departureTimeWindow ?? null;
    if (f.excludeLateNightDeparture && outWindow === "late_night") continue;
    if (allowedTimeWindows && (!outWindow || !allowedTimeWindows.has(outWindow))) {
      continue;
    }

    const retWindow = card.returnLeg?.departureTimeWindow ?? null;
    if (
      f.excludeLateNightReturn &&
      isLateNightOrEarlyDawnReturn(card.returnLeg?.departureTime, retWindow)
    ) {
      continue;
    }
    if (
      allowedReturnWindows &&
      (!retWindow || !allowedReturnWindows.has(retWindow))
    ) {
      continue;
    }

    if (f.onlyDirectFlights) {
      const outDirect = card.outboundLeg?.isDirect ?? true;
      const retDirect = card.returnLeg?.isDirect ?? true;
      if (!outDirect || !retDirect) continue;
    }

    if (f.routePattern && card.routePattern !== f.routePattern) continue;
    if (f.requireTransport && !card.transportRoute) continue;
    if (allowedDurations && !allowedDurations.has(card.durationDays)) continue;
    if (card.seatsAvailable < seatsRequired) continue;
    if (
      f.minOutboundBaggageKg !== undefined &&
      (card.outboundLeg?.baggageKg ?? 0) < f.minOutboundBaggageKg
    ) {
      continue;
    }
    if (
      f.minReturnBaggageKg !== undefined &&
      (card.returnLeg?.baggageKg ?? 0) < f.minReturnBaggageKg
    ) {
      continue;
    }

    flightEligibleCards.push(card);

    for (const opt of card.hotelOptions) {
      if (!f.includeIncompleteStays && !opt.isCompleteDualHaramStay) {
        excludedIncompleteCount++;
        continue;
      }
      if (
        f.minMakkahNights !== undefined &&
        (opt.makkahNights === null || opt.makkahNights < f.minMakkahNights)
      ) {
        continue;
      }
      if (
        f.minMadinahNights !== undefined &&
        (opt.madinahNights === null || opt.madinahNights < f.minMadinahNights)
      ) {
        continue;
      }
      if (f.excludeShuttle && (opt.makkahShuttle || opt.madinahShuttle)) {
        continue;
      }
      if (f.maxMakkahDistanceM !== undefined) {
        if (opt.makkahDistanceM === null) {
          if (!f.includeUnknownDistance) continue;
        } else if (opt.makkahDistanceM > f.maxMakkahDistanceM) {
          continue;
        }
      }
      if (f.maxMadinahDistanceM !== undefined) {
        if (opt.madinahDistanceM === null) {
          if (!f.includeUnknownDistance && !opt.isMakkahOnly) continue;
        } else if (opt.madinahDistanceM > f.maxMadinahDistanceM) {
          continue;
        }
      }

      const makkahLower = opt.makkahHotel.toLowerCase();
      const madinahLower = opt.madinahHotel.toLowerCase();
      const combinedHotels = `${makkahLower} ${madinahLower}`;

      if (
        f.makkahHotelQuery &&
        !makkahLower.includes(f.makkahHotelQuery.trim().toLowerCase())
      ) {
        continue;
      }
      if (
        f.madinahHotelQuery &&
        !madinahLower.includes(f.madinahHotelQuery.trim().toLowerCase())
      ) {
        continue;
      }
      if (
        hotelAndTokens.length > 0 &&
        !hotelAndTokens.every((tok) => combinedHotels.includes(tok))
      ) {
        continue;
      }
      if (
        excludedHotelTerms.length > 0 &&
        excludedHotelTerms.some((bad) => combinedHotels.includes(bad))
      ) {
        continue;
      }

      const allRoomPricing = computeAllRoomTiersPricing({
        basePrices: opt.basePricesPkr,
        tab: card.tab,
        commissionPerPersonPkr: f.commissionPerPersonPkr,
        markup: effectiveMarkup,
        pax: f.pax,
      });

      const mixedRoomPricing =
        f.roomAllocations && f.roomAllocations.length > 0
          ? computeMixedRoomAllocationPricing({
              allRoomPricing,
              allocations: f.roomAllocations,
              infants: f.pax.infants,
              infantPricePkr: f.pax.infantPricePkr,
            })
          : undefined;

      if (
        mixedRoomPricing &&
        !f.includeOnRequest &&
        mixedRoomPricing.status === "On Request"
      ) {
        continue;
      }

      const matchedRoomTypes: RoomTier[] = [];
      for (const tier of targetTiers) {
        const p = allRoomPricing[tier];
        if (!f.includeOnRequest && p.status === "On Request") continue;
        if (
          f.minTrueNetPkr !== undefined &&
          (p.trueNetPkr === null || p.trueNetPkr < f.minTrueNetPkr)
        ) {
          continue;
        }
        if (
          effectiveMaxNetPkr !== undefined &&
          p.trueNetPkr !== null &&
          p.trueNetPkr > effectiveMaxNetPkr
        ) {
          continue;
        }
        if (
          f.minRetailPkr !== undefined &&
          (p.retailUnitPkr === null || p.retailUnitPkr < f.minRetailPkr)
        ) {
          continue;
        }
        if (
          effectiveMaxRetailPkr !== undefined &&
          p.retailUnitPkr !== null &&
          p.retailUnitPkr > effectiveMaxRetailPkr
        ) {
          continue;
        }
        matchedRoomTypes.push(tier);
      }

      if (matchedRoomTypes.length === 0) continue;

      for (const t of matchedRoomTypes) {
        perTierMatchCounts[t] = (perTierMatchCounts[t] ?? 0) + 1;
      }

      const selectedRoomType = [...matchedRoomTypes].sort((a, b) => {
        const aP = allRoomPricing[a].trueNetPkr ?? Number.MAX_SAFE_INTEGER;
        const bP = allRoomPricing[b].trueNetPkr ?? Number.MAX_SAFE_INTEGER;
        return aP - bP;
      })[0]!;
      const selectedPricing = allRoomPricing[selectedRoomType];

      const { band, rankOrder, maxKnownDistanceM } = classifyDistanceBand(opt);
      distanceBandCounts[band] = (distanceBandCounts[band] ?? 0) + 1;

      candidates.push({
        bandOrder: rankOrder,
        maxKnownDist: maxKnownDistanceM,
        item: {
          optionKey: `${card.packageId}:${opt.hotelOptionId}`,
          packageId: card.packageId,
          packageCode: opt.packageCode || card.packageCode,
          hotelOptionId: opt.hotelOptionId,
          entryNo: opt.entryNo,
          tab: card.tab,
          durationDays: card.durationDays,
          airline: card.airline,
          sector: card.sector,
          routePattern: card.routePattern,
          departureDate: card.departureDate,
          departureDayOfWeek: card.departureDayOfWeek,
          outboundTimeWindow: outWindow,
          returnTimeWindow: retWindow,
          returnDate: card.returnDate,
          seatsAvailable: card.seatsAvailable,
          lowSeatWarning: card.seatsAvailable <= seatsRequired + 2,
          transportRoute: card.transportRoute,
          ...(card.includesTransport !== undefined
            ? { includesTransport: card.includesTransport }
            : {}),
          outboundLeg: card.outboundLeg,
          returnLeg: card.returnLeg,
          makkahHotel: opt.makkahHotel,
          makkahDistanceM: opt.makkahDistanceM,
          makkahNights: opt.makkahNights,
          makkahShuttle: opt.makkahShuttle,
          madinahHotel: opt.madinahHotel,
          madinahDistanceM: opt.madinahDistanceM,
          madinahNights: opt.madinahNights,
          madinahShuttle: opt.madinahShuttle,
          totalHotelNights: opt.totalHotelNights,
          isMakkahOnly: opt.isMakkahOnly,
          isCompleteDualHaramStay: opt.isCompleteDualHaramStay,
          ...(opt.stays && opt.stays.length > 0 ? { stays: opt.stays } : {}),
          dataWarnings: opt.dataWarnings,
          totalHaramDistanceM: normalizeDistanceSum(opt),
          distanceBand: band,
          matchedRoomTypes,
          selectedRoomType,
          selectedPricing,
          allRoomPricing,
          ...(mixedRoomPricing ? { mixedRoomPricing } : {}),
        },
      });
    }
  }

  const INF = Number.MAX_SAFE_INTEGER;

  candidates.sort((left, right) => {
    const a = left.item;
    const b = right.item;
    const aNet = a.selectedPricing.trueNetPkr ?? INF;
    const bNet = b.selectedPricing.trueNetPkr ?? INF;
    const aFam =
      a.mixedRoomPricing?.totalRetailPkr ??
      a.selectedPricing.familyRetailTotalPkr ??
      INF;
    const bFam =
      b.mixedRoomPricing?.totalRetailPkr ??
      b.selectedPricing.familyRetailTotalPkr ??
      INF;
    const aDist = a.totalHaramDistanceM ?? 10_000;
    const bDist = b.totalHaramDistanceM ?? 10_000;

    if (f.sortBy === "distance_tier_then_price") {
      const aPreferred =
        f.preferredDistanceM !== undefined &&
        left.maxKnownDist !== null &&
        left.maxKnownDist <= f.preferredDistanceM &&
        !a.makkahShuttle &&
        !a.madinahShuttle
          ? -1
          : left.bandOrder;
      const bPreferred =
        f.preferredDistanceM !== undefined &&
        right.maxKnownDist !== null &&
        right.maxKnownDist <= f.preferredDistanceM &&
        !b.makkahShuttle &&
        !b.madinahShuttle
          ? -1
          : right.bandOrder;
      if (aPreferred !== bPreferred) return aPreferred - bPreferred;
      if (aNet !== bNet) return aNet - bNet;
      if (aDist !== bDist) return aDist - bDist;
      return a.optionKey.localeCompare(b.optionKey);
    }

    if (f.sortBy === "lowest_family_total") {
      if (aFam !== bFam) return aFam - bFam;
      if (aDist !== bDist) return aDist - bDist;
      const depCmp = a.departureDate.localeCompare(b.departureDate);
      return depCmp !== 0 ? depCmp : a.optionKey.localeCompare(b.optionKey);
    }

    if (f.sortBy === "nearest_haram") {
      if (aDist !== bDist) return aDist - bDist;
      if (aNet !== bNet) return aNet - bNet;
      const depCmp = a.departureDate.localeCompare(b.departureDate);
      return depCmp !== 0 ? depCmp : a.optionKey.localeCompare(b.optionKey);
    }

    if (f.sortBy === "earliest_departure") {
      const cmp = a.departureDate.localeCompare(b.departureDate);
      if (cmp !== 0) return cmp;
      if (aNet !== bNet) return aNet - bNet;
      return a.optionKey.localeCompare(b.optionKey);
    }

    if (f.sortBy === "best_value") {
      const aScore =
        aNet === INF
          ? INF
          : aNet + aDist * 15 - (a.returnLeg?.baggageKg ?? 20) * 300;
      const bScore =
        bNet === INF
          ? INF
          : bNet + bDist * 15 - (b.returnLeg?.baggageKg ?? 20) * 300;
      if (aScore !== bScore) return aScore - bScore;
      if (aNet !== bNet) return aNet - bNet;
      return a.optionKey.localeCompare(b.optionKey);
    }

    if (aNet !== bNet) return aNet - bNet;
    if (aDist !== bDist) return aDist - bDist;
    const depCmp = a.departureDate.localeCompare(b.departureDate);
    return depCmp !== 0 ? depCmp : a.optionKey.localeCompare(b.optionKey);
  });

  const advisories: string[] = [];
  if (excludedIncompleteCount > 0) {
    advisories.push(
      `Excluded ${excludedIncompleteCount} incomplete/Makkah-only supplier hotel row(s) (pass includeIncompleteStays=true to inspect).`,
    );
  }
  if (targetTiers.includes("quint") && (perTierMatchCounts.quint ?? 0) === 0) {
    advisories.push(
      "Quint (5-bed) rooms are not listed on UpSky Full Umrah Packages; for 5 pilgrims use roomTypes=['sharing'] (5 beds) or roomAllocations=[{tier:'triple',beds:3},{tier:'double',beds:2}].",
    );
  }

  const zeroMatchTiers = targetTiers.filter(
    (t) => (perTierMatchCounts[t] ?? 0) === 0,
  );
  const nearMisses: NearMissOption[] = [];

  if (zeroMatchTiers.length > 0) {
    const rawMisses: Array<{ penalty: number; item: NearMissOption }> = [];
    for (const card of flightEligibleCards) {
      for (const opt of card.hotelOptions) {
        if (!f.includeIncompleteStays && !opt.isCompleteDualHaramStay) continue;

        const allPricing = computeAllRoomTiersPricing({
          basePrices: opt.basePricesPkr,
          tab: card.tab,
          commissionPerPersonPkr: f.commissionPerPersonPkr,
          markup: effectiveMarkup,
          pax: f.pax,
        });

        for (const tier of zeroMatchTiers) {
          const p = allPricing[tier];
          if (
            p.status === "On Request" ||
            p.trueNetPkr === null ||
            p.retailUnitPkr === null
          ) {
            continue;
          }

          const reasons: string[] = [];
          let penalty = 0;

          const combinedLower = `${opt.makkahHotel} ${opt.madinahHotel}`.toLowerCase();
          if (
            excludedHotelTerms.length > 0 &&
            excludedHotelTerms.some((bad) => combinedLower.includes(bad))
          ) {
            reasons.push("Excluded by hotel blacklist");
            penalty += 20_000;
          }
          if (f.excludeShuttle && (opt.makkahShuttle || opt.madinahShuttle)) {
            reasons.push("Uses shuttle hotel");
            penalty += 25_000;
          }
          if (
            f.minMadinahNights !== undefined &&
            (opt.madinahNights === null || opt.madinahNights < f.minMadinahNights)
          ) {
            reasons.push(
              `Madinah stay is ${opt.madinahNights ?? 0} nights (< ${f.minMadinahNights} nights requested)`,
            );
            penalty += 15_000;
          }
          if (
            f.maxMakkahDistanceM !== undefined &&
            opt.makkahDistanceM !== null &&
            opt.makkahDistanceM > f.maxMakkahDistanceM
          ) {
            const overM = opt.makkahDistanceM - f.maxMakkahDistanceM;
            reasons.push(
              `Makkah hotel is ${opt.makkahDistanceM}m (+${overM}m over ${f.maxMakkahDistanceM}m limit)`,
            );
            penalty += overM * 25;
          }
          if (
            f.maxMadinahDistanceM !== undefined &&
            opt.madinahDistanceM !== null &&
            opt.madinahDistanceM > f.maxMadinahDistanceM
          ) {
            const overM = opt.madinahDistanceM - f.maxMadinahDistanceM;
            reasons.push(
              `Madinah hotel is ${opt.madinahDistanceM}m (+${overM}m over ${f.maxMadinahDistanceM}m limit)`,
            );
            penalty += overM * 25;
          }
          if (f.minTrueNetPkr !== undefined && p.trueNetPkr < f.minTrueNetPkr) {
            const under = f.minTrueNetPkr - p.trueNetPkr;
            reasons.push(
              `True-Net PKR ${p.trueNetPkr.toLocaleString()} is below floor by PKR ${under.toLocaleString()}`,
            );
            penalty += under;
          }
          if (
            effectiveMaxNetPkr !== undefined &&
            p.trueNetPkr > effectiveMaxNetPkr
          ) {
            const overPkr = p.trueNetPkr - effectiveMaxNetPkr;
            reasons.push(
              `True-Net PKR ${p.trueNetPkr.toLocaleString()} exceeds wholesale cap by PKR ${overPkr.toLocaleString()}`,
            );
            penalty += overPkr;
          } else if (
            effectiveMaxRetailPkr !== undefined &&
            p.retailUnitPkr > effectiveMaxRetailPkr
          ) {
            const overPkr = p.retailUnitPkr - effectiveMaxRetailPkr;
            reasons.push(
              `Retail PKR ${p.retailUnitPkr.toLocaleString()} exceeds budget by PKR ${overPkr.toLocaleString()}`,
            );
            penalty += overPkr;
          }

          if (reasons.length > 0) {
            rawMisses.push({
              penalty,
              item: {
                optionKey: `${card.packageId}:${opt.hotelOptionId}`,
                packageCode: opt.packageCode || card.packageCode,
                tier,
                tab: card.tab,
                airline: card.airline,
                sector: card.sector,
                departureDate: card.departureDate,
                returnDate: card.returnDate,
                seatsAvailable: card.seatsAvailable,
                makkahHotel: opt.makkahHotel,
                makkahDistanceM: opt.makkahDistanceM,
                madinahHotel: opt.madinahHotel,
                madinahDistanceM: opt.madinahDistanceM,
                trueNetPkr: p.trueNetPkr,
                retailUnitPkr: p.retailUnitPkr,
                missReasons: reasons,
              },
            });
          }
        }
      }
    }

    rawMisses.sort((a, b) => a.penalty - b.penalty);
    nearMisses.push(...rawMisses.slice(0, 5).map((m) => m.item));
  }

  const limitedCandidates =
    f.limit === 0 ? candidates : candidates.slice(0, f.limit);
  const slicedResults = limitedCandidates.map((c) => c.item);

  let flightGroups: FlightGroupedPackage[] | undefined;
  if (f.groupByFlightCard) {
    const groupMap = new Map<string, FlightGroupedPackage>();
    for (const opt of slicedResults) {
      let group = groupMap.get(opt.packageId);
      if (!group) {
        group = {
          packageId: opt.packageId,
          packageCode: opt.packageCode,
          tab: opt.tab,
          durationDays: opt.durationDays,
          airline: opt.airline,
          sector: opt.sector,
          routePattern: opt.routePattern,
          departureDate: opt.departureDate,
          returnDate: opt.returnDate,
          seatsAvailable: opt.seatsAvailable,
          lowSeatWarning: opt.lowSeatWarning,
          outboundLeg: opt.outboundLeg,
          returnLeg: opt.returnLeg,
          matchedHotelOptionsCount: 0,
          hotelOptions: [],
        };
        groupMap.set(opt.packageId, group);
      }
      group.hotelOptions.push(opt);
      group.matchedHotelOptionsCount = group.hotelOptions.length;
    }
    flightGroups = Array.from(groupMap.values());
  }

  return {
    totalCardsScanned: packages.length,
    totalHotelOptionsScanned,
    excludedIncompleteCount,
    matchedCount: candidates.length,
    effectiveMarkup,
    perTierMatchCounts,
    distanceBandCounts,
    advisories,
    nearMisses,
    ...(flightGroups ? { flightGroups } : {}),
    results: slicedResults,
  };
}

export interface SingleTierCrossTabComparison {
  roomType: RoomTier;
  bestNonCommission: RankedPackageOption | null;
  bestCommission: RankedPackageOption | null;
  winnerTab: PackageTab | "tie" | "insufficient_data";
  trueNetSavingsPerPersonPkr: number | null;
  familyTrueNetSavingsPkr: number | null;
  explanation: string;
}

export interface CrossTabComparisonSummary extends SingleTierCrossTabComparison {
  perTierComparisons?: SingleTierCrossTabComparison[];
}

function compareSingleTierOrAllocation(
  packages: UmrahPackageCard[],
  rawFilters: Omit<PackagesSearchFilter, "tab">,
  tierOverride?: RoomTier,
): SingleTierCrossTabComparison {
  const effectiveFilters: Omit<PackagesSearchFilter, "tab"> = tierOverride
    ? { ...rawFilters, roomType: tierOverride, roomTypes: undefined }
    : { ...rawFilters, roomTypes: undefined };

  const parsed = PackagesSearchFilterSchema.parse({
    ...effectiveFilters,
    tab: "both",
  });

  const useMixed = Boolean(
    parsed.roomAllocations && parsed.roomAllocations.length > 0,
  );
  const sortMode: SortMode = useMixed
    ? "lowest_family_total"
    : "lowest_true_net";

  const nonComm =
    searchAndRankPackageOptions(packages, {
      ...effectiveFilters,
      tab: "non_commission",
      sortBy: sortMode,
      limit: 1,
    }).results[0] ?? null;

  const comm =
    searchAndRankPackageOptions(packages, {
      ...effectiveFilters,
      tab: "commission",
      sortBy: sortMode,
      limit: 1,
    }).results[0] ?? null;

  if (useMixed) {
    const ncTotal = nonComm?.mixedRoomPricing?.totalTrueNetPkr ?? null;
    const cTotal = comm?.mixedRoomPricing?.totalTrueNetPkr ?? null;
    const beds =
      nonComm?.mixedRoomPricing?.totalBedsAndSeats ??
      comm?.mixedRoomPricing?.totalBedsAndSeats ??
      parsed.pax.adults + parsed.pax.children;

    if (ncTotal === null || cTotal === null) {
      return {
        roomType: parsed.roomType,
        bestNonCommission: nonComm,
        bestCommission: comm,
        winnerTab:
          ncTotal !== null
            ? "non_commission"
            : cTotal !== null
              ? "commission"
              : "insufficient_data",
        trueNetSavingsPerPersonPkr: null,
        familyTrueNetSavingsPkr: null,
        explanation:
          ncTotal !== null
            ? "Only Non-Commission inventory matched the split-room allocation."
            : cTotal !== null
              ? "Only Commission inventory matched the split-room allocation."
              : "No packages matched the split-room allocation in either tab.",
      };
    }

    const famDiff = Math.abs(ncTotal - cTotal);
    const perPaxDiff = beds > 0 ? Math.round(famDiff / beds) : famDiff;
    const winnerTab: PackageTab | "tie" =
      ncTotal < cTotal ? "non_commission" : cTotal < ncTotal ? "commission" : "tie";

    return {
      roomType: parsed.roomType,
      bestNonCommission: nonComm,
      bestCommission: comm,
      winnerTab,
      trueNetSavingsPerPersonPkr: perPaxDiff,
      familyTrueNetSavingsPkr: famDiff,
      explanation:
        winnerTab === "tie"
          ? `Both tabs yield identical split-room True-Net PKR ${ncTotal.toLocaleString()} for ${beds} beds.`
          : winnerTab === "non_commission"
            ? `Non-Commission (${nonComm?.packageCode}) beats Commission (${comm?.packageCode}) by PKR ${famDiff.toLocaleString()} total (~PKR ${perPaxDiff.toLocaleString()}/bed across ${beds} beds).`
            : `Commission (${comm?.packageCode}) beats Non-Commission (${nonComm?.packageCode}) by PKR ${famDiff.toLocaleString()} total (~PKR ${perPaxDiff.toLocaleString()}/bed across ${beds} beds).`,
    };
  }

  const ncNet = nonComm?.selectedPricing.trueNetPkr ?? null;
  const cNet = comm?.selectedPricing.trueNetPkr ?? null;

  if (ncNet === null || cNet === null) {
    return {
      roomType: parsed.roomType,
      bestNonCommission: nonComm,
      bestCommission: comm,
      winnerTab:
        ncNet !== null
          ? "non_commission"
          : cNet !== null
            ? "commission"
            : "insufficient_data",
      trueNetSavingsPerPersonPkr: null,
      familyTrueNetSavingsPkr: null,
      explanation:
        ncNet !== null
          ? `Only Non-Commission inventory matched on ${parsed.roomType}.`
          : cNet !== null
            ? `Only Commission inventory matched on ${parsed.roomType}.`
            : `No packages matched on ${parsed.roomType} in either tab.`,
    };
  }

  const diff = Math.abs(ncNet - cNet);
  const famDiff = diff * (parsed.pax.adults + parsed.pax.children);
  const winnerTab: PackageTab | "tie" =
    ncNet < cNet ? "non_commission" : cNet < ncNet ? "commission" : "tie";

  const explanation =
    winnerTab === "tie"
      ? `Both tabs yield identical True-Net PKR ${ncNet.toLocaleString()} per person on ${parsed.roomType}.`
      : winnerTab === "non_commission"
        ? `Non-Commission (${nonComm?.packageCode}) beats Commission (${comm?.packageCode}) on ${parsed.roomType} by PKR ${diff.toLocaleString()}/person (PKR ${famDiff.toLocaleString()} total for ${parsed.pax.adults + parsed.pax.children} beds).`
        : `Commission (${comm?.packageCode}, after PKR ${parsed.commissionPerPersonPkr.toLocaleString()} commission deduction) beats Non-Commission (${nonComm?.packageCode}) on ${parsed.roomType} by PKR ${diff.toLocaleString()}/person (PKR ${famDiff.toLocaleString()} total for ${parsed.pax.adults + parsed.pax.children} beds).`;

  return {
    roomType: parsed.roomType,
    bestNonCommission: nonComm,
    bestCommission: comm,
    winnerTab,
    trueNetSavingsPerPersonPkr: diff,
    familyTrueNetSavingsPkr: famDiff,
    explanation,
  };
}

/**
 * Compares best Non-Commission vs best Commission options apples-to-apples per room tier or split allocation (Spec 0009 AC-7).
 */
export function compareCrossTabOptions(
  packages: UmrahPackageCard[],
  rawFilters: Omit<PackagesSearchFilter, "tab">,
): CrossTabComparisonSummary {
  const parsed = PackagesSearchFilterSchema.parse({ ...rawFilters, tab: "both" });
  if (parsed.roomTypes && parsed.roomTypes.length > 0) {
    const uniqueTiers = Array.from(new Set(parsed.roomTypes));
    const perTierComparisons = uniqueTiers.map((t) =>
      compareSingleTierOrAllocation(packages, rawFilters, t),
    );
    const primary =
      perTierComparisons.find((c) => c.winnerTab !== "insufficient_data") ??
      perTierComparisons[0]!;
    return {
      ...primary,
      perTierComparisons,
    };
  }
  return compareSingleTierOrAllocation(packages, rawFilters);
}
