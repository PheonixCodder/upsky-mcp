import type { Page } from "playwright-core";
import { z } from "zod";
import { getUpskyPage, withBrowserPageLock } from "../chrome.js";
import {
  DAYS_OF_WEEK,
  KNOWN_AIRPORT_CODES,
  TIME_WINDOWS,
  classifyTimeWindow,
  getIsoDayOfWeek,
  isDirectFlightText,
  matchesAirlineQuery,
  matchesSectorQuery,
  parseDepartureClockMinutes,
  parseFlexibleBaggageKg,
  type TimeWindow,
} from "../domain/aliases.js";
import {
  decodeHtmlEntities,
  isValidIsoCalendarDate,
  parseDmyDashToIso,
  parseHumanDateToIso,
  parseIntegerAttr,
  parseNullablePositiveIntAttr,
  resolveReturnDateWithRollover,
} from "../domain/normalize.js";
import {
  FamilyPaxSchema,
  MarkupSchema,
  applyRetailMarkup,
  type MarkupConfig,
} from "../domain/pricing.js";
import { logger } from "../logger.js";
import { formatPktTimestamp, getTodayPktIsoDate } from "../platform.js";
import { extractElementsByClass } from "./packages.js";
import { assertUpskyCircuitClosed } from "./pacing.js";
import {
  SELECTORS,
  TICKET_CATEGORY_URLS,
  type TicketCategory,
} from "./selectors.js";
import { gotoAuthenticatedPortalUrl } from "./session.js";

export const TICKET_CATEGORIES = [
  "umrah",
  "uae_one_way",
  "ksa_one_way",
  "all",
  "oman_one_way",
  "uk_one_way",
] as const;

export const GroupTicketRowSchema = z.object({
  groupId: z.string(),
  agCode: z.string(),
  bookingStatus: z.enum(["bookable", "call_now"]),
  currency: z.string(),
  category: z.enum(TICKET_CATEGORIES),
  groupCategoryLabel: z.string(),
  airline: z.string(),
  sector: z.string(),
  routeLabel: z.string(),
  isRoundTrip: z.boolean(),
  outboundDate: z.string(),
  departureDayOfWeek: z.enum(DAYS_OF_WEEK).nullable(),
  outboundTimeWindow: z.enum(TIME_WINDOWS).nullable(),
  returnTimeWindow: z.enum(TIME_WINDOWS).nullable(),
  returnDate: z.string().nullable(),
  tripDays: z.number().int().positive().nullable(),
  outboundFlight: z.string(),
  returnFlight: z.string().nullable(),
  outboundTime: z.string(),
  returnTime: z.string().nullable(),
  outboundBaggageKg: z.number().int().nonnegative().nullable(),
  returnBaggageKg: z.number().int().nonnegative().nullable(),
  mealIncluded: z.boolean(),
  isDirect: z.boolean(),
  adultFarePkr: z.number().nonnegative(),
  childFarePkr: z.number().nonnegative(),
  infantFarePkr: z.number().nonnegative(),
  seatsAvailable: z.number().int().nonnegative(),
  totalSeats: z.number().int().nonnegative().nullable(),
});

export type GroupTicketRow = z.infer<typeof GroupTicketRowSchema>;

export const TicketsSearchFilterSchema = z.object({
  category: z
    .enum(TICKET_CATEGORIES)
    .default("umrah")
    .describe(
      "Ticket tab category on groups-by-filter-new.php: 'umrah' (default), 'uae_one_way', 'ksa_one_way', 'all', 'oman_one_way', 'uk_one_way'.",
    ),
  tripType: z
    .enum(["any", "round_trip", "one_way"])
    .default("any")
    .describe("Filter by 'round_trip', 'one_way', or 'any'."),
  sector: z
    .string()
    .optional()
    .describe(
      "Origin-anchored route or city alias (e.g. 'LHE-JED-LHE', 'JED-LHE', 'Lahore to Riyadh', 'Pindi', 'Dubai').",
    ),
  sectors: z
    .array(z.string())
    .optional()
    .describe("Multi-sector OR filter (e.g. ['LHE', 'ISB'])."),
  airline: z
    .string()
    .optional()
    .describe("Airline name or 2-letter IATA alias (e.g. 'Saudia', 'SV', 'Airblue', 'PA')."),
  airlines: z
    .array(z.string())
    .optional()
    .describe("Multi-airline OR filter."),
  departureDateFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Earliest outbound date inclusive (YYYY-MM-DD)."),
  departureDateTo: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Latest outbound date inclusive (YYYY-MM-DD)."),
  returnDateFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Earliest return date inclusive (YYYY-MM-DD)."),
  returnDateTo: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Latest return date inclusive (YYYY-MM-DD)."),
  departureDaysOfWeek: z
    .array(z.enum(DAYS_OF_WEEK))
    .optional()
    .describe("Allowed outbound weekdays (e.g. ['fri', 'sat', 'sun'])."),
  outboundTimeWindows: z
    .array(z.enum(TIME_WINDOWS))
    .optional()
    .describe("Allowed outbound departure windows ('morning' | 'afternoon' | 'evening' | 'late_night')."),
  excludeLateNightDeparture: z
    .boolean()
    .default(false)
    .describe("When true, excludes red-eye outbound flights departing between 23:00 and 04:59."),
  returnTimeWindows: z
    .array(z.enum(TIME_WINDOWS))
    .optional()
    .describe("Allowed return-leg departure windows ('morning' | 'afternoon' | 'evening' | 'late_night')."),
  excludeLateNightReturn: z
    .boolean()
    .default(false)
    .describe("When true, excludes post-midnight / early-dawn return flights (23:00 to 05:59)."),
  onlyDirectFlights: z
    .boolean()
    .default(false)
    .describe("When true, excludes connecting/stopover flights."),
  tripDays: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Approximate round-trip duration in days (±1 day tolerance)."),
  tripDaysMin: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Minimum round-trip duration in days inclusive (e.g. 14)."),
  tripDaysMax: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Maximum round-trip duration in days inclusive (e.g. 18)."),
  mealIncluded: z
    .boolean()
    .optional()
    .describe("When true, only returns flights with Meal = YES."),
  minReturnBaggageKg: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Minimum return-leg (or outbound on one-way) baggage in KG."),
  minAdultFarePkr: z
    .number()
    .positive()
    .optional()
    .describe("Minimum adult wholesale fare floor in PKR."),
  maxAdultFarePkr: z
    .number()
    .positive()
    .optional()
    .describe("Maximum adult wholesale fare in PKR."),
  clientBudgetPkr: z
    .number()
    .positive()
    .optional()
    .describe("Pilgrim per-adult retail ticket budget in PKR."),
  minMarginPerPersonPkr: z
    .number()
    .min(0)
    .default(0)
    .describe("Minimum agency profit per seat in PKR beneath clientBudgetPkr."),
  includeCallNow: z
    .boolean()
    .default(false)
    .describe("When true, includes '.callnow' non-instant rows alongside instant '.booknow' rows."),
  minSeats: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Minimum remaining live seats (data-ava_seats). Defaults to adults + children."),
  markup: MarkupSchema.default({ type: "none", value: 0 }),
  pax: FamilyPaxSchema.pick({
    adults: true,
    children: true,
    infants: true,
  }).default({ adults: 1, children: 0, infants: 0 }),
  sortBy: z
    .enum(["lowest_fare", "earliest_departure", "most_seats"])
    .default("lowest_fare"),
  limit: z
    .number()
    .int()
    .min(0)
    .max(10000)
    .default(50)
    .describe("Maximum number of tickets to return (0 returns all matched tickets without slicing)."),
  refresh: z.boolean().default(false),
});

