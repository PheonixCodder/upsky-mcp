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
} from "../domain/aliases.js";
import type { PackageTab, RoomTier } from "../domain/pricing.js";
import { formatPktTimestamp } from "../platform.js";
import { SELECTORS } from "./selectors.js";
import { gotoAuthenticatedPortalUrl } from "./session.js";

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

export const UmrahHotelOptionSchema = z.object({
  hotelOptionId: z.string(),
  entryNo: z.string().nullable(),
  packageCode: z.string(),
  makkahHotel: z.string(),
  makkahDistanceM: z.number().int().nonnegative().nullable(),
  makkahNights: z.number().int().nonnegative().nullable(),
  makkahShuttle: z.boolean(),
  madinahHotel: z.string(),
  madinahDistanceM: z.number().int().nonnegative().nullable(),
  madinahNights: z.number().int().nonnegative().nullable(),
  madinahShuttle: z.boolean(),
  totalHotelNights: z.number().int().nonnegative().nullable(),
  isMakkahOnly: z.boolean(),
  isCompleteDualHaramStay: z.boolean(),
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
  outboundLeg: FlightLegSchema.nullable(),
  returnLeg: FlightLegSchema.nullable(),
  hotelOptions: z.array(UmrahHotelOptionSchema),
});

export type UmrahPackageCard = z.infer<typeof UmrahPackageCardSchema>;

const MONTHS: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

export function parseHumanDateToIso(raw: string): string | null {
  const m = raw.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})/);
  if (!m) return null;
  const day = m[1]!.padStart(2, "0");
  const mon = MONTHS[m[2]!.toLowerCase()];
  const year = m[3]!;
  return mon ? `${year}-${mon}-${day}` : null;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&bull;|&#8226;/gi, "•")
    .replace(/&nbsp;/gi, " ");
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
 */
