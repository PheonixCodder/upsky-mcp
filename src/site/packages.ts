import { createHash } from "node:crypto";
import { z } from "zod";
import { getUpskyPage, withBrowserPageLock } from "../chrome.js";
import {
  DAYS_OF_WEEK,
  ROUTE_PATTERNS,
  TIME_WINDOWS,
  classifyTimeWindow,
  detectRoutePattern,
  getIsoDayOfWeek,
  isDirectFlightText,
  parseDepartureClockMinutes,
  parseFlexibleBaggageKg,
  resolveAirlineMetadata,
} from "../domain/aliases.js";
import {
  cleanCatalogHotelName,
  decodeHtmlEntities,
  extractDistanceMetersFromText,
  isBlankHotelName,
  isValidIsoCalendarDate,
  parseHumanDateToIso,
  parseIntegerAttr,
  resolveReturnDateWithRollover,
} from "../domain/normalize.js";
import type { PackageTab, RoomTier } from "../domain/pricing.js";
import { logger } from "../logger.js";
import { formatPktTimestamp } from "../platform.js";
import { assertUpskyCircuitClosed } from "./pacing.js";
import { SELECTORS } from "./selectors.js";
import { gotoAuthenticatedPortalUrl } from "./session.js";

export { parseHumanDateToIso };

export const FlightLegSchema = z.object({
  fromCity: z.string(),
  toCity: z.string(),
  departureDateLabel: z.string(),
  departureDateIso: z.string().nullable(),
  departureTime: z.string(),
  departureTimeWindow: z.enum(TIME_WINDOWS).nullable(),
  arrivalDateLabel: z.string(),
  arrivalTime: z.string(),
  flightNumber: z.string(),
  baggageKg: z.number().int().nonnegative().nullable(),
  mealIncluded: z.boolean(),
  isDirect: z.boolean(),
});

export type FlightLeg = z.infer<typeof FlightLegSchema>;

export const TRANSPORT_NEGATION_RE =
  /^(?:no|none|n\/a|nil|false|0|without(?:\s+transport)?|not\s*included)$/i;

export const HotelStaySegmentSchema = z.object({
  leg: z.number().int().positive(),
  city: z.enum(["makkah", "madinah"]),
  hotelName: z.string().trim().min(1).max(160),
  stars: z.number().int().min(1).max(5).nullable(),
  distanceMeters: z.number().int().min(0).max(50_000).nullable(),
  isShuttle: z.boolean(),
  orSimilar: z.boolean().optional(),
  nights: z.number().int().nonnegative().max(90).nullable(),
});

export type HotelStaySegment = z.infer<typeof HotelStaySegmentSchema>;

export const UmrahHotelOptionSchema = z.object({
  hotelOptionId: z.string(),
  entryNo: z.string().nullable(),
  packageCode: z.string(),
  makkahHotel: z.string(),
  makkahStars: z.number().int().min(1).max(5).nullable().optional(),
  makkahOrSimilar: z.boolean().optional(),
  makkahDistanceM: z.number().int().nonnegative().nullable(),
  makkahNights: z.number().int().nonnegative().nullable(),
  makkahShuttle: z.boolean(),
  madinahHotel: z.string(),
  madinahStars: z.number().int().min(1).max(5).nullable().optional(),
  madinahOrSimilar: z.boolean().optional(),
  madinahDistanceM: z.number().int().nonnegative().nullable(),
  madinahNights: z.number().int().nonnegative().nullable(),
  madinahShuttle: z.boolean(),
  totalHotelNights: z.number().int().nonnegative().nullable(),
  isMakkahOnly: z.boolean(),
  isCompleteDualHaramStay: z.boolean(),
  stays: z.array(HotelStaySegmentSchema).optional(),
  dataWarnings: z.array(z.string()),
  basePricesPkr: z.object({
    sharing: z.number().nonnegative().nullable(),
    quint: z.number().nonnegative().nullable(),
    quad: z.number().nonnegative().nullable(),
    triple: z.number().nonnegative().nullable(),
    double: z.number().nonnegative().nullable(),
  }),
});

export type UmrahHotelOption = z.infer<typeof UmrahHotelOptionSchema>;