export type TicketsSearchFilter = z.input<typeof TicketsSearchFilterSchema>;

export interface PricedGroupTicket extends GroupTicketRow {
  adultRetailPkr: number;
  childRetailPkr: number;
  infantRetailPkr: number;
  marginPerSeatPkr: number;
  seatsRequired: number;
  lowSeatWarning: boolean;
  familyWholesaleTotalPkr: number;
  familyRetailTotalPkr: number;
}

export interface TicketNearMiss {
  groupId: string;
  airline: string;
  sector: string;
  outboundDate: string;
  returnDate: string | null;
  outboundFlight: string;
  returnFlight: string | null;
  seatsAvailable: number;
  adultFarePkr: number;
  adultRetailPkr: number;
  missReasons: string[];
}

function getAttr(tag: string, attrName: string): string | null {
  const re = new RegExp(
    `\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "i",
  );
  const m = tag.match(re);
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? "").trim() : null;
}

function splitBrLines(cellHtml: string): string[] {
  return cellHtml
    .split(/<br\s*\/?>/i)
    .map((part) =>
      decodeHtmlEntities(part.replace(/<[^>]*>/g, " "))
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((line) => line.length > 0);
}

const CURRENCY_TOKEN_RE =
  /\b(PKR|RS\.?|SAR|SR|AED|OMR|BHD|QAR|KWD|GBP|USD|EUR)\b/i;

function normalizeCurrencyCode(raw: string | null | undefined): string {
  if (!raw) return "PKR";
  const upper = raw.trim().toUpperCase().replace(/\.$/, "");
  if (upper === "RS") return "PKR";
  if (upper === "SR") return "SAR";
  return upper;
}

function parseExplicitFareFromText(
  text: string,
  requireCurrencyAnchor: boolean,
): { fare: number; currency: string | null } {
  const clean = decodeHtmlEntities(text.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  const currencyMatch = clean.match(CURRENCY_TOKEN_RE);
  const detectedCurrency = currencyMatch
    ? normalizeCurrencyCode(currencyMatch[1])
    : null;

  const anchored = clean.match(
    /(?:PKR|RS\.?|SAR|SR|AED|OMR|BHD|QAR|KWD|GBP|USD|EUR)\s*[:.]?\s*([\d,]{2,})/i,
  );
  if (anchored) {
    const val = Number.parseInt(anchored[1]!.replace(/,/g, ""), 10);
    if (Number.isFinite(val) && val > 0) {
      return { fare: val, currency: detectedCurrency };
    }
  }

  if (requireCurrencyAnchor) {
    return { fare: 0, currency: detectedCurrency };
  }

  // Dedicated fare cell without explicit currency prefix: avoid bare year tokens like 2026
  const numericMatches = Array.from(clean.matchAll(/\b([\d,]{4,})\b/g)).map(
    (m) => Number.parseInt(m[1]!.replace(/,/g, ""), 10),
  );
  const plausible = numericMatches.find(
    (n) => Number.isFinite(n) && n >= 10_000,
  );
  return { fare: plausible ?? 0, currency: detectedCurrency };
}

const SECTOR_STOPWORDS = new Set([
  "ONE",
  "WAY",
  "NON",
  "REF",
  "TWO",
  "PRE",
  "PAY",
  "TAX",
  "FEE",
  "YES",
  "NOT",
  "FOR",
  "AIR",
  "BAG",
  "PNR",
  "TKT",
  "ALL",
  "NEW",
  "OLD",
  "DAY",
  "HRS",
  "MIN",
  "STD",
  "VIP",
  "OFF",
  "NET",
  "ADD",
  "SUB",
  "PKG",
]);

function isPlausibleSector(candidate: string): boolean {
  const parts = candidate
    .trim()
    .toUpperCase()
    .split("-")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return false;
  if (parts.some((p) => !/^[A-Z]{3}$/.test(p) || SECTOR_STOPWORDS.has(p))) {
    return false;
  }
  return parts.every((p) => KNOWN_AIRPORT_CODES.has(p));
}

function extractValidSectorFromText(text: string): string {
  const matches = text.matchAll(/\b([A-Za-z]{3}(?:-[A-Za-z]{3})+)\b/g);
  for (const m of matches) {
    const parts = m[1]!.toUpperCase().split("-");
    for (let len = parts.length; len >= 2; len--) {
      for (let start = 0; start + len <= parts.length; start++) {
        const candidate = parts.slice(start, start + len).join("-");
        if (isPlausibleSector(candidate)) {
          return candidate;
        }
      }
    }
  }
  return "";
}

function deduplicateTicketRows(rows: GroupTicketRow[]): GroupTicketRow[] {
  const byGroupId = new Map<string, GroupTicketRow>();
  for (const row of rows) {
    const existing = byGroupId.get(row.groupId);
    if (!existing) {
      byGroupId.set(row.groupId, row);
      continue;
    }
    if (
      row.seatsAvailable > existing.seatsAvailable ||
      (row.bookingStatus === "bookable" && existing.bookingStatus !== "bookable")
    ) {
      byGroupId.set(row.groupId, row);
    }
  }
  return Array.from(byGroupId.values());
}

function computeTripDays(outboundIso: string, returnIso: string | null): number | null {
  if (!returnIso) return null;
  const start = Date.parse(`${outboundIso}T00:00:00Z`);
  const end = Date.parse(`${returnIso}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return Math.round((end - start) / 86_400_000) + 1;
}

function isoDateDiffDays(a: string, b: string): number {
  const msA = Date.parse(`${a}T00:00:00Z`);
  const msB = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(msA) || !Number.isFinite(msB)) return 999;
  return Math.round(Math.abs(msA - msB) / 86_400_000);
}

