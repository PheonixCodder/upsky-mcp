import { z } from "zod";
import { getUpskyPage, withBrowserPageLock } from "../chrome.js";
import {
  DAYS_OF_WEEK,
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
  FamilyPaxSchema,
  MarkupSchema,
  applyRetailMarkup,
  type MarkupConfig,
} from "../domain/pricing.js";
import { formatPktTimestamp } from "../platform.js";
import { extractElementsByClass, parseHumanDateToIso } from "./packages.js";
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
  limit: z.number().int().min(1).max(200).default(50),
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
  return m ? (m[1] ?? m[2] ?? m[3] ?? "").trim() : null;
}

function splitBrLines(cellHtml: string): string[] {
  return cellHtml
    .split(/<br\s*\/?>/i)
    .map((part) =>
      part
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((line) => line.length > 0);
}

function parseDmyDashToIso(raw: string): string | null {
  const m = raw.match(/(\d{1,2})\s*-\s*(\d{1,2})\s*-\s*(\d{4})/);
  if (!m) return parseHumanDateToIso(raw);
  const dd = m[1]!.padStart(2, "0");
  const mm = m[2]!.padStart(2, "0");
  const yyyy = m[3]!;
  return `${yyyy}-${mm}-${dd}`;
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
): GroupTicketRow[] {
  const containers = extractElementsByClass(html, "div", "groups-container");
  const rows: GroupTicketRow[] = [];

  for (const container of containers) {
    const containerAirline = (
      getAttr(container.openTag, "data-airline") ?? ""
    ).trim();
    const containerSector = (getAttr(container.openTag, "data-sector") ?? "")
      .trim()
      .toUpperCase();
    const h5Match = container.innerHtml.match(/<h5\b[^>]*>([\s\S]*?)<\/h5>/i);
    const routeLabel = h5Match
      ? h5Match[1]!.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()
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
      if (!outboundDate) continue;

      const departureDayOfWeek = getIsoDayOfWeek(outboundDate);
      const returnDate = dateLines[1] ? parseDmyDashToIso(dateLines[1]) : null;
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

      const mealText = (cellsByTitle.get("meal") ?? "")
        .replace(/<[^>]*>/g, " ")
        .trim();
      const mealIncluded = /\byes\b/i.test(mealText);

      const fareCellPlain = (cellsByTitle.get("fare") ?? "")
        .replace(/<[^>]*>/g, " ")
        .replace(/,/g, "");
      const displayFare =
        Number.parseInt(fareCellPlain.match(/(\d{4,})/)?.[1] ?? "0", 10) || 0;
      const detectedCurrencyFromCell =
        fareCellPlain.match(/\b(PKR|SAR|AED|GBP|USD)\b/i)?.[1]?.toUpperCase() ??
        "PKR";

      const bookBtnTag =
        actionCellHtml.match(/<button\b[^>]*\bbooknow\b[^>]*>/i)?.[0] ?? null;
      const callBtnTag =
        actionCellHtml.match(/<(?:button|a)\b[^>]*\bcallnow\b[^>]*>/i)?.[0] ??
        null;
      const btnTag = bookBtnTag ?? callBtnTag ?? "";
      const bookingStatus: "bookable" | "call_now" = bookBtnTag
        ? "bookable"
        : "call_now";

      const tourId =
        getAttr(btnTag, "data-tour_id") ??
        getAttr(btnTag, "data-fixid") ??
        actionCellHtml.match(/AG#\s*(\d+)/i)?.[1] ??
        `${containerSector}-${outboundDate}`;
      const agCode = `AG#${tourId}`;

      const currency = (
        getAttr(btnTag, "data-currency") ?? detectedCurrencyFromCell
      ).toUpperCase();

      const adultFarePkr =
        Number.parseInt(
          getAttr(btnTag, "data-adult_pkr") ??
            getAttr(btnTag, "data-price") ??
            String(displayFare),
          10,
        ) || displayFare;
      const childFarePkr =
        Number.parseInt(
          getAttr(btnTag, "data-child_pkr") ??
            getAttr(btnTag, "data-pchild") ??
            String(adultFarePkr),
          10,
        ) || adultFarePkr;
      const infantFarePkr =
        Number.parseInt(
          getAttr(btnTag, "data-infant_pkr") ??
            getAttr(btnTag, "data-pinfant") ??
            "0",
          10,
        ) || 0;
      const seatsAvailable = bookBtnTag
        ? Number.parseInt(getAttr(btnTag, "data-ava_seats") ?? "0", 10) || 0
        : 0;
      const rawTotSeats = getAttr(btnTag, "data-tot_seats");
      const totalSeats =
        rawTotSeats !== null ? Number.parseInt(rawTotSeats, 10) || null : null;
      const groupCategoryLabel =
        getAttr(btnTag, "data-group_cat") ??
        getAttr(btnTag, "data-goup_type") ??
        category.toUpperCase();
      const airline = (
        getAttr(btnTag, "data-airline") ?? containerAirline
      ).trim();

      const isDirect =
        isDirectFlightText(outboundFlight, outboundTime) &&
        (returnFlight === null ||
          isDirectFlightText(returnFlight, returnTime ?? ""));

      rows.push(
        GroupTicketRowSchema.parse({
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
        }),
      );
    }
  }

  return rows;
}

export function searchGroupTickets(
  tickets: GroupTicketRow[],
  rawFilters: TicketsSearchFilter = {},
): {
  totalScanned: number;
  matchedCount: number;
  effectiveMarkup: MarkupConfig;
  nearMisses: TicketNearMiss[];
  results: PricedGroupTicket[];
} {
  const f = TicketsSearchFilterSchema.parse(rawFilters);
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
    if (row.seatsAvailable < seatsRequired) {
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
    results: matched.slice(0, f.limit),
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

    const page = await getUpskyPage();
    const targetUrl = TICKET_CATEGORY_URLS[category];
    await gotoAuthenticatedPortalUrl(page, targetUrl, "networkidle");
    await page
      .locator(SELECTORS.ticketsPage.singleGroupRow)
      .first()
      .waitFor({ state: "attached", timeout: 8_000 })
      .catch(() => undefined);

    const html = await page.content();
    const tickets = parseTicketsHtml(html, category);
    const fetchedAtPkt = formatPktTimestamp();

    ticketsCache.set(category, {
      tickets,
      fetchedAtMs: Date.now(),
      fetchedAtPkt,
    });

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