export const UmrahPackageCardSchema = z.object({
  packageId: z.string(),
  packageCode: z.string(),
  tab: z.enum(["non_commission", "commission"]),
  durationDays: z.number().int().positive(),
  airline: z.string(),
  sector: z.string(),
  routePattern: z.enum(ROUTE_PATTERNS),
  departureDate: z.string(),
  departureDayOfWeek: z.enum(DAYS_OF_WEEK).nullable(),
  returnDate: z.string().nullable(),
  startingPricePkr: z.number().nonnegative(),
  seatsAvailable: z.number().int().nonnegative(),
  cardMinDistanceM: z.number().int().nonnegative().nullable(),
  transportRoute: z.string().nullable(),
  includesTransport: z.boolean().optional(),
  outboundLeg: FlightLegSchema.nullable(),
  returnLeg: FlightLegSchema.nullable(),
  hotelOptions: z.array(UmrahHotelOptionSchema),
});

export type UmrahPackageCard = z.infer<typeof UmrahPackageCardSchema>;

function shortStableHash(seed: string): string {
  return `h${createHash("sha256").update(seed).digest("hex").slice(0, 10)}`;
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function getAttr(openTag: string, attrName: string): string | null {
  const re = new RegExp(
    `\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "i",
  );
  const m = openTag.match(re);
  if (!m) return null;
  return decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? "");
}

/**
 * Extracts balanced `<tag ... class="...classToken...">...</tag>` blocks safely across nested HTML.
 * Strips HTML comments, handles quoted `>` in attributes, and bounds class tokens by whitespace (E-090, E-095).
 */
export function extractElementsByClass(
  html: string,
  tagName: string,
  classToken: string,
): Array<{ openTag: string; innerHtml: string; fullHtml: string }> {
  const cleanHtml = html.replace(/<!--[\s\S]*?-->/g, "");
  const results: Array<{ openTag: string; innerHtml: string; fullHtml: string }> = [];
  const openTagStarter = new RegExp(
    `<${tagName}\\b(?:[^>"']|"[^"]*"|'[^']*')*>`,
    "gi",
  );
  const tagWalker = new RegExp(
    `<(\\/?)${tagName}\\b(?:[^>"']|"[^"]*"|'[^']*')*>`,
    "gi",
  );
  const targetClassLower = classToken.trim().toLowerCase();

  let startMatch: RegExpExecArray | null;
  while ((startMatch = openTagStarter.exec(cleanHtml)) !== null) {
    const openTag = startMatch[0];
    const classAttr = getAttr(openTag, "class");
    if (!classAttr) continue;
    const tokens = classAttr
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (!tokens.includes(targetClassLower)) continue;

    const blockStart = startMatch.index;
    const innerStart = blockStart + openTag.length;
    tagWalker.lastIndex = innerStart;

    let depth = 1;
    let walkMatch: RegExpExecArray | null;
    while (depth > 0 && (walkMatch = tagWalker.exec(cleanHtml)) !== null) {
      const isClosing = walkMatch[1] === "/";
      const isSelfClosing = /\/>\s*$/.test(walkMatch[0]);
      if (isClosing) {
        depth--;
        if (depth === 0) {
          const innerEnd = walkMatch.index;
          const blockEnd = walkMatch.index + walkMatch[0].length;
          results.push({
            openTag,
            innerHtml: cleanHtml.slice(innerStart, innerEnd),
            fullHtml: cleanHtml.slice(blockStart, blockEnd),
          });
          openTagStarter.lastIndex = blockEnd;
          break;
        }
      } else if (!isSelfClosing) {
        depth++;
      }
    }
  }

  return results;
}

function firstInnerTextByClass(
  html: string,
  tagName: string,
  classToken: string,
): string {
  const found = extractElementsByClass(html, tagName, classToken)[0];
  return found ? stripTags(found.innerHtml) : "";
}

function parseFlightLeg(rowHtml: string, sector = ""): FlightLeg {
  const ends = extractElementsByClass(rowHtml, "div", "api-route-end");
  const depHtml = ends[0]?.innerHtml ?? "";
  const arrHtml = ends[1]?.innerHtml ?? "";

  const fromCity = firstInnerTextByClass(depHtml, "div", "api-city-pill");
  const departureDateLabel = firstInnerTextByClass(
    depHtml,
    "span",
    "api-route-airport",
  );
  const departureTime = firstInnerTextByClass(depHtml, "span", "api-route-time");
  const departureTimeWindow = classifyTimeWindow(
    parseDepartureClockMinutes(departureTime),
  );

  const toCity = firstInnerTextByClass(arrHtml, "div", "api-city-pill");
  const arrivalDateLabel = firstInnerTextByClass(
    arrHtml,
    "span",
    "api-route-airport",
  );
  const arrivalTime = firstInnerTextByClass(arrHtml, "span", "api-route-time");

  const flightNumber = firstInnerTextByClass(rowHtml, "div", "api-leg-flight");
  const legInfoBlock = extractElementsByClass(rowHtml, "div", "api-leg-info")[0];
  const legInfoText = legInfoBlock ? stripTags(legInfoBlock.innerHtml) : "";
  const baggageKg = parseFlexibleBaggageKg(legInfoText);
  const mealIncluded =
    !/\bno\s+meal\b|\bmeal\s+not\s+included\b|\bwithout\s+meal\b/i.test(
      legInfoText,
    ) && /\bmeal\s+included\b/i.test(legInfoText);
  const isDirect = isDirectFlightText(flightNumber, legInfoText, sector);

  return {
    fromCity,
    toCity,
    departureDateLabel,
    departureDateIso: parseHumanDateToIso(departureDateLabel),
    departureTime,
    departureTimeWindow,
    arrivalDateLabel,
    arrivalTime,
    flightNumber,
    baggageKg,
    mealIncluded,
    isDirect,
  };
}

function extractInlineStars(raw: string): number | null {
  const m = raw.match(/\b([1-5])\s*(?:★|☆|-?\s*stars?\b|\*(?=\s|$|[),.;:]))/i);
  return m ? Number.parseInt(m[1]!, 10) : null;
}

function parseHotelCell(
  cellHtml: string,
  city: "makkah" | "madinah",
): {
  name: string;
  stars: number | null;
  orSimilar: boolean;
  distanceM: number | null;
  nights: number | null;
  shuttle: boolean;
  isMissing: boolean;
  stays: Array<Omit<HotelStaySegment, "leg">>;
} {
  const nameBlocks = extractElementsByClass(cellHtml, "div", "api-hotel-name")
    .map((b) => stripTags(b.innerHtml))
    .filter((t) => t.length > 0);
  const metaBlocks = extractElementsByClass(cellHtml, "div", "api-hotel-meta")
    .map((b) => stripTags(b.innerHtml))
    .filter((t) => t.length > 0);

  if (nameBlocks.length === 0) {
    return {
      name: "",
      stars: null,
      orSimilar: false,
      distanceM: null,
      nights: null,
      shuttle: false,
      isMissing: true,
      stays: [],
    };
  }

  const stays: Array<Omit<HotelStaySegment, "leg">> = [];

  if (nameBlocks.length > 1) {
    const firstMeta = metaBlocks[0] ?? "";
    const firstMetaParts = firstMeta.split(/\s*\+\s*/);
    const allNightsFromFirstMeta = Array.from(
      firstMeta.matchAll(/(\d+)\s*Nights?/gi),
    ).map((m) => Number.parseInt(m[1]!, 10));

    for (let i = 0; i < nameBlocks.length; i++) {
      const rawName = nameBlocks[i]!;
      const segMeta =
        metaBlocks.length === nameBlocks.length
          ? (metaBlocks[i] ?? "")
          : (metaBlocks[i] ??
            (firstMetaParts.length === nameBlocks.length
              ? firstMetaParts[i]!
              : firstMeta));
      const segNightsMatch = segMeta.match(/(\d+)\s*Nights?/i);
      const nights =
        metaBlocks.length === nameBlocks.length
          ? segNightsMatch
            ? Number.parseInt(segNightsMatch[1]!, 10)
            : null
          : (allNightsFromFirstMeta[i] ?? null);

      const cleaned = cleanCatalogHotelName(rawName);
      if (cleaned.isBlank || isBlankHotelName(cleaned.cleanName)) continue;
      const stars = extractInlineStars(`${rawName} ${segMeta}`);
      const distanceMeters = extractDistanceMetersFromText(
        metaBlocks.length === nameBlocks.length ||
          firstMetaParts.length === nameBlocks.length
          ? `${segMeta} ${rawName}`
          : `${rawName} ${segMeta}`,
      );
      const isShuttle =
        /\bshuttle\b/i.test(rawName) || /\bshuttle\b/i.test(segMeta);

      stays.push({
        city,
        hotelName: cleaned.cleanName.slice(0, 160).trim(),
        stars,
        distanceMeters,
        isShuttle,
        ...(cleaned.orSimilar ? { orSimilar: true } : {}),
        nights,
      });
    }
  } else {
    const rawName = nameBlocks[0]!;
    const combinedMeta = metaBlocks.join(" • ");
    const allNights = Array.from(
      combinedMeta.matchAll(/(\d+)\s*Nights?/gi),
    ).map((m) => Number.parseInt(m[1]!, 10));

    const splitCandidates = rawName
      .split(/\s*\+\s*|\s+[x×]\s+/i)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    const cleanedCandidates = splitCandidates
      .map((rawPart) => ({
        rawPart,
        cleaned: cleanCatalogHotelName(rawPart),
      }))
      .filter(
        (entry) =>
          !entry.cleaned.isBlank && !isBlankHotelName(entry.cleaned.cleanName),
      );
    const distinctCandidateNames = new Set(
      cleanedCandidates.map((entry) => entry.cleaned.cleanName.toLowerCase()),
    );

    if (cleanedCandidates.length >= 2 && distinctCandidateNames.size >= 2) {
      const metaParts = combinedMeta.split(/\s*\+\s*/);
      for (let i = 0; i < cleanedCandidates.length; i++) {
        const { rawPart, cleaned } = cleanedCandidates[i]!;
        const segMeta =
          metaParts.length === cleanedCandidates.length
            ? metaParts[i]!
            : combinedMeta;
        const stars = extractInlineStars(`${rawPart} ${segMeta}`);
        const distanceMeters = extractDistanceMetersFromText(
          metaParts.length === cleanedCandidates.length
            ? `${segMeta} ${rawPart}`
            : rawPart,
        );
        const isShuttle =
          /\bshuttle\b/i.test(rawPart) || /\bshuttle\b/i.test(segMeta);
        const nights = allNights[i] ?? null;

        stays.push({
          city,
          hotelName: cleaned.cleanName.slice(0, 160).trim(),
          stars,
          distanceMeters:
            distanceMeters ?? extractDistanceMetersFromText(combinedMeta),
          isShuttle,
          ...(cleaned.orSimilar ? { orSimilar: true } : {}),
          nights,
        });
      }
    } else {
      const cleaned = cleanCatalogHotelName(rawName);
      if (!cleaned.isBlank && !isBlankHotelName(cleaned.cleanName)) {
        const stars = extractInlineStars(`${rawName} ${combinedMeta}`);
        const distanceMeters = extractDistanceMetersFromText(
          `${combinedMeta} ${rawName}`,
        );
        const nights =
          allNights.length > 0
            ? allNights.reduce((sum, n) => sum + n, 0)
            : null;
        const isShuttle =
          /\bshuttle\b/i.test(rawName) || /\bshuttle\b/i.test(combinedMeta);

        stays.push({
          city,
          hotelName: cleaned.cleanName.slice(0, 160).trim(),
          stars,
          distanceMeters,
          isShuttle,
          ...(cleaned.orSimilar ? { orSimilar: true } : {}),
          nights,
        });
      }
    }
  }

  if (stays.length === 0) {
    return {
      name: "",
      stars: null,
      orSimilar: false,
      distanceM: null,
      nights: null,
      shuttle: false,
      isMissing: true,
      stays: [],
    };
  }

  const distinctNames: string[] = [];
  const seenNames = new Set<string>();
  for (const s of stays) {
    const key = s.hotelName.toLowerCase();
    if (!seenNames.has(key)) {
      seenNames.add(key);
      distinctNames.push(s.hotelName);
    }
  }
  const name = distinctNames.join(" + ").slice(0, 160).trim();
  const knownNights = stays
    .map((s) => s.nights)
    .filter((n): n is number => n !== null);
  const nights =
    knownNights.length > 0
      ? knownNights.reduce((sum, n) => sum + n, 0)
      : null;
  const stars = stays.map((s) => s.stars).find((s) => s !== null) ?? null;
  const knownDistances = stays
    .map((s) => s.distanceMeters)
    .filter((d): d is number => d !== null);
  const distanceM =
    knownDistances.length > 0 ? Math.max(...knownDistances) : null;
  const shuttle = stays.some((s) => s.isShuttle);
  const orSimilar = stays.some((s) => Boolean(s.orSimilar));

  return {
    name,
    stars,
    orSimilar,
    distanceM,
    nights,
    shuttle,
    isMissing: false,
    stays,
  };
}

function mapDataLabelToRoomTier(label: string | null): RoomTier | null {
  if (!label) return null;
  const lower = label.trim().toLowerCase();
  if (lower === "sharing" || lower === "shared") return "sharing";
  if (lower === "quint") return "quint";
  if (lower === "quad") return "quad";
  if (lower === "triple") return "triple";
  if (lower === "double") return "double";
  return null;
}

/**
 * Pure, deterministic parser for `https://upsky.pk/package2/index.php` HTML (Spec 0003 & 0008).
 * Extracts both Non-Commission and Commission cards, all nested `.api-detail-tr` hotel rows,
 * route patterns, time windows, and incomplete-stay supplier warnings (`UPV596:677`).
 */
export function parsePackagesHtml(html: string): UmrahPackageCard[] {
  const cardBlocks = extractElementsByClass(html, "div", "api-flight-card");
  const cards: UmrahPackageCard[] = [];

  for (let idx = 0; idx < cardBlocks.length; idx++) {
    const card = cardBlocks[idx]!;
    const comTypeRaw = (getAttr(card.openTag, "data-comtype") ?? "0").trim();
    const tab: PackageTab = comTypeRaw === "1" ? "commission" : "non_commission";
    const rawAirlineAttr = (getAttr(card.openTag, "data-airline") ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const sector = (getAttr(card.openTag, "data-sector") ?? "")
      .trim()
      .toUpperCase();

    const routeRows = extractElementsByClass(card.innerHtml, "div", "api-route-row");
    const outboundLeg = routeRows[0]
      ? parseFlightLeg(routeRows[0].innerHtml, sector)
      : null;
    const rawReturnLeg = routeRows[1]
      ? parseFlightLeg(routeRows[1].innerHtml, sector)
      : null;
    const inferredAirline =
      rawAirlineAttr.length === 0
        ? resolveAirlineMetadata("", [
            outboundLeg?.flightNumber,
            rawReturnLeg?.flightNumber,
          ])
        : null;
    const airline =
      rawAirlineAttr.length > 0
        ? rawAirlineAttr
        : inferredAirline && inferredAirline.airlineName !== "Unknown Airline"
          ? inferredAirline.airlineName
          : (inferredAirline?.airlineIataCode ?? "");

    const attrDepDate = (getAttr(card.openTag, "data-date") ?? "").trim();
    const departureDate = isValidIsoCalendarDate(attrDepDate)
      ? attrDepDate
      : (outboundLeg?.departureDateIso ?? "");
    if (!isValidIsoCalendarDate(departureDate)) {
      logger.warn("Skipping malformed UpSky package card without valid departureDate", {
        cardIndex: idx,
        airline,
        sector,
        rawDate: attrDepDate,
      });
      continue;
    }

    const departureDayOfWeek = getIsoDayOfWeek(departureDate);
    const rolloverReturn = resolveReturnDateWithRollover(
      departureDate,
      rawReturnLeg?.departureDateIso ?? null,
    );
    const returnLeg =
      rawReturnLeg && !rolloverReturn.invalidBeforeOutbound
        ? {
            ...rawReturnLeg,
            ...(rolloverReturn.returnDate
              ? { departureDateIso: rolloverReturn.returnDate }
              : {}),
          }
        : null;
    const returnDate = rolloverReturn.returnDate;

    const startingPricePkr = parseIntegerAttr(
      getAttr(card.openTag, "data-minprice"),
      0,
    );
    const seatsAvailable = parseIntegerAttr(
      getAttr(card.openTag, "data-seats"),
      0,
    );
    const rawDist = parseIntegerAttr(getAttr(card.openTag, "data-distance"), 0);
    const cardMinDistanceM = rawDist > 0 ? rawDist : null;
    const rawTransport = (getAttr(card.openTag, "data-transport") ?? "").trim();
    const transportRoute =
      rawTransport.length > 0 ? rawTransport.toUpperCase() : null;
    const isWithFlightCard =
      sector.length > 0 || outboundLeg !== null || returnLeg !== null;
    const includesTransport =
      rawTransport.length > 0
        ? !TRANSPORT_NEGATION_RE.test(rawTransport)
        : isWithFlightCard;

    const posterMatch = card.innerHtml.match(/openPoster\(\s*['"]?(\d+)['"]?\s*\)/i);
    const selectMatch = card.innerHtml.match(
      /selectPackageWithMarkup\(\s*['"](\d+)['"]/i,
    );
    const firstBadge = firstInnerTextByClass(card.innerHtml, "span", "api-pkg-badge");
    const badgeDigits = firstBadge.match(/(\d+)/)?.[1];
    const fallbackPkgId = shortStableHash(
      `${tab}|${airline}|${sector}|${departureDate}|${outboundLeg?.flightNumber ?? ""}|${returnLeg?.flightNumber ?? ""}|${startingPricePkr}`,
    );
    const packageId =
      posterMatch?.[1] ?? selectMatch?.[1] ?? badgeDigits ?? fallbackPkgId;
    const packageCode = firstBadge || `UPV${packageId}`;

    const routePattern = detectRoutePattern(
      sector,
      outboundLeg?.toCity,
      returnLeg?.fromCity,
    );

    const parsedAttrDuration = parseIntegerAttr(
      getAttr(card.openTag, "data-duration"),
      0,
    );
    const dateDerivedDuration =
      returnDate && returnDate >= departureDate
        ? Math.round(
            (Date.parse(`${returnDate}T00:00:00Z`) -
              Date.parse(`${departureDate}T00:00:00Z`)) /
              86_400_000,
          ) + 1
        : 0;

    const tbodyBlock = extractElementsByClass(
      card.innerHtml,
      "div",
      "api-detail-tbody",
    )[0];
    const detailRows = tbodyBlock
      ? extractElementsByClass(tbodyBlock.innerHtml, "div", "api-detail-tr")
      : [];

    const provisionalDurationDays =
      parsedAttrDuration > 0
        ? parsedAttrDuration
        : dateDerivedDuration > 0
          ? dateDerivedDuration
          : 1;

    const rawOptions: UmrahHotelOption[] = [];
    for (let rowIdx = 0; rowIdx < detailRows.length; rowIdx++) {
      const row = detailRows[rowIdx]!;
      const rowBadge =
        firstInnerTextByClass(row.innerHtml, "span", "api-pkg-badge") ||
        packageCode;
      const cells = extractElementsByClass(row.innerHtml, "div", "api-detail-cell");

      let makkahCellHtml = "";
      let madinahCellHtml = "";
      const basePricesPkr: UmrahHotelOption["basePricesPkr"] = {
        sharing: null,
        quint: null,
        quad: null,
        triple: null,
        double: null,
      };
      let extractedHotelOptionId: string | null = null;
      let entryNo: string | null = null;

      for (const cell of cells) {
        const label = getAttr(cell.openTag, "data-label");
        if (label && /makkah/i.test(label)) {
          makkahCellHtml = cell.innerHtml;
          continue;
        }
        if (label && /madin/i.test(label)) {
          madinahCellHtml = cell.innerHtml;
          continue;
        }
        const tier = mapDataLabelToRoomTier(label);
        if (tier) {
          const isEmptyTier = /\bapi-room-empty\b/i.test(cell.openTag);
          const rawPriceStr = getAttr(cell.openTag, "data-base-price");
          basePricesPkr[tier] =
            !isEmptyTier && rawPriceStr !== null && /\d/.test(rawPriceStr)
              ? parseIntegerAttr(rawPriceStr, 0)
              : null;

          const onclick = getAttr(cell.openTag, "onclick") ?? "";
          const callArgs = onclick.match(
            /selectPackageWithMarkup\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*,\s*this\s*(?:,\s*['"]([^'"]*)['"])?\s*\)/i,
          );
          if (callArgs) {
            extractedHotelOptionId = callArgs[2]!;
            if (callArgs[4]) entryNo = callArgs[4];
          }
        }
      }

      const makkah = parseHotelCell(makkahCellHtml, "makkah");
      const madinah = parseHotelCell(madinahCellHtml, "madinah");

      const orderedRawStays =
        makkah.stays.length === 2 && madinah.stays.length === 1
          ? [makkah.stays[0]!, madinah.stays[0]!, makkah.stays[1]!]
          : [...makkah.stays, ...madinah.stays];
      const stays: HotelStaySegment[] = orderedRawStays.map((seg, i) => ({
        ...seg,
        leg: i + 1,
      }));

      const makkahMissing = makkah.isMissing;
      const madinahMissing = madinah.isMissing;
      const isMakkahOnly = !makkahMissing && madinahMissing;
      const totalHotelNights =
        makkah.nights !== null || madinah.nights !== null
          ? (makkah.nights ?? 0) + (madinah.nights ?? 0)
          : null;

      const hotelOptionId =
        extractedHotelOptionId ??
        shortStableHash(
          `${packageId}|${makkah.name}|${makkah.nights ?? ""}|${madinah.name}|${madinah.nights ?? ""}|${basePricesPkr.sharing ?? ""}|${basePricesPkr.quad ?? ""}|${basePricesPkr.triple ?? ""}|${basePricesPkr.double ?? ""}`,
        );

      const effectiveDuration =
        provisionalDurationDays > 1
          ? provisionalDurationDays
          : totalHotelNights !== null && totalHotelNights > 0
            ? totalHotelNights + 1
            : 1;

      const dataWarnings: string[] = [];
      if (makkahMissing) {
        dataWarnings.push("Makkah hotel is missing on supplier row.");
      }
      if (madinahMissing) {
        dataWarnings.push("Madinah hotel is missing ('—') on supplier row.");
      }
      if (rolloverReturn.invalidBeforeOutbound) {
        dataWarnings.push(
          "Return leg date preceded outbound date and was cleared.",
        );
      }
      if (
        totalHotelNights !== null &&
        effectiveDuration >= 7 &&
        totalHotelNights < effectiveDuration - 2
      ) {
        dataWarnings.push(
          `Total hotel nights (${totalHotelNights}) are fewer than expected for a ${effectiveDuration}-day package.`,
        );
      }

      const isCompleteDualHaramStay =
        !makkahMissing &&
        !madinahMissing &&
        (totalHotelNights === null ||
          effectiveDuration < 7 ||
          totalHotelNights >= effectiveDuration - 2);

      const parsedOption = UmrahHotelOptionSchema.safeParse({
        hotelOptionId,
        entryNo,
        packageCode: rowBadge,
        makkahHotel: makkah.name,
        makkahStars: makkah.stars,
        makkahOrSimilar: makkah.orSimilar,
        makkahDistanceM: makkah.distanceM,
        makkahNights: makkah.nights,
        makkahShuttle: makkah.shuttle,
        madinahHotel: madinah.name,
        madinahStars: madinah.stars,
        madinahOrSimilar: madinah.orSimilar,
        madinahDistanceM: madinah.distanceM,
        madinahNights: madinah.nights,
        madinahShuttle: madinah.shuttle,
        totalHotelNights,
        isMakkahOnly,
        isCompleteDualHaramStay,
        ...(stays.length > 0 ? { stays } : {}),
        dataWarnings,
        basePricesPkr,
      });

      if (!parsedOption.success) {
        logger.warn("Skipping malformed UpSky package hotel option row", {
          packageId,
          rowIndex: rowIdx,
          issues: parsedOption.error.issues.map((i) => i.message),
        });
        continue;
      }
      rawOptions.push(parsedOption.data);
    }

    // Disambiguate duplicate hotelOptionIds using entryNo or content hash (E-092)
    const optionIdCounts = new Map<string, number>();
    for (const opt of rawOptions) {
      optionIdCounts.set(
        opt.hotelOptionId,
        (optionIdCounts.get(opt.hotelOptionId) ?? 0) + 1,
      );
    }
    const seenFinalOptionIds = new Set<string>();
    const hotelOptions: UmrahHotelOption[] = rawOptions.map((opt) => {
      let finalId = opt.hotelOptionId;
      if ((optionIdCounts.get(opt.hotelOptionId) ?? 0) > 1) {
        const entrySuffix = opt.entryNo?.trim();
        finalId = entrySuffix
          ? `${opt.hotelOptionId}~${entrySuffix}`
          : `${opt.hotelOptionId}~${shortStableHash(`${opt.makkahHotel}|${opt.madinahHotel}|${opt.basePricesPkr.quad ?? ""}`).slice(1, 7)}`;
      }
      if (seenFinalOptionIds.has(finalId)) {
        finalId = `${finalId}~${shortStableHash(`${finalId}|${seenFinalOptionIds.size}|${opt.makkahHotel}|${opt.madinahHotel}`).slice(1, 7)}`;
      }
      seenFinalOptionIds.add(finalId);
      return finalId === opt.hotelOptionId
        ? opt
        : { ...opt, hotelOptionId: finalId };
    });

    const maxHotelNights = hotelOptions.reduce(
      (maxN, o) =>
        o.totalHotelNights !== null && o.totalHotelNights > maxN
          ? o.totalHotelNights
          : maxN,
      0,
    );
    const durationDays =
      parsedAttrDuration > 0
        ? parsedAttrDuration
        : dateDerivedDuration > 0
          ? dateDerivedDuration
          : maxHotelNights > 0
            ? maxHotelNights + 1
            : 1;

    const parsedCard = UmrahPackageCardSchema.safeParse({
      packageId,
      packageCode,
      tab,
      durationDays,
      airline,
      sector,
      routePattern,
      departureDate,
      departureDayOfWeek,
      returnDate,
      startingPricePkr,
      seatsAvailable,
      cardMinDistanceM,
      transportRoute,
      includesTransport,
      outboundLeg,
      returnLeg,
      hotelOptions,
    });

    if (!parsedCard.success) {
      logger.warn("Skipping malformed UpSky package card", {
        packageId,
        issues: parsedCard.error.issues.map((i) => i.message),
      });
      continue;
    }

    cards.push(parsedCard.data);
  }

  return cards;
}

const CACHE_TTL_MS = 180_000;

interface PackagesCacheSnapshot {
  packages: UmrahPackageCard[];
  fetchedAtMs: number;
  fetchedAtPkt: string;
}

let packagesCache: PackagesCacheSnapshot | null = null;

export function clearPackagesCache(): void {
  packagesCache = null;
}

/**
 * Live Playwright extractor for `https://upsky.pk/package2/index.php` with FIFO browser lock,
 * post-navigation PHPSESSID recovery, zero-card cache-poisoning guard, and 180s TTL (Spec 0008 AC-1, AC-2).
 */
export async function fetchFullUmrahPackages(options?: {
  refresh?: boolean;
}): Promise<{
  packages: UmrahPackageCard[];
  cached: boolean;
  cacheAgeSeconds: number;
  fetchedAtPkt: string;
  domWarning?: string;
}> {
  const now = Date.now();
  if (
    !options?.refresh &&
    packagesCache &&
    now - packagesCache.fetchedAtMs < CACHE_TTL_MS
  ) {
    return {
      packages: packagesCache.packages,
      cached: true,
      cacheAgeSeconds: Math.max(
        0,
        Math.round((now - packagesCache.fetchedAtMs) / 1_000),
      ),
      fetchedAtPkt: packagesCache.fetchedAtPkt,
    };
  }

  return withBrowserPageLock(async () => {
    const insideNow = Date.now();
    if (
      !options?.refresh &&
      packagesCache &&
      insideNow - packagesCache.fetchedAtMs < CACHE_TTL_MS
    ) {
      return {
        packages: packagesCache.packages,
        cached: true,
        cacheAgeSeconds: Math.max(
          0,
          Math.round((insideNow - packagesCache.fetchedAtMs) / 1_000),
        ),
        fetchedAtPkt: packagesCache.fetchedAtPkt,
      };
    }

    assertUpskyCircuitClosed();
    const page = await getUpskyPage();
    await gotoAuthenticatedPortalUrl(
      page,
      SELECTORS.urls.fullUmrahPackages,
      "domcontentloaded",
    );
    await page
      .locator(SELECTORS.packagesPage.packageCard)
      .first()
      .waitFor({ state: "attached", timeout: 20_000 })
      .catch(() => undefined);

    const html = await page.content();
    const packages = parsePackagesHtml(html);
    const fetchedAtPkt = formatPktTimestamp();

    if (packages.length === 0) {
      return {
        packages: [],
        cached: false,
        cacheAgeSeconds: 0,
        fetchedAtPkt,
        domWarning:
          "Authenticated package2/index.php returned 0 .api-flight-card elements (not cached). Portal inventory may be temporarily empty or DOM selectors changed.",
      };
    }

    packagesCache = {
      packages,
      fetchedAtMs: Date.now(),
      fetchedAtPkt,
    };

    return { packages, cached: false, cacheAgeSeconds: 0, fetchedAtPkt };
  });
}