function isLateNightOrEarlyDawn(
  timeStr: string | null,
  win: TimeWindow | null,
): boolean {
  if (win === "late_night") return true;
  const mins = parseDepartureClockMinutes(timeStr);
  return mins !== null && (mins >= 1380 || mins < 360);
}

/**
 * Pure parser for `https://upsky.pk/groups-by-filter-new.php` HTML (Spec 0004, 0008, 0009).
 * Never exposes `data-agentid` or `data-pnr_*` (CONST-SEC-02).
 */
export function parseTicketsHtml(
  html: string,
  category: TicketCategory = "umrah",
  options?: { todayPkt?: string },
): GroupTicketRow[] {
  const todayPkt = options?.todayPkt ?? getTodayPktIsoDate();
  const containers = extractElementsByClass(html, "div", "groups-container");
  const rows: GroupTicketRow[] = [];

  for (const container of containers) {
    const containerAirline = decodeHtmlEntities(
      getAttr(container.openTag, "data-airline") ?? "",
    ).trim();
    const containerSector = (getAttr(container.openTag, "data-sector") ?? "")
      .trim()
      .toUpperCase();
    const h5Match = container.innerHtml.match(/<h5\b[^>]*>([\s\S]*?)<\/h5>/i);
    const routeLabel = h5Match
      ? decodeHtmlEntities(h5Match[1]!.replace(/<[^>]*>/g, " "))
          .replace(/\s+/g, " ")
          .trim()
      : containerSector;

    const trBlocks = extractElementsByClass(
      container.innerHtml,
      "tr",
      "single-group",
    );

    for (const tr of trBlocks) {
      const tdRegex = /<td\b([^>]*)>([\s\S]*?)<\/td>/gi;
      const cellsByTitle = new Map<string, string>();
      let actionCellHtml = "";
      let tdMatch: RegExpExecArray | null;
      while ((tdMatch = tdRegex.exec(tr.innerHtml)) !== null) {
        const title = (getAttr(`<td ${tdMatch[1]}>`, "data-title") ?? "").toLowerCase();
        if (title) {
          cellsByTitle.set(title, tdMatch[2]!);
        } else {
          actionCellHtml += tdMatch[2]!;
        }
      }

      const dateLines = splitBrLines(cellsByTitle.get("date") ?? "");
      const depDateAttr = getAttr(tr.openTag, "data-depdate") ?? "";
      const outboundDate =
        (dateLines[0] ? parseDmyDashToIso(dateLines[0]) : null) ??
        parseHumanDateToIso(depDateAttr) ??
        "";
      if (!isValidIsoCalendarDate(outboundDate)) continue;
      if (outboundDate < todayPkt) {
        logger.warn("Skipping expired UpSky group ticket with outboundDate < todayPKT", {
          sector: containerSector,
          outboundDate,
          todayPkt,
        });
        continue;
      }

      const departureDayOfWeek = getIsoDayOfWeek(outboundDate);
      const rawReturnDate = dateLines[1] ? parseDmyDashToIso(dateLines[1]) : null;
      const rolloverReturn = resolveReturnDateWithRollover(
        outboundDate,
        rawReturnDate,
      );
      if (rolloverReturn.invalidBeforeOutbound) {
        logger.warn("Skipping malformed UpSky group ticket with returnDate < outboundDate", {
          sector: containerSector,
          outboundDate,
          rawReturnDate,
        });
        continue;
      }
      const returnDate = rolloverReturn.returnDate;
      const isRoundTrip = returnDate !== null;
      const tripDays = computeTripDays(outboundDate, returnDate);

      const flightLines = splitBrLines(cellsByTitle.get("flight no") ?? "");
      const outboundFlight = flightLines[0] ?? "";
      const returnFlight = flightLines[1] ?? null;

      const timeLines = splitBrLines(cellsByTitle.get("time") ?? "");
      const outboundTime = timeLines[0] ?? "";
      const returnTime = timeLines[1] ?? null;
      const outboundTimeWindow = classifyTimeWindow(
        parseDepartureClockMinutes(outboundTime),
      );
      const returnTimeWindow = returnTime
        ? classifyTimeWindow(parseDepartureClockMinutes(returnTime))
        : null;

      const bagLines = splitBrLines(cellsByTitle.get("bag") ?? "");
      const outboundBaggageKg = parseFlexibleBaggageKg(bagLines[0]);
      const returnBaggageKg = parseFlexibleBaggageKg(bagLines[1]);

      const mealText = decodeHtmlEntities(
        (cellsByTitle.get("meal") ?? "").replace(/<[^>]*>/g, " "),
      ).trim();
      const mealIncluded = !/\bno\b/i.test(mealText) && /\byes\b/i.test(mealText);

      const fareCellRaw = cellsByTitle.get("fare") ?? "";
      const parsedFareCell = parseExplicitFareFromText(
        fareCellRaw,
        fareCellRaw.trim().length === 0,
      );
      const displayFare = parsedFareCell.fare;
      const detectedCurrencyFromCell = parsedFareCell.currency ?? "PKR";

      const bookBtnTag =
        actionCellHtml.match(/<button\b[^>]*\bbooknow\b[^>]*>/i)?.[0] ?? null;
      const callBtnTag =
        actionCellHtml.match(/<(?:button|a)\b[^>]*\bcallnow\b[^>]*>/i)?.[0] ??
        null;
      const btnTag = bookBtnTag ?? callBtnTag ?? "";
      const bookingStatus: "bookable" | "call_now" = bookBtnTag
        ? "bookable"
        : "call_now";

      const fallbackFlightSlug =
        outboundFlight.replace(/\s+/g, "").toUpperCase() || "TBD";
      const tourId =
        getAttr(btnTag, "data-tour_id") ??
        getAttr(btnTag, "data-fixid") ??
        actionCellHtml.match(/AG#\s*(\d+)/i)?.[1] ??
        `${containerSector}-${outboundDate}-${fallbackFlightSlug}`;
      const agCode = `AG#${tourId}`;

      const currency = normalizeCurrencyCode(
        getAttr(btnTag, "data-currency") ?? detectedCurrencyFromCell,
      );

      const rawAdultAttr = parseIntegerAttr(
        getAttr(btnTag, "data-adult_pkr") ?? getAttr(btnTag, "data-price"),
        0,
      );
      const adultFarePkr = rawAdultAttr > 0 ? rawAdultAttr : displayFare;
      const rawChildAttr = parseIntegerAttr(
        getAttr(btnTag, "data-child_pkr") ?? getAttr(btnTag, "data-pchild"),
        0,
      );
      const childFarePkr = rawChildAttr > 0 ? rawChildAttr : adultFarePkr;
      const infantFarePkr = parseIntegerAttr(
        getAttr(btnTag, "data-infant_pkr") ?? getAttr(btnTag, "data-pinfant"),
        0,
      );
      const seatsAvailable = bookBtnTag
        ? parseIntegerAttr(getAttr(btnTag, "data-ava_seats"), 0)
        : 0;
      const totalSeats = parseNullablePositiveIntAttr(
        getAttr(btnTag, "data-tot_seats"),
      );
      const groupCategoryLabel =
        getAttr(btnTag, "data-group_cat") ??
        getAttr(btnTag, "data-goup_type") ??
        category.toUpperCase();
      const airline = (
        getAttr(btnTag, "data-airline") ?? containerAirline
      ).trim();

      const isDirect =
        isDirectFlightText(outboundFlight, outboundTime, containerSector) &&
        (returnFlight === null ||
          isDirectFlightText(returnFlight, returnTime ?? "", containerSector));

      const parsedRow = GroupTicketRowSchema.safeParse({
        groupId: tourId,
        agCode,
        bookingStatus,
        currency,
        category,
        groupCategoryLabel,
        airline,
        sector: containerSector,
        routeLabel,
        isRoundTrip,
        outboundDate,
        departureDayOfWeek,
        outboundTimeWindow,
        returnTimeWindow,
        returnDate,
        tripDays,
        outboundFlight,
        returnFlight,
        outboundTime,
        returnTime,
        outboundBaggageKg,
        returnBaggageKg,
        mealIncluded,
        isDirect,
        adultFarePkr,
        childFarePkr,
        infantFarePkr,
        seatsAvailable,
        totalSeats,
      });

      if (!parsedRow.success) {
        logger.warn("Skipping malformed UpSky group ticket row", {
          groupId: tourId,
          issues: parsedRow.error.issues.map((i) => i.message),
        });
        continue;
      }

      rows.push(parsedRow.data);
    }
  }

  return deduplicateTicketRows(rows);
}

export function searchGroupTickets(
  tickets: GroupTicketRow[],
  rawFilters: TicketsSearchFilter = {},
  options?: { todayPkt?: string },
): {
  totalScanned: number;
  matchedCount: number;
  effectiveMarkup: MarkupConfig;
  nearMisses: TicketNearMiss[];
  results: PricedGroupTicket[];
} {
  const f = TicketsSearchFilterSchema.parse(rawFilters);
  const todayPkt = options?.todayPkt ?? getTodayPktIsoDate();
  const seatsRequired = f.minSeats ?? f.pax.adults + f.pax.children;

  const effectiveMarkup: MarkupConfig =
    f.markup.type === "none" && f.minMarginPerPersonPkr > 0
      ? { type: "fixed_pkr", value: f.minMarginPerPersonPkr }
      : f.markup;

  const budgetWholesaleCap =
    f.clientBudgetPkr !== undefined
      ? Math.max(0, f.clientBudgetPkr - f.minMarginPerPersonPkr)
      : undefined;
  const effectiveMaxAdultNet =
    f.maxAdultFarePkr !== undefined && budgetWholesaleCap !== undefined
      ? Math.min(f.maxAdultFarePkr, budgetWholesaleCap)
      : (f.maxAdultFarePkr ?? budgetWholesaleCap);

  const allowedWeekdays = f.departureDaysOfWeek
    ? new Set(f.departureDaysOfWeek)
    : null;
  const allowedTimeWindows = f.outboundTimeWindows
    ? new Set(f.outboundTimeWindows)
    : null;
  const allowedReturnWindows = f.returnTimeWindows
    ? new Set(f.returnTimeWindows)
    : null;

  const matched: PricedGroupTicket[] = [];
  const nearMissCandidates: Array<{ penalty: number; item: TicketNearMiss }> = [];

  for (const row of tickets) {
    if (row.currency !== "PKR") continue;
    if (row.outboundDate < todayPkt) continue;
    if (!f.includeCallNow && row.bookingStatus !== "bookable") continue;
    if (f.tripType === "round_trip" && !row.isRoundTrip) continue;
    if (f.tripType === "one_way" && row.isRoundTrip) continue;

    if (
      !matchesSectorQuery(
        row.sector,
        [row.routeLabel],
        f.sector,
        f.sectors,
      )
    ) {
      continue;
    }
    if (
      !matchesAirlineQuery(
        row.airline,
        [row.outboundFlight, row.returnFlight ?? ""],
        f.airline,
        f.airlines,
      )
    ) {
      continue;
    }

    const adultRetailPkr =
      applyRetailMarkup(row.adultFarePkr, effectiveMarkup).retailUnitPkr ??
      row.adultFarePkr;
    const childRetailPkr =
      applyRetailMarkup(row.childFarePkr, effectiveMarkup).retailUnitPkr ??
      row.childFarePkr;
    const infantRetailPkr = row.infantFarePkr;
    const marginPerSeatPkr = adultRetailPkr - row.adultFarePkr;

    const missReasons: string[] = [];
    let missPenalty = 0;

    if (f.departureDateFrom && row.outboundDate < f.departureDateFrom) {
      const diff = isoDateDiffDays(row.outboundDate, f.departureDateFrom);
      missReasons.push(
        `Departs ${row.outboundDate} (${diff} day(s) before ${f.departureDateFrom})`,
      );
      missPenalty += diff * 4_000;
    }
    if (f.departureDateTo && row.outboundDate > f.departureDateTo) {
      const diff = isoDateDiffDays(row.outboundDate, f.departureDateTo);
      missReasons.push(
        `Departs ${row.outboundDate} (${diff} day(s) after ${f.departureDateTo})`,
      );
      missPenalty += diff * 4_000;
    }
    if (
      f.returnDateFrom &&
      (!row.returnDate || row.returnDate < f.returnDateFrom)
    ) {
      missReasons.push(
        `Return date ${row.returnDate ?? "none"} is before ${f.returnDateFrom}`,
      );
      missPenalty += 15_000;
    }
    if (
      f.returnDateTo &&
      (!row.returnDate || row.returnDate > f.returnDateTo)
    ) {
      missReasons.push(
        `Return date ${row.returnDate ?? "none"} is after ${f.returnDateTo}`,
      );
      missPenalty += 15_000;
    }
    if (
      allowedWeekdays &&
      (!row.departureDayOfWeek || !allowedWeekdays.has(row.departureDayOfWeek))
    ) {
      missReasons.push(`Departs on ${row.departureDayOfWeek ?? "unknown"}`);
      missPenalty += 8_000;
    }
    if (
      f.excludeLateNightDeparture &&
      row.outboundTimeWindow === "late_night"
    ) {
      missReasons.push(`Late-night/red-eye departure (${row.outboundTime})`);
      missPenalty += 10_000;
    }
    if (
      allowedTimeWindows &&
      (!row.outboundTimeWindow || !allowedTimeWindows.has(row.outboundTimeWindow))
    ) {
      missReasons.push(
        `Outbound window is ${row.outboundTimeWindow ?? "unknown"}`,
      );
      missPenalty += 8_000;
    }
    if (
      f.excludeLateNightReturn &&
      isLateNightOrEarlyDawn(row.returnTime, row.returnTimeWindow)
    ) {
      missReasons.push(`Late-night/early-dawn return (${row.returnTime ?? ""})`);
      missPenalty += 10_000;
    }
    if (
      allowedReturnWindows &&
      (!row.returnTimeWindow || !allowedReturnWindows.has(row.returnTimeWindow))
    ) {
      missReasons.push(`Return window is ${row.returnTimeWindow ?? "unknown"}`);
      missPenalty += 8_000;
    }
    if (f.onlyDirectFlights && !row.isDirect) {
      missReasons.push("Flight has stopover/connection");
      missPenalty += 20_000;
    }
    if (
      f.tripDays !== undefined &&
      row.tripDays !== null &&
      Math.abs(row.tripDays - f.tripDays) > 1
    ) {
      const diff = Math.abs(row.tripDays - f.tripDays);
      missReasons.push(
        `Trip length is ${row.tripDays} days (requested ~${f.tripDays})`,
      );
      missPenalty += diff * 2_500;
    }
    if (
      f.tripDaysMin !== undefined &&
      (row.tripDays === null || row.tripDays < f.tripDaysMin)
    ) {
      missReasons.push(
        `Trip length is ${row.tripDays ?? "one-way"} (< ${f.tripDaysMin} days)`,
      );
      missPenalty += 12_000;
    }
    if (
      f.tripDaysMax !== undefined &&
      (row.tripDays === null || row.tripDays > f.tripDaysMax)
    ) {
      missReasons.push(
        `Trip length is ${row.tripDays ?? "one-way"} (> ${f.tripDaysMax} days)`,
      );
      missPenalty += 12_000;
    }
    if (f.mealIncluded !== undefined && row.mealIncluded !== f.mealIncluded) {
      missReasons.push("Meal not included");
      missPenalty += 6_000;
    }
    if (f.minReturnBaggageKg !== undefined) {
      const effectiveBag = row.returnBaggageKg ?? row.outboundBaggageKg ?? 0;
      if (effectiveBag < f.minReturnBaggageKg) {
        missReasons.push(
          `Return baggage is ${effectiveBag} KG (< ${f.minReturnBaggageKg} KG)`,
        );
        missPenalty += (f.minReturnBaggageKg - effectiveBag) * 400;
      }
    }
    if (f.minAdultFarePkr !== undefined && row.adultFarePkr < f.minAdultFarePkr) {
      const under = f.minAdultFarePkr - row.adultFarePkr;
      missReasons.push(
        `Adult net PKR ${row.adultFarePkr.toLocaleString()} is below floor by PKR ${under.toLocaleString()}`,
      );
      missPenalty += under;
    }
    if (effectiveMaxAdultNet !== undefined && row.adultFarePkr > effectiveMaxAdultNet) {
      const over = row.adultFarePkr - effectiveMaxAdultNet;
      missReasons.push(
        `Adult net PKR ${row.adultFarePkr.toLocaleString()} exceeds cap by PKR ${over.toLocaleString()}`,
      );
      missPenalty += over;
    } else if (
      f.clientBudgetPkr !== undefined &&
      adultRetailPkr > f.clientBudgetPkr
    ) {
      const over = adultRetailPkr - f.clientBudgetPkr;
      missReasons.push(
        `Retail adult PKR ${adultRetailPkr.toLocaleString()} exceeds budget by PKR ${over.toLocaleString()}`,
      );
      missPenalty += over;
    }
    const skipSeatCheckForCallNow =
      f.includeCallNow &&
      row.bookingStatus === "call_now" &&
      f.minSeats === undefined;
    if (!skipSeatCheckForCallNow && row.seatsAvailable < seatsRequired) {
      missReasons.push(
        `Only ${row.seatsAvailable} live seat(s) left (${seatsRequired} required)`,
      );
      missPenalty += (seatsRequired - row.seatsAvailable) * 5_000;
    }

    if (missReasons.length > 0) {
      if (missPenalty <= 45_000) {
        nearMissCandidates.push({
          penalty: missPenalty,
          item: {
            groupId: row.groupId,
            airline: row.airline,
            sector: row.sector,
            outboundDate: row.outboundDate,
            returnDate: row.returnDate,
            outboundFlight: row.outboundFlight,
            returnFlight: row.returnFlight,
            seatsAvailable: row.seatsAvailable,
            adultFarePkr: row.adultFarePkr,
            adultRetailPkr,
            missReasons,
          },
        });
      }
      continue;
    }

    const familyWholesaleTotalPkr =
      f.pax.adults * row.adultFarePkr +
      f.pax.children * row.childFarePkr +
      f.pax.infants * row.infantFarePkr;
    const familyRetailTotalPkr =
      f.pax.adults * adultRetailPkr +
      f.pax.children * childRetailPkr +
      f.pax.infants * infantRetailPkr;

    matched.push({
      ...row,
      adultRetailPkr,
      childRetailPkr,
      infantRetailPkr,
      marginPerSeatPkr,
      seatsRequired,
      lowSeatWarning: row.seatsAvailable <= seatsRequired + 2,
      familyWholesaleTotalPkr,
      familyRetailTotalPkr,
    });
  }

  matched.sort((a, b) => {
    if (f.sortBy === "earliest_departure") {
      const d = a.outboundDate.localeCompare(b.outboundDate);
      return d !== 0 ? d : a.adultFarePkr - b.adultFarePkr;
    }
    if (f.sortBy === "most_seats") {
      if (b.seatsAvailable !== a.seatsAvailable) {
        return b.seatsAvailable - a.seatsAvailable;
      }
      return a.adultFarePkr - b.adultFarePkr;
    }
    if (a.adultFarePkr !== b.adultFarePkr) return a.adultFarePkr - b.adultFarePkr;
    return a.outboundDate.localeCompare(b.outboundDate);
  });

  nearMissCandidates.sort((a, b) => a.penalty - b.penalty);
  const nearMisses =
    matched.length === 0
      ? nearMissCandidates.slice(0, 5).map((n) => n.item)
      : nearMissCandidates.slice(0, 3).map((n) => n.item);

  return {
    totalScanned: tickets.length,
    matchedCount: matched.length,
    effectiveMarkup,
    nearMisses,
    results: f.limit === 0 ? matched : matched.slice(0, f.limit),
  };
}

const TICKETS_CACHE_TTL_MS = 180_000;

interface TicketsCacheEntry {
  tickets: GroupTicketRow[];
  fetchedAtMs: number;
  fetchedAtPkt: string;
}

const ticketsCache = new Map<TicketCategory, TicketsCacheEntry>();

export function clearTicketsCache(): void {
  ticketsCache.clear();
}

/**
 * Fallback parser for `https://upsky.pk/compact_view.php` (Spec 0004, 0010+).
 * Tries standard `.groups-container` parsing first, then falls back to compact table `<tr>` rows with `.booknow`/`.callnow`.
 */
export function parseCompactViewTicketsHtml(
  html: string,
  options?: { todayPkt?: string },
): GroupTicketRow[] {
  const standardRows = parseTicketsHtml(html, "all", options);
  if (standardRows.length > 0) {
    return standardRows;
  }

  const todayPkt = options?.todayPkt ?? getTodayPktIsoDate();
  const rows: GroupTicketRow[] = [];
  const trMatches = html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) ?? [];

  for (const trFull of trMatches) {
    if (!/\b(?:booknow|callnow|data-tour_id|data-fixid)\b/i.test(trFull)) {
      continue;
    }
    const openTagMatch = trFull.match(/^<tr\b[^>]*>/i);
    const openTag = openTagMatch?.[0] ?? "<tr>";

    const bookBtnTag =
      trFull.match(/<button\b[^>]*\bbooknow\b[^>]*>/i)?.[0] ?? null;
    const callBtnTag =
      trFull.match(/<(?:button|a)\b[^>]*\bcallnow\b[^>]*>/i)?.[0] ?? null;
    const btnTag = bookBtnTag ?? callBtnTag ?? "";
    const bookingStatus: "bookable" | "call_now" = bookBtnTag
      ? "bookable"
      : "call_now";

    const tdMatches = Array.from(
      trFull.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi),
    );
    const cellsByTitle = new Map<string, string>();
    const cellLinesList: string[][] = [];
    for (const td of tdMatches) {
      const title = (getAttr(`<td ${td[1]}>`, "data-title") ?? "").toLowerCase();
      const body = td[2]!;
      if (title) cellsByTitle.set(title, body);
      cellLinesList.push(splitBrLines(body));
    }
    const allLines = cellLinesList.flat();

    const groupName = getAttr(btnTag, "data-group_name") ?? "";
    const sectorFromGroupName = extractValidSectorFromText(groupName);
    const rawSectorAttr = (getAttr(openTag, "data-sector") ?? "")
      .trim()
      .toUpperCase();
    const sectorFromAttr = isPlausibleSector(rawSectorAttr)
      ? rawSectorAttr
      : "";
    let sectorFromLines = "";
    for (const line of allLines) {
      const candidate = extractValidSectorFromText(line);
      if (candidate) {
        sectorFromLines = candidate;
        break;
      }
    }
    const sector = sectorFromAttr || sectorFromGroupName || sectorFromLines;
    if (!sector) continue;

    const dateLines = splitBrLines(cellsByTitle.get("date") ?? "");
    const depAttr =
      getAttr(btnTag, "data-departure") ??
      getAttr(openTag, "data-depdate") ??
      "";
    const parsedDates = allLines
      .map((l) => parseDmyDashToIso(l))
      .filter((d): d is string => Boolean(d));
    const outboundDate =
      (dateLines[0] ? parseDmyDashToIso(dateLines[0]) : null) ??
      parsedDates[0] ??
      parseHumanDateToIso(depAttr) ??
      "";
    if (!isValidIsoCalendarDate(outboundDate)) continue;
    if (outboundDate < todayPkt) {
      logger.warn("Skipping expired compact_view ticket with outboundDate < todayPKT", {
        sector,
        outboundDate,
        todayPkt,
      });
      continue;
    }

    const rawReturnDate =
      (dateLines[1] ? parseDmyDashToIso(dateLines[1]) : null) ??
      parsedDates[1] ??
      null;
    const rolloverReturn = resolveReturnDateWithRollover(
      outboundDate,
      rawReturnDate,
    );
    if (rolloverReturn.invalidBeforeOutbound) {
      logger.warn("Skipping malformed compact_view ticket with returnDate < outboundDate", {
        sector,
        outboundDate,
        rawReturnDate,
      });
      continue;
    }
    const returnDate = rolloverReturn.returnDate;
    const isRoundTrip = returnDate !== null;
    const tripDays = computeTripDays(outboundDate, returnDate);

    const flightLines = splitBrLines(cellsByTitle.get("flight no") ?? "");
    const detectedFlights = allLines.filter((l) =>
      /\b[A-Z0-9]{2}\s*\d{2,4}\b/i.test(l) && !/\bAG#\s*\d+/i.test(l),
    );
    const outboundFlight = flightLines[0] ?? detectedFlights[0] ?? "";
    const returnFlight = flightLines[1] ?? detectedFlights[1] ?? null;

    const timeLines = splitBrLines(cellsByTitle.get("time") ?? "");
    const detectedTimes = allLines.filter((l) =>
      /\b\d{1,2}:\d{2}\b/.test(l),
    );
    const outboundTime = timeLines[0] ?? detectedTimes[0] ?? "";
    const returnTime = timeLines[1] ?? detectedTimes[1] ?? null;

    const bagLines = splitBrLines(cellsByTitle.get("bag") ?? "");
    const detectedBags = allLines.filter((l) =>
      /\b\d+\s*(?:KG|PC|PCS|PIECE|PIECES)\b/i.test(l),
    );
    const outboundBaggageKg = parseFlexibleBaggageKg(
      bagLines[0] ?? detectedBags[0],
    );
    const returnBaggageKg = parseFlexibleBaggageKg(
      bagLines[1] ?? detectedBags[1],
    );

    const mealText = decodeHtmlEntities(
      (
        cellsByTitle.get("meal") ??
        allLines.find((l) => /^(?:yes|no)$/i.test(l)) ??
        ""
      ).replace(/<[^>]*>/g, " "),
    ).trim();
    const mealIncluded = !/\bno\b/i.test(mealText) && /\byes\b/i.test(mealText);

    const plainRowText = decodeHtmlEntities(trFull.replace(/<[^>]*>/g, " "));
    const fareCellRaw = cellsByTitle.get("fare");
    const parsedFare = fareCellRaw
      ? parseExplicitFareFromText(fareCellRaw, false)
      : parseExplicitFareFromText(plainRowText, true);
    const detectedCurrency = parsedFare.currency ?? "PKR";
    const currency = normalizeCurrencyCode(
      getAttr(btnTag, "data-currency") ?? detectedCurrency,
    );
    const displayFare =
      currency === "PKR" && parsedFare.fare > 0 && parsedFare.fare < 10_000
        ? 0
        : parsedFare.fare;

    const fallbackFlightSlug =
      outboundFlight.replace(/\s+/g, "").toUpperCase() || "TBD";
    const tourId =
      getAttr(btnTag, "data-tour_id") ??
      getAttr(btnTag, "data-fixid") ??
      plainRowText.match(/AG#\s*(\d+)/i)?.[1] ??
      `${sector}-${outboundDate}-${fallbackFlightSlug}`;
    const agCode = `AG#${tourId}`;

    const rawAdultAttr = parseIntegerAttr(
      getAttr(btnTag, "data-adult_pkr") ?? getAttr(btnTag, "data-price"),
      0,
    );
    const adultFarePkr = rawAdultAttr > 0 ? rawAdultAttr : displayFare;
    const rawChildAttr = parseIntegerAttr(
      getAttr(btnTag, "data-child_pkr") ?? getAttr(btnTag, "data-pchild"),
      0,
    );
    const childFarePkr = rawChildAttr > 0 ? rawChildAttr : adultFarePkr;
    const infantFarePkr = parseIntegerAttr(
      getAttr(btnTag, "data-infant_pkr") ?? getAttr(btnTag, "data-pinfant"),
      0,
    );
    const seatsAvailable = bookBtnTag
      ? parseIntegerAttr(getAttr(btnTag, "data-ava_seats"), 0)
      : 0;
    const totalSeats = parseNullablePositiveIntAttr(
      getAttr(btnTag, "data-tot_seats"),
    );
    const groupCategoryLabel =
      getAttr(btnTag, "data-group_cat") ??
      getAttr(btnTag, "data-goup_type") ??
      "ALL";
    const airline = (
      getAttr(btnTag, "data-airline") ??
      groupName.replace(new RegExp(`[-\\s]*${sector}$`, "i"), "")
    ).trim();

    const outboundTimeWindow = classifyTimeWindow(
      parseDepartureClockMinutes(outboundTime),
    );
    const returnTimeWindow = returnTime
      ? classifyTimeWindow(parseDepartureClockMinutes(returnTime))
      : null;
    const isDirect =
      isDirectFlightText(outboundFlight, outboundTime, sector) &&
      (returnFlight === null ||
        isDirectFlightText(returnFlight, returnTime ?? "", sector));

    if (
      adultFarePkr <= 0 ||
      (currency === "PKR" && adultFarePkr < 10_000)
    ) {
      logger.warn("Skipping compact_view ticket row with missing or implausible fare", {
        groupId: tourId,
        sector,
        currency,
        adultFarePkr,
      });
      continue;
    }

    const parsedRow = GroupTicketRowSchema.safeParse({
      groupId: tourId,
      agCode,
      bookingStatus,
      currency,
      category: "all",
      groupCategoryLabel,
      airline,
      sector,
      routeLabel: sector,
      isRoundTrip,
      outboundDate,
      departureDayOfWeek: getIsoDayOfWeek(outboundDate),
      outboundTimeWindow,
      returnTimeWindow,
      returnDate,
      tripDays,
      outboundFlight,
      returnFlight,
      outboundTime,
      returnTime,
      outboundBaggageKg,
      returnBaggageKg,
      mealIncluded,
      isDirect,
      adultFarePkr,
      childFarePkr,
      infantFarePkr,
      seatsAvailable,
      totalSeats,
    });

    if (!parsedRow.success) {
      logger.warn("Skipping malformed UpSky compact_view ticket row", {
        groupId: tourId,
        issues: parsedRow.error.issues.map((i) => i.message),
      });
      continue;
    }

    rows.push(parsedRow.data);
  }

  return deduplicateTicketRows(rows);
}

