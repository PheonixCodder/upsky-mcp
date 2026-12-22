import { z } from "zod";
import { getUpskyPage, withBrowserPageLock } from "../chrome.js";
import {
  cleanCatalogHotelName,
  decodeHtmlEntities,
  extractDistanceMetersFromText,
} from "../domain/normalize.js";
import type { AlRamlahCalculatorCatalogHotelV2 } from "../formatters/alramlah-studio.js";
import { logger } from "../logger.js";
import { extractElementsByClass } from "./packages.js";
import { assertUpskyCircuitClosed } from "./pacing.js";
import { SELECTORS } from "./selectors.js";
import { gotoAuthenticatedPortalUrl } from "./session.js";

export const QA_PLACEHOLDER_HOTEL_RE = /^(?:abc|xyz)\b|\btesting\b/i;

export const ScrapedHotelRateSchema = z.object({
  vendorHotelRef: z.string().min(1),
  name: z.string().trim().min(1).max(160),
  city: z.enum(["makkah", "madinah"]),
  stars: z.number().nullable(),
  distanceMeters: z.number().nullable(),
  isShuttle: z.boolean(),
  orSimilar: z.boolean().optional(),
  road: z.string().nullable(),
  sharingNetNightlyPkr: z.number().positive().nullable().optional(),
  privateRoomNetNightlyPkr: z.number().positive().nullable().optional(),
});

const KNOWN_ROADS: readonly [RegExp, string][] = [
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

function cleanText(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function slugifyHotel(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "hotel"
  );
}

function extractStars(text: string): number | null {
  const m = text.match(/\b([1-5])\s*(?:★|☆|-?\s*stars?\b|\*(?=\s|$|[),.;:]))/i);
  return m ? Number.parseInt(m[1]!, 10) : null;
}

function extractRoad(text: string): string | null {
  for (const [pattern, label] of KNOWN_ROADS) {
    if (pattern.test(text)) return label;
  }
  return null;
}

