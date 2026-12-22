/**
 * Shared Pure Data Normalization, Calendar Validation, Time Formatting & Hotel Cleaning Helpers.
 */

const MONTHS: Readonly<Record<string, string>> = {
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

const STRICT_ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Strips commas and parses an integer attribute safely, clamping negative numbers to 0 (E-086, E-100).
 */
export function parseIntegerAttr(
  raw: string | null | undefined,
  fallback: number = 0,
): number {
  if (raw === null || raw === undefined) return fallback;
  const cleaned = raw.replace(/,/g, "").trim();
  if (!cleaned) return fallback;
  const match = cleaned.match(/-?\d+/);
  if (!match) return fallback;
  const parsed = Number.parseInt(match[0], 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(0, parsed);
}

/**
 * Parses a nullable positive integer attribute (stripping commas and clamping <= 0 to null).
 */
export function parseNullablePositiveIntAttr(
  raw: string | null | undefined,
): number | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = raw.replace(/,/g, "").trim();
  if (!cleaned) return null;
  const match = cleaned.match(/-?\d+/);
  if (!match) return null;
  const parsed = Number.parseInt(match[0], 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

/**
 * Decodes common named and numeric HTML entities cleanly across UpSky HTML cells (E-102).
 */
export function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&bull;|&#8226;/gi, "•")
    .replace(/&ndash;/gi, "–")
    .replace(/&mdash;/gi, "—")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    });
}

/**
 * Validates that a string is a real Gregorian calendar date in strict `YYYY-MM-DD` format (E-084).
 */
export function isValidIsoCalendarDate(
  dateStr: string | null | undefined,
): dateStr is string {
  if (!dateStr || typeof dateStr !== "string") return false;
  const match = STRICT_ISO_DATE_RE.exec(dateStr.trim());
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (
    year < 1900 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false;
  }

  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/**
 * Parses human dates like `02 Dec 2026` into a validated Gregorian `YYYY-MM-DD` date.
 */
export function parseHumanDateToIso(raw: string): string | null {
  const m = raw.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})/);
  if (!m) return null;
  const day = m[1]!.padStart(2, "0");
  const mon = MONTHS[m[2]!.toLowerCase()];
  const year = m[3]!;
  if (!mon) return null;
  const candidate = `${year}-${mon}-${day}`;
  return isValidIsoCalendarDate(candidate) ? candidate : null;
}

/**
 * Parses `DD - MM - YYYY`, `DD/MM/YYYY`, `YYYY-MM-DD`, or human dates into validated `YYYY-MM-DD`.
 */
export function parseDmyDashToIso(raw: string): string | null {
  const isoMatch = raw.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (isoMatch) {
    const candidate = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
    if (isValidIsoCalendarDate(candidate)) return candidate;
  }
  const dmy = raw.match(/(\d{1,2})\s*[-/]\s*(\d{1,2})\s*[-/]\s*(\d{4})/);
  if (dmy) {
    const dd = dmy[1]!.padStart(2, "0");
    const mm = dmy[2]!.padStart(2, "0");
    const yyyy = dmy[3]!;
    const candidate = `${yyyy}-${mm}-${dd}`;
    return isValidIsoCalendarDate(candidate) ? candidate : null;
  }
  return parseHumanDateToIso(raw);
}

/**
 * Applies Dec -> Jan `+1` year rollover guard when UpSky prints same-year Jan/Feb return dates
 * on Nov/Dec departures, and rejects any remaining `returnDate < outboundDate` (E-084).
 */
export function resolveReturnDateWithRollover(
  outboundIso: string,
  rawReturnIso: string | null | undefined,
): { returnDate: string | null; invalidBeforeOutbound: boolean } {
  if (!rawReturnIso || !isValidIsoCalendarDate(rawReturnIso)) {
    return { returnDate: null, invalidBeforeOutbound: false };
  }
  if (!isValidIsoCalendarDate(outboundIso)) {
    return { returnDate: rawReturnIso, invalidBeforeOutbound: false };
  }
  if (rawReturnIso >= outboundIso) {
    return { returnDate: rawReturnIso, invalidBeforeOutbound: false };
  }

  const outYear = Number(outboundIso.slice(0, 4));
  const outMonth = Number(outboundIso.slice(5, 7));
  const retYear = Number(rawReturnIso.slice(0, 4));
  const retMonth = Number(rawReturnIso.slice(5, 7));
  const retRest = rawReturnIso.slice(4); // -MM-DD

  if (outMonth >= 11 && retMonth <= 2 && retYear === outYear) {
    const rolled = `${outYear + 1}${retRest}`;
    if (isValidIsoCalendarDate(rolled) && rolled >= outboundIso) {
      return { returnDate: rolled, invalidBeforeOutbound: false };
    }
  }

  return { returnDate: null, invalidBeforeOutbound: true };
}

/**
 * Normalizes a time or range string (e.g. `"11:25 AM - 03:05 PM"`) into 24h `HH:MM` format
 * bounded to `maxLen` characters (`<= 16` for tickets, `<= 32` for package legs) (E-084).
 */