const TICKETS_AJAX_TIMEOUT_MS = 15_000;

async function waitForTicketsAjaxSettled(
  page: Page,
  timeoutMs: number = TICKETS_AJAX_TIMEOUT_MS,
): Promise<void> {
  const deadlineMs = Date.now() + timeoutMs;
  let lastRowCount = -1;
  let stablePositiveTicks = 0;
  let settledEmptyTicks = 0;

  while (Date.now() < deadlineMs) {
    if (page.isClosed()) return;

    const snapshot = await page
      .evaluate(
        ({ groupsDataSel, rowSel }) => {
          const groupsDataEl = document.querySelector(groupsDataSel);
          const containerText =
            groupsDataEl instanceof HTMLElement
              ? groupsDataEl.innerText
              : (groupsDataEl?.textContent ?? "");
          const bodyText = document.body?.innerText ?? "";
          const loadingRe =
            /loading\s+best\s+group\s+fares|please\s+wait/i;
          const spinnerVisible = Array.from(
            document.querySelectorAll(".spinner-border, .loading, #loader"),
          ).some((el) => (el as HTMLElement).offsetParent !== null);
          const loadingVisible =
            spinnerVisible ||
            loadingRe.test(containerText) ||
            loadingRe.test(bodyText);
          const rowCount = document.querySelectorAll(rowSel).length;
          const rawJq =
            Reflect.get(window, "jQuery") ?? Reflect.get(window, "$");
          const rawActive =
            rawJq && typeof rawJq === "object"
              ? Reflect.get(rawJq, "active")
              : undefined;
          const jqueryActive =
            typeof rawActive === "number" && Number.isFinite(rawActive)
              ? rawActive
              : 0;
          return { loadingVisible, rowCount, jqueryActive };
        },
        {
          groupsDataSel: SELECTORS.ticketsPage.groupsData,
          rowSel: SELECTORS.ticketsPage.singleGroupRow,
        },
      )
      .catch(() => ({ loadingVisible: false, rowCount: 0, jqueryActive: 0 }));

    const ajaxBusy = snapshot.loadingVisible || (snapshot.jqueryActive ?? 0) > 0;

    if (ajaxBusy) {
      stablePositiveTicks = 0;
      settledEmptyTicks = 0;
    } else if (snapshot.rowCount > 0) {
      settledEmptyTicks = 0;
      if (snapshot.rowCount === lastRowCount) {
        stablePositiveTicks += 1;
      } else {
        lastRowCount = snapshot.rowCount;
        stablePositiveTicks = 0;
      }

      if (stablePositiveTicks >= 2) {
        return;
      }
    } else {
      lastRowCount = 0;
      stablePositiveTicks = 0;
      settledEmptyTicks += 1;
      if (settledEmptyTicks >= 3) {
        return;
      }
    }

    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) break;
    const stepMs = snapshot.rowCount > 0 ? 750 : 500;
    await page.waitForTimeout(Math.min(stepMs, remaining));
  }
}