function extractExplicitPkrRate(
  text: string,
  allowBarePkrFromHeader = false,
): number | null {
  if (!text) return null;
  if (/\b(?:SAR|SR|USD|AED|OMR|BHD|QAR|KWD|GBP|EUR)\b/i.test(text) && !/\bPKR\b/i.test(text)) {
    return null;
  }
  const explicit = text.match(/\b(?:PKR|RS\.?)\s*[:.]?\s*([\d,]{3,})/i);
  if (explicit) {
    const parsed = Number.parseInt(explicit[1]!.replace(/,/g, ""), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  if (allowBarePkrFromHeader) {
    const bare = text.match(/\b([\d,]{3,})\b/);
    if (bare) {
      const parsed = Number.parseInt(bare[1]!.replace(/,/g, ""), 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    }
  }
  return null;
}

interface TableColumnMap {
  nameCol: number;
  distanceCol: number;
  roadCol: number;
  sharingCol: number;
  privateCol: number;
  sharingHeaderHasPkr: boolean;
  privateHeaderHasPkr: boolean;
}

function buildTableColumnMap(headers: string[]): TableColumnMap {
  let nameCol = -1;
  let distanceCol = -1;
  let roadCol = -1;
  let sharingCol = -1;
  let privateCol = -1;
  let sharingHeaderHasPkr = false;
  let privateHeaderHasPkr = false;

  headers.forEach((h, idx) => {
    const lower = h.toLowerCase();
    if (nameCol === -1 && /\b(?:hotel|property|name)\b/.test(lower)) {
      nameCol = idx;
    }
    if (
      distanceCol === -1 &&
      /\b(?:dist|haram|nabawi|meter|walk|shuttle)\b/.test(lower)
    ) {
      distanceCol = idx;
    }
    if (roadCol === -1 && /\b(?:road|street|location|area)\b/.test(lower)) {
      roadCol = idx;
    }
    if (sharingCol === -1 && /\bshar/.test(lower)) {
      sharingCol = idx;
      sharingHeaderHasPkr =
        /\bpkr\b/i.test(lower) || !/\b(?:sar|usd|aed)\b/i.test(lower);
    }
    if (
      privateCol === -1 &&
      !/\bshar/.test(lower) &&
      /\b(?:private|double|quad|triple|room|full)\b/.test(lower)
    ) {
      privateCol = idx;
      privateHeaderHasPkr =
        /\bpkr\b/i.test(lower) || !/\b(?:sar|usd|aed)\b/i.test(lower);
    }
  });

  return {
    nameCol,
    distanceCol,
    roadCol,
    sharingCol,
    privateCol,
    sharingHeaderHasPkr,
    privateHeaderHasPkr,
  };
}

function isNonHotelUiPanel(blockHtml: string, candidateName: string): boolean {
  if (/<(?:form|select|input)\b/i.test(blockHtml)) {
    return true;
  }
  if (
    /^(?:filter\s+hotels?|search\s+hotels?|quick\s+filters?|sort\s+by|select\s+city|hotel\s*name|sr\.?\s*no|city|distance|rate|price|actions?)$/i.test(
      candidateName,
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Pure read-only parser for UpSky hotel rate directory pages (`makkah-hotels-rates.php` / `madina-hotels-rates.php`).
 */
export function parseHotelRatesHtml(
  html: string,
  city: "makkah" | "madinah",
): AlRamlahCalculatorCatalogHotelV2[] {
  const cleanHtml = html.replace(/<!--[\s\S]*?-->/g, "");
  const hotelsByRef = new Map<string, AlRamlahCalculatorCatalogHotelV2>();

  const tryAddHotel = (
    nameRaw: string,
    fullText: string,
    sharingRate: number | null,
    privateRate: number | null,
  ): void => {
    const cleaned = cleanCatalogHotelName(nameRaw);
    if (
      cleaned.isBlank ||
      cleaned.cleanName.length < 3 ||
      QA_PLACEHOLDER_HOTEL_RE.test(cleaned.cleanName) ||
      /^(?:hotel\s*name|sr\.?\s*no|city|distance|rate|price|actions?)$/i.test(
        cleaned.cleanName,
      )
    ) {
      return;
    }

    const slug = slugifyHotel(cleaned.cleanName);
    const vendorHotelRef = `upsky-hotel:${city}:${slug}`;
    const stars = extractStars(`${nameRaw} ${fullText}`);
    const distanceMeters = extractDistanceMetersFromText(fullText);
    const isShuttle = /\bshuttle\b/i.test(`${nameRaw} ${fullText}`);
    const road = extractRoad(`${nameRaw} ${fullText}`);

    const parsed = ScrapedHotelRateSchema.safeParse({
      vendorHotelRef,
      name: cleaned.cleanName,
      city,
      stars,
      distanceMeters,
      isShuttle,
      ...(cleaned.orSimilar ? { orSimilar: true } : {}),
      road,
      ...(sharingRate !== null ? { sharingNetNightlyPkr: sharingRate } : {}),
      ...(privateRate !== null ? { privateRoomNetNightlyPkr: privateRate } : {}),
    });

    if (!parsed.success) {
      logger.warn("Skipping malformed UpSky hotel rate row", {
        city,
        nameRaw,
        issues: parsed.error.issues.map((i) => i.message),
      });
      return;
    }

    const existing = hotelsByRef.get(vendorHotelRef);
    if (!existing) {
      hotelsByRef.set(vendorHotelRef, parsed.data);
    } else {
      hotelsByRef.set(vendorHotelRef, {
        ...existing,
        stars: existing.stars ?? parsed.data.stars,
        distanceMeters: existing.distanceMeters ?? parsed.data.distanceMeters,
        isShuttle: existing.isShuttle || parsed.data.isShuttle,
        ...(existing.orSimilar || parsed.data.orSimilar
          ? { orSimilar: true }
          : {}),
        road: existing.road ?? parsed.data.road,
        sharingNetNightlyPkr:
          existing.sharingNetNightlyPkr ?? parsed.data.sharingNetNightlyPkr,
        privateRoomNetNightlyPkr:
          existing.privateRoomNetNightlyPkr ??
          parsed.data.privateRoomNetNightlyPkr,
      });
    }
  };

  // 1. Structured <table> parsing with <th> column index mapping (E-090)
  const tableMatches = cleanHtml.match(/<table\b[^>]*>[\s\S]*?<\/table>/gi) ?? [];
  for (const tableHtml of tableMatches) {
    const trList = tableHtml.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) ?? [];
    let colMap: TableColumnMap | null = null;

    for (const tr of trList) {
      const thCells = Array.from(
        tr.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi),
      ).map((m) => cleanText(m[1]!));
      if (thCells.length > 0 && !/<td\b/i.test(tr)) {
        colMap = buildTableColumnMap(thCells);
        continue;
      }

      const cells = Array.from(
        tr.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi),
      ).map((m) => cleanText(m[1]!));
      if (cells.length === 0) continue;

      const nameCandidate =
        (colMap && colMap.nameCol >= 0 ? cells[colMap.nameCol] : undefined) ??
        cells.find(
          (c) =>
            c.length >= 3 &&
            !/^\d+(?:,\d+)*(?:\.\d+)?$/.test(c) &&
            !/^(?:pkr|sar|usd|\d+\s*k?m|yes|no|makkah|madinah?)$/i.test(c),
        ) ??
        "";

      if (isNonHotelUiPanel(tr, nameCandidate)) continue;

      const fullText = cleanText(tr);
      const sharingCell =
        colMap && colMap.sharingCol >= 0
          ? (cells[colMap.sharingCol] ?? "")
          : (cells.find((c) => /\bshar/i.test(c)) ?? fullText);
      const privateCell =
        colMap && colMap.privateCol >= 0
          ? (cells[colMap.privateCol] ?? "")
          : (cells.find((c) =>
              /\b(?:double|quad|triple|private|room)\b/i.test(c) &&
              !/\bshar/i.test(c),
            ) ?? "");

      const sharingRate = extractExplicitPkrRate(
        sharingCell,
        colMap?.sharingHeaderHasPkr ?? false,
      );
      const privateRate = extractExplicitPkrRate(
        privateCell,
        colMap?.privateHeaderHasPkr ?? false,
      );

      tryAddHotel(nameCandidate, fullText, sharingRate, privateRate);
    }
  }

  // 2. Real hotel cards (excluding Bootstrap UI chrome/filter forms, E-090)
  const cardBlocks = [
    ...extractElementsByClass(cleanHtml, "div", "hotel-card"),
    ...extractElementsByClass(cleanHtml, "div", "card"),
  ];
  for (const card of cardBlocks) {
    const headingMatch = card.innerHtml.match(
      /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i,
    );
    const titleCell = extractElementsByClass(
      card.innerHtml,
      "div",
      "hotel-name",
    )[0];
    const nameCandidate =
      (titleCell ? cleanText(titleCell.innerHtml) : null) ??
      (headingMatch ? cleanText(headingMatch[1]!) : null) ??
      "";
    if (!nameCandidate || isNonHotelUiPanel(card.fullHtml, nameCandidate)) {
      continue;
    }

    const fullText = cleanText(card.innerHtml);
    const hasRateOrMetaSignal =
      /\bPKR\b/i.test(fullText) ||
      extractDistanceMetersFromText(fullText) !== null ||
      extractStars(fullText) !== null;
    if (!hasRateOrMetaSignal) continue;

    const sharingRate = extractExplicitPkrRate(
      fullText.match(/[^.]*\bshar[^.]*/i)?.[0] ?? fullText,
      false,
    );
    const privateRate = extractExplicitPkrRate(
      fullText.match(/[^.]*\b(?:double|quad|triple|private)\b[^.]*/i)?.[0] ?? "",
      false,
    );

    tryAddHotel(nameCandidate, fullText, sharingRate, privateRate);
  }

  return Array.from(hotelsByRef.values());
}

const HOTEL_RATES_CACHE_TTL_MS = 180_000;
let hotelRatesCache: {
  hotels: AlRamlahCalculatorCatalogHotelV2[];
  fetchedAtMs: number;
} | null = null;

export function clearHotelRatesCache(): void {
  hotelRatesCache = null;
}

/**
 * Strictly read-only fetcher for `makkah-hotels-rates.php` and `madina-hotels-rates.php` (CONST-SEC-01).
 * Returns [] cleanly if a rate page is unavailable or unpopulated.
 */
export async function fetchHaramainHotelRatesCatalog(options?: {
  refresh?: boolean;
}): Promise<AlRamlahCalculatorCatalogHotelV2[]> {
  const now = Date.now();
  if (
    !options?.refresh &&
    hotelRatesCache &&
    now - hotelRatesCache.fetchedAtMs < HOTEL_RATES_CACHE_TTL_MS
  ) {
    return hotelRatesCache.hotels;
  }

  return withBrowserPageLock(async () => {
    const insideNow = Date.now();
    if (
      !options?.refresh &&
      hotelRatesCache &&
      insideNow - hotelRatesCache.fetchedAtMs < HOTEL_RATES_CACHE_TTL_MS
    ) {
      return hotelRatesCache.hotels;
    }

    assertUpskyCircuitClosed();
    const page = await getUpskyPage();
    const collected = new Map<string, AlRamlahCalculatorCatalogHotelV2>();

    const targets: ReadonlyArray<{
      city: "makkah" | "madinah";
      url: string;
    }> = [
      { city: "makkah", url: SELECTORS.urls.makkahHotelsRates },
      { city: "madinah", url: SELECTORS.urls.madinaHotelsRates },
    ];

    for (const target of targets) {
      await gotoAuthenticatedPortalUrl(page, target.url, "domcontentloaded");
      await page.waitForTimeout(800);
      try {
        const html = await page.content();
        for (const h of parseHotelRatesHtml(html, target.city)) {
          if (!collected.has(h.vendorHotelRef)) {
            collected.set(h.vendorHotelRef, h);
          }
        }
      } catch (err: unknown) {
        logger.warn("Skipping optional hotel rates parse failure", {
          city: target.city,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const hotels = Array.from(collected.values());
    if (hotels.length > 0) {
      hotelRatesCache = { hotels, fetchedAtMs: Date.now() };
    }
    return hotels;
  });
}