export function normalizeTo24hTime(
  raw: string | null | undefined,
  maxLen: number = 16,
): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;

  const converted = cleaned.replace(
    /\b(\d{1,2}):(\d{2})\s*(AM|PM)\b/gi,
    (_m, rawH: string, rawM: string, rawMer: string) => {
      let h = Number.parseInt(rawH, 10);
      const min = Number.parseInt(rawM, 10);
      if (!Number.isFinite(h) || !Number.isFinite(min) || min < 0 || min > 59) {
        return `${rawH}:${rawM}`;
      }
      const mer = rawMer.toUpperCase();
      if (mer === "PM" && h < 12) h += 12;
      if (mer === "AM" && h === 12) h = 0;
      return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
    },
  );

  const normalized = converted
    .replace(/\s*\(\s*\+\s*1\s*\)\s*/g, " +1")
    .replace(/\s*-\s*/g, " - ")
    .replace(/\s+/g, " ")
    .trim();

  if (normalized.length <= maxLen) return normalized;

  const times = Array.from(normalized.matchAll(/\b(\d{1,2}:\d{2})\b/g)).map(
    (m) => {
      const [hh, mm] = m[1]!.split(":");
      return `${hh!.padStart(2, "0")}:${mm}`;
    },
  );
  if (times.length >= 2) {
    const compactRange = `${times[0]}-${times[1]}`;
    if (compactRange.length <= maxLen) return compactRange;
    const spacedRange = `${times[0]} - ${times[1]}`;
    if (spacedRange.length <= maxLen) return spacedRange;
    return times[0]!.slice(0, maxLen);
  }
  if (times.length === 1) {
    return times[0]!.slice(0, maxLen);
  }
  return normalized.slice(0, maxLen).trim() || null;
}

/**
 * Extracts Haramain distance in meters supporting comma-thousands (`1,500 m`), decimals (`1.5 km`),
 * and both `from Haram` and `from Nabawi` labels (E-090, E-102).
 */
export function extractDistanceMetersFromText(raw: string): number | null {
  if (!raw) return null;
  const clampMeters = (meters: number): number | null => {
    if (!Number.isFinite(meters) || meters < 0) return null;
    return Math.min(50_000, Math.round(meters));
  };

  const anchoredKm = raw.match(
    /(\d+(?:,\d{3})*(?:\.\d+)?)\s*km\b(?:\s*from\s*(?:haram|nabawi|masjid|prophet))?/i,
  );
  if (anchoredKm) {
    const val = Number.parseFloat(anchoredKm[1]!.replace(/,/g, "")) * 1_000;
    const clamped = clampMeters(val);
    if (clamped !== null) return clamped;
  }

  const anchoredM = raw.match(
    /(\d+(?:,\d{3})*)\s*m(?:eters?|trs?)?\s*from\s*(?:haram|nabawi|masjid|prophet)/i,
  );
  if (anchoredM) {
    const val = Number.parseInt(anchoredM[1]!.replace(/,/g, ""), 10);
    const clamped = clampMeters(val);
    if (clamped !== null) return clamped;
  }

  const generalM = raw.match(/(\d+(?:,\d{3})*)\s*m(?:eters?|trs?)?\b/i);
  if (generalM) {
    const val = Number.parseInt(generalM[1]!.replace(/,/g, ""), 10);
    const clamped = clampMeters(val);
    if (clamped !== null) return clamped;
  }

  return null;
}

export function isBlankHotelName(name: string): boolean {
  const trimmed = name.trim();
  return (
    trimmed.length === 0 ||
    /^[-—–_.*\\/|]+$/.test(trimmed) ||
    /^(?:n\/?a|none|nil|null|tba|tbd)$/i.test(trimmed)
  );
}

const OR_SIMILAR_DETECT_RE =
  /(?:^|[\s,/(;[—–-])or\s+(?:similar\b|equivalent\b|eq(?:\.|\b))(?=$|[\s,.)/;\]—–-])/i;