export function extractElementsByClass(
  html: string,
  tagName: string,
  classToken: string,
): Array<{ openTag: string; innerHtml: string; fullHtml: string }> {
  const results: Array<{ openTag: string; innerHtml: string; fullHtml: string }> = [];
  const openTagStarter = new RegExp(`<${tagName}\\b[^>]*>`, "gi");
  const tagWalker = new RegExp(`<(\\/?)${tagName}\\b[^>]*>`, "gi");
  const escapedClass = classToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const classMatcher = new RegExp(
    `\\bclass\\s*=\\s*["'][^"']*\\b${escapedClass}\\b[^"']*["']`,
    "i",
  );

  let startMatch: RegExpExecArray | null;
  while ((startMatch = openTagStarter.exec(html)) !== null) {
    const openTag = startMatch[0];
    if (!classMatcher.test(openTag)) continue;

    const blockStart = startMatch.index;
    const innerStart = blockStart + openTag.length;
    tagWalker.lastIndex = innerStart;

    let depth = 1;
    let walkMatch: RegExpExecArray | null;
    while (depth > 0 && (walkMatch = tagWalker.exec(html)) !== null) {
      const isClosing = walkMatch[1] === "/";
      const isSelfClosing = /\/>\s*$/.test(walkMatch[0]);
      if (isClosing) {
        depth--;
        if (depth === 0) {
          const innerEnd = walkMatch.index;
          const blockEnd = walkMatch.index + walkMatch[0].length;
          results.push({
            openTag,
            innerHtml: html.slice(innerStart, innerEnd),
            fullHtml: html.slice(blockStart, blockEnd),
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

function parseFlightLeg(rowHtml: string): FlightLeg {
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
  const mealIncluded = /\bmeal\s+included\b/i.test(legInfoText);
  const isDirect = isDirectFlightText(flightNumber, legInfoText);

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

function cleanHotelName(raw: string): string {
  return raw.replace(/\s+n$/i, "").replace(/\s+/g, " ").trim();
}

function isMissingHotelText(name: string): boolean {
  const trimmed = name.trim();
  return (
    trimmed.length === 0 ||
    /^[-—–]+$/.test(trimmed) ||
    /^(?:n\/?a|none|nil)$/i.test(trimmed)
  );
}

function parseHotelCell(cellHtml: string): {
  name: string;
  distanceM: number | null;
  nights: number | null;
  shuttle: boolean;
} {
  const rawName = firstInnerTextByClass(cellHtml, "div", "api-hotel-name");
  const name = cleanHotelName(rawName);
  const meta = firstInnerTextByClass(cellHtml, "div", "api-hotel-meta");
  const distMatch =
    meta.match(/(\d+)\s*m\s*from\s*Haram/i) ?? name.match(/\((\d+)\s*m\)/i);
  const nightsMatch = meta.match(/(\d+)\s*Nights?/i);
  const distanceM = distMatch ? Number.parseInt(distMatch[1]!, 10) : null;
  const nights = nightsMatch ? Number.parseInt(nightsMatch[1]!, 10) : null;
  const shuttle = /\bshuttle\b/i.test(name) || /\bshuttle\b/i.test(meta);
  return { name, distanceM, nights, shuttle };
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
    const comTypeRaw = getAttr(card.openTag, "data-comtype") ?? "0";
    const tab: PackageTab = comTypeRaw === "1" ? "commission" : "non_commission";
    const durationDays = Math.max(
      1,
      Number.parseInt(getAttr(card.openTag, "data-duration") ?? "1", 10) || 1,
    );
    const airline = (getAttr(card.openTag, "data-airline") ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const sector = (getAttr(card.openTag, "data-sector") ?? "")
      .trim()
      .toUpperCase();
    const departureDate = (getAttr(card.openTag, "data-date") ?? "").trim();
    const departureDayOfWeek = getIsoDayOfWeek(departureDate);
    const startingPricePkr =
      Number.parseInt(getAttr(card.openTag, "data-minprice") ?? "0", 10) || 0;
    const seatsAvailable =
      Number.parseInt(getAttr(card.openTag, "data-seats") ?? "0", 10) || 0;
    const rawDist = Number.parseInt(
      getAttr(card.openTag, "data-distance") ?? "",
      10,
    );
    const cardMinDistanceM = Number.isFinite(rawDist) && rawDist > 0 ? rawDist : null;
    const rawTransport = (getAttr(card.openTag, "data-transport") ?? "").trim();
    const transportRoute = rawTransport.length > 0 ? rawTransport.toUpperCase() : null;

    const posterMatch = card.innerHtml.match(/openPoster\(\s*['"]?(\d+)['"]?\s*\)/i);
    const selectMatch = card.innerHtml.match(
      /selectPackageWithMarkup\(\s*['"](\d+)['"]/i,
    );
    const firstBadge = firstInnerTextByClass(card.innerHtml, "span", "api-pkg-badge");
    const badgeDigits = firstBadge.match(/(\d+)/)?.[1];
    const packageId =
      posterMatch?.[1] ?? selectMatch?.[1] ?? badgeDigits ?? String(idx + 1);
    const packageCode = firstBadge || `UPV${packageId}`;

    const routeRows = extractElementsByClass(card.innerHtml, "div", "api-route-row");
    const outboundLeg = routeRows[0] ? parseFlightLeg(routeRows[0].innerHtml) : null;
    const returnLeg = routeRows[1] ? parseFlightLeg(routeRows[1].innerHtml) : null;
    const returnDate = returnLeg?.departureDateIso ?? null;
    const routePattern = detectRoutePattern(
      sector,
      outboundLeg?.toCity,
      returnLeg?.fromCity,
    );

    const tbodyBlock = extractElementsByClass(
      card.innerHtml,
      "div",
      "api-detail-tbody",
    )[0];
    const detailRows = tbodyBlock
      ? extractElementsByClass(tbodyBlock.innerHtml, "div", "api-detail-tr")
      : [];

    const hotelOptions: UmrahHotelOption[] = detailRows.map((row, rowIdx) => {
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
      let hotelOptionId = `${packageId}-${rowIdx + 1}`;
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
          const parsedPrice =
            !isEmptyTier && rawPriceStr !== null
              ? Number.parseInt(rawPriceStr, 10)
              : Number.NaN;
          basePricesPkr[tier] =
            Number.isFinite(parsedPrice) && parsedPrice >= 0 ? parsedPrice : null;

          const onclick = getAttr(cell.openTag, "onclick") ?? "";
          const callArgs = onclick.match(
            /selectPackageWithMarkup\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*,\s*this\s*(?:,\s*['"]([^'"]*)['"])?\s*\)/i,
          );
          if (callArgs) {
            hotelOptionId = callArgs[2]!;
            if (callArgs[4]) entryNo = callArgs[4];
          }
        }
      }

      const makkah = parseHotelCell(makkahCellHtml);
      const madinah = parseHotelCell(madinahCellHtml);

      const makkahMissing = isMissingHotelText(makkah.name);
      const madinahMissing = isMissingHotelText(madinah.name);
      const isMakkahOnly = !makkahMissing && madinahMissing;
      const totalHotelNights =
        makkah.nights !== null || madinah.nights !== null
          ? (makkah.nights ?? 0) + (madinah.nights ?? 0)
          : null;

      const dataWarnings: string[] = [];
      if (makkahMissing) {
        dataWarnings.push("Makkah hotel is missing on supplier row.");
      }
      if (madinahMissing) {
        dataWarnings.push("Madinah hotel is missing ('—') on supplier row.");
      }
      if (
        totalHotelNights !== null &&
        durationDays >= 7 &&
        totalHotelNights < durationDays - 2
      ) {
        dataWarnings.push(
          `Total hotel nights (${totalHotelNights}) are fewer than expected for a ${durationDays}-day package.`,
        );
      }

      const isCompleteDualHaramStay =
        !makkahMissing &&
        !madinahMissing &&
        (totalHotelNights === null ||
          durationDays < 7 ||
          totalHotelNights >= durationDays - 2);

      return UmrahHotelOptionSchema.parse({
        hotelOptionId,
        entryNo,
        packageCode: rowBadge,
        makkahHotel: makkah.name,
        makkahDistanceM: makkah.distanceM,
        makkahNights: makkah.nights,
        makkahShuttle: makkah.shuttle,
        madinahHotel: madinah.name,
        madinahDistanceM: madinah.distanceM,
        madinahNights: madinah.nights,
        madinahShuttle: madinah.shuttle,
        totalHotelNights,
        isMakkahOnly,
        isCompleteDualHaramStay,
        dataWarnings,
        basePricesPkr,
      });
    });

    cards.push(
      UmrahPackageCardSchema.parse({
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
        outboundLeg,
        returnLeg,
        hotelOptions,
      }),
    );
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