export async function fetchGroupTickets(options?: {
  category?: TicketCategory;
  refresh?: boolean;
}): Promise<{
  category: TicketCategory;
  tickets: GroupTicketRow[];
  cached: boolean;
  cacheAgeSeconds: number;
  fetchedAtPkt: string;
  portalInventoryNote?: string;
}> {
  const category = options?.category ?? "umrah";
  const now = Date.now();
  const hit = ticketsCache.get(category);
  if (!options?.refresh && hit && now - hit.fetchedAtMs < TICKETS_CACHE_TTL_MS) {
    return {
      category,
      tickets: hit.tickets,
      cached: true,
      cacheAgeSeconds: Math.max(0, Math.round((now - hit.fetchedAtMs) / 1_000)),
      fetchedAtPkt: hit.fetchedAtPkt,
      ...(hit.tickets.length === 0
        ? {
            portalInventoryNote: `UpSky currently has 0 active group blocks published under category '${category}'. Try category='all' to inspect all active airline groups.`,
          }
        : {}),
    };
  }

  return withBrowserPageLock(async () => {
    const insideNow = Date.now();
    const insideHit = ticketsCache.get(category);
    if (
      !options?.refresh &&
      insideHit &&
      insideNow - insideHit.fetchedAtMs < TICKETS_CACHE_TTL_MS
    ) {
      return {
        category,
        tickets: insideHit.tickets,
        cached: true,
        cacheAgeSeconds: Math.max(
          0,
          Math.round((insideNow - insideHit.fetchedAtMs) / 1_000),
        ),
        fetchedAtPkt: insideHit.fetchedAtPkt,
        ...(insideHit.tickets.length === 0
          ? {
              portalInventoryNote: `UpSky currently has 0 active group blocks published under category '${category}'. Try category='all' to inspect all active airline groups.`,
            }
          : {}),
      };
    }

    assertUpskyCircuitClosed();
    const page = await getUpskyPage();
    const targetUrl = TICKET_CATEGORY_URLS[category];
    await gotoAuthenticatedPortalUrl(page, targetUrl, "domcontentloaded");
    await waitForTicketsAjaxSettled(page);

    const html = await page.content();
    let tickets = parseTicketsHtml(html, category);

    if (category === "all" && tickets.length === 0) {
      await gotoAuthenticatedPortalUrl(
        page,
        SELECTORS.urls.compactView,
        "domcontentloaded",
      );
      await waitForTicketsAjaxSettled(page, 10_000);
      const compactHtml = await page.content();
      tickets = parseCompactViewTicketsHtml(compactHtml);
    }

    const fetchedAtPkt = formatPktTimestamp();

    if (tickets.length > 0 || category !== "all") {
      ticketsCache.set(category, {
        tickets,
        fetchedAtMs: Date.now(),
        fetchedAtPkt,
      });
    }

    return {
      category,
      tickets,
      cached: false,
      cacheAgeSeconds: 0,
      fetchedAtPkt,
      ...(tickets.length === 0
        ? {
            portalInventoryNote: `UpSky currently has 0 active group blocks published under category '${category}'. Try category='all' to inspect all active airline groups.`,
          }
        : {}),
    };
  });
}

const ALL_SWEEP_CATEGORIES: readonly TicketCategory[] = [
  "umrah",
  "ksa_one_way",
  "uae_one_way",
  "oman_one_way",
  "uk_one_way",
  "all",
];

/**
 * Sweeps all concrete ticket category tabs plus `"all"` (and `compact_view.php` fallback on `"all"`)
 * and deduplicates rows by `groupId` while preserving concrete category tags.
 */
export async function fetchAllCategoriesGroupTickets(options?: {
  refresh?: boolean;
}): Promise<GroupTicketRow[]> {
  const byGroupId = new Map<string, GroupTicketRow>();

  for (const cat of ALL_SWEEP_CATEGORIES) {
    const snap = await fetchGroupTickets({
      category: cat,
      refresh: options?.refresh,
    });
    for (const row of snap.tickets) {
      if (!byGroupId.has(row.groupId)) {
        byGroupId.set(row.groupId, row);
      }
    }
  }

  return Array.from(byGroupId.values());
}