const OR_SIMILAR_SUFFIX_RE =
  /[\s,/(;[—–-]*\bor\s+(?:similar\b|equivalent\b|eq(?:\.|\b)).*$/i;
const PARENTHETICAL_DISTANCE_RE =
  /(?:(?:approx\.?|about)\s+|~\s*)?\d[\d,]*(?:\.\d+)?\s*(?:km|meters?|mtrs?|m)(?:\s+walk(?:ing)?(?:\s+distance)?)?(?:\s+from\s+(?:haram|nabawi|masjid(?:\s+al[\s-]*(?:haram|nabawi))?|prophet(?:'s)?(?:\s+mosque)?))?(?=$|[\s,./);\]—–&·-])/gi;
const PARENTHETICAL_SHUTTLE_RE = /\bshuttle(?:\s+(?:service|bus))?\b/gi;
const PARENTHETICAL_STAR_RE =
  /(?:^|[\s,/|;:])[1-5]\s*(?:★|☆|-?\s*stars?\b|\*(?=$|[\s,)/;\]—–.:-]))/gi;

function stripParentheticalHotelMetadata(inner: string): string {
  return inner
    .replace(OR_SIMILAR_SUFFIX_RE, " ")
    .replace(PARENTHETICAL_DISTANCE_RE, " ")
    .replace(PARENTHETICAL_SHUTTLE_RE, " ")
    .replace(PARENTHETICAL_STAR_RE, " ")
    .replace(/[\s–—/|,:;·&-]+/g, " ")
    .trim();
}

function cleanBalancedHotelGroup(
  fullMatch: string,
  open: string,
  inner: string,
  close: string,
): string {
  if (stripParentheticalHotelMetadata(inner).length === 0) {
    return " ";
  }
  if (OR_SIMILAR_DETECT_RE.test(inner)) {
    const trimmedInner = inner
      .replace(OR_SIMILAR_SUFFIX_RE, "")
      .replace(/[\s–—/|,:;-]+$/, "")
      .trim();
    if (
      trimmedInner.length === 0 ||
      stripParentheticalHotelMetadata(trimmedInner).length === 0
    ) {
      return " ";
    }
    return `${open}${trimmedInner}${close}`;
  }
  return fullMatch;
}

const SPLIT_HOTEL_SEPARATOR_RE = /\s*\+\s*|\s+[x×]\s+/i;

function cleanSingleHotelSegment(raw: string): {
  cleanName: string;
  orSimilar: boolean;
  isBlank: boolean;
} {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (isBlankHotelName(collapsed)) {
    return { cleanName: "", orSimilar: false, isBlank: true };
  }

  const orSimilar =
    OR_SIMILAR_DETECT_RE.test(collapsed) || OR_SIMILAR_SUFFIX_RE.test(collapsed);

  let cleaned = collapsed;
  for (let pass = 0; pass < 3; pass++) {
    const next = cleaned
      .replace(/\(([^()]*)\)/g, (full, inner: string) =>
        cleanBalancedHotelGroup(full, "(", inner, ")"),
      )
      .replace(/\[([^[\]]*)\]/g, (full, inner: string) =>
        cleanBalancedHotelGroup(full, "[", inner, "]"),
      );
    if (next === cleaned) break;
    cleaned = next;
  }

  cleaned = cleaned
    .replace(OR_SIMILAR_SUFFIX_RE, "")
    .replace(/([([])([^()[\]]*)$/, (full, _open: string, tail: string) =>
      stripParentheticalHotelMetadata(tail).length === 0 ? "" : full,
    )
    .replace(
      /(?:^|\s)[1-5]\s*(?:★|☆|-?\s*stars?\b|\*(?=\s|$|[),.;:]))/gi,
      " ",
    )
    .replace(/^[\s–—/|,:;)\]-]+/, "")
    .replace(/[\s–—/|,:;([-]+$/, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s+n$/i, "")
    .trim();

  if (cleaned.length > 160) {
    cleaned = cleaned.slice(0, 160).trim();
  }

  const isBlank = isBlankHotelName(cleaned);
  return {
    cleanName: isBlank ? "" : cleaned,
    orSimilar,
    isBlank,
  };
}

/**
 * Canonical UpSky hotel name cleaner shared across packages, hotel catalog, and hotel-rate pages (E-091, Spec 0064 MCP-10).
 * Strips stars (`5*`), parenthetical distance/shuttle tags (`(550m)`, `(Shuttle)`), UpSky's `"Hotel + Hotel n"` repetition,
 * mid-string `"Hotel A n + Hotel B n"` / `" x "` dual-hotel separators, and `"or similar"` suffixes
 * (including parenthetical `"(OR SIMILAR)"` and mixed `"(550m, or similar)"`) into `{ cleanName, orSimilar, isBlank }`.
 */
export function cleanCatalogHotelName(raw: string): {
  cleanName: string;
  orSimilar: boolean;
  isBlank: boolean;
} {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (isBlankHotelName(collapsed)) {
    return { cleanName: "", orSimilar: false, isBlank: true };
  }

  const splitParts = collapsed
    .split(SPLIT_HOTEL_SEPARATOR_RE)
    .map((part) => part.replace(/\s+n$/i, "").trim())
    .filter((part) => part.length > 0);

  if (splitParts.length >= 2) {
    let anyOrSimilar = false;
    const dedupedNames: string[] = [];
    const seenLower = new Set<string>();
    for (const part of splitParts) {
      const seg = cleanSingleHotelSegment(part);
      if (seg.orSimilar) anyOrSimilar = true;
      if (seg.isBlank || !seg.cleanName) continue;
      const key = seg.cleanName.toLowerCase();
      if (!seenLower.has(key)) {
        seenLower.add(key);
        dedupedNames.push(seg.cleanName);
      }
    }
    let joined = dedupedNames.join(" + ").trim();
    if (joined.length > 160) {
      joined = joined.slice(0, 160).trim();
    }
    const isBlank = isBlankHotelName(joined);
    return {
      cleanName: isBlank ? "" : joined,
      orSimilar: anyOrSimilar,
      isBlank,
    };
  }

  return cleanSingleHotelSegment(collapsed);
}
