/**
 * Pakistani B2B Travel-Trade Alias Normalizer & Itinerary Signal Parsers (Spec 0008 & Spec 0009 AC-1).
 * Maps colloquial airline names, 2-letter IATA carrier codes, city nicknames, origin-anchored directional
 * route tokens, baggage formats, departure/return time windows, weekdays, direct-flight checks, and route patterns.
 */

export const DAYS_OF_WEEK = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
] as const;
export type DayOfWeek = (typeof DAYS_OF_WEEK)[number];

export const TIME_WINDOWS = [
  "morning",
  "afternoon",
  "evening",
  "late_night",
] as const;
export type TimeWindow = (typeof TIME_WINDOWS)[number];

export const ROUTE_PATTERNS = [
  "makkah_first_jed",
  "madinah_first_med",
  "madinah_return",
  "other",
] as const;
export type RoutePattern = (typeof ROUTE_PATTERNS)[number];

interface AirlineAliasGroup {
  canonical: string;
  iata: string;
  aliases: string[];
}

const AIRLINE_GROUPS: AirlineAliasGroup[] = [
  {
    canonical: "saudi arabian airlines",
    iata: "sv",
    aliases: [
      "saudia",
      "saudi",
      "saudi arabia",
      "saudi arabian",
      "saudi arabian airlines",
      "saudi airlines",
      "sv",
    ],
  },
  {
    canonical: "airblue",
    iata: "pa",
    aliases: ["airblue", "air blue", "pa"],
  },
  {
    canonical: "flynas",
    iata: "xy",
    aliases: ["flynas", "fly nas", "nas", "nas air", "xy"],
  },
  {
    canonical: "pia",
    iata: "pk",
    aliases: [
      "pia",
      "pakistan international",
      "pakistan international airlines",
      "pk",
    ],
  },
  {
    canonical: "airsial",
    iata: "pf",
    aliases: ["airsial", "air sial", "sial", "pf"],
  },
  {
    canonical: "serene air",
    iata: "er",
    aliases: ["serene", "sereneair", "serene air", "er"],
  },
  {
    canonical: "riyadh air",
    iata: "rx",
    aliases: ["riyadh air", "riyadhair", "rx"],
  },
  {
    canonical: "fly jinnah",
    iata: "9p",
    aliases: ["flyjinnah", "fly jinnah", "jinnah", "9p"],
  },
  {
    canonical: "emirates",
    iata: "ek",
    aliases: ["emirates", "ek"],
  },
  {
    canonical: "etihad",
    iata: "ey",
    aliases: ["etihad", "etihad airways", "ey"],
  },
  {
    canonical: "qatar airways",
    iata: "qr",
    aliases: ["qatar", "qatar airways", "qr"],
  },
  {
    canonical: "flydubai",
    iata: "fz",
    aliases: ["flydubai", "fly dubai", "fz"],
  },
  {
    canonical: "air arabia",
    iata: "g9",
    aliases: ["air arabia", "airarabia", "g9"],
  },
  {
    canonical: "gulf air",
    iata: "gf",
    aliases: ["gulf", "gulf air", "gf"],
  },
  {
    canonical: "oman air",
    iata: "wy",
    aliases: ["oman air", "omanair", "wy"],
  },
  {
    canonical: "salam air",
    iata: "ov",
    aliases: ["salam", "salam air", "salamair", "ov"],
  },
  {
    canonical: "jazeera airways",
    iata: "j9",
    aliases: ["jazeera", "jazeera airways", "j9"],
  },
  {
    canonical: "kuwait airways",
    iata: "ku",
    aliases: ["kuwait", "kuwait airways", "ku"],
  },
];

interface CityAirportGroup {
  iata: string;
  names: string[];
}

const CITY_AIRPORT_GROUPS: CityAirportGroup[] = [
  { iata: "LHE", names: ["lahore", "allama iqbal"] },
  { iata: "ISB", names: ["islamabad", "rawalpindi", "pindi", "isb"] },
  { iata: "MUX", names: ["multan"] },
  { iata: "KHI", names: ["karachi", "jinnah"] },
  { iata: "SKT", names: ["sialkot"] },
  { iata: "LYP", names: ["faisalabad", "lyallpur"] },
  { iata: "PEW", names: ["peshawar"] },
  { iata: "UET", names: ["quetta"] },
  { iata: "JED", names: ["jeddah", "makkah", "mecca"] },
  { iata: "MED", names: ["madinah", "madina", "medina"] },
  { iata: "RUH", names: ["riyadh"] },
  { iata: "DMM", names: ["dammam", "dhahran", "khobar"] },
  { iata: "TIF", names: ["taif"] },
  { iata: "YNB", names: ["yanbu"] },
  { iata: "DXB", names: ["dubai"] },
  { iata: "SHJ", names: ["sharjah"] },
  { iata: "AUH", names: ["abu dhabi", "abudhabi"] },
  { iata: "MCT", names: ["muscat", "oman"] },
  { iata: "LHR", names: ["london", "heathrow"] },
  { iata: "MAN", names: ["manchester"] },
  { iata: "BHX", names: ["birmingham"] },
];

function cleanNorm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function expandAirlineSearchTokens(query: string): string[] {
  const norm = cleanNorm(query);
  if (!norm) return [];
  for (const grp of AIRLINE_GROUPS) {
    if (
      grp.canonical === norm ||
      grp.iata === norm ||
      grp.aliases.some((a) => cleanNorm(a) === norm)
    ) {
      return Array.from(new Set([grp.canonical, ...grp.aliases]));
    }
  }
  return [norm];
}

export function canonicalizeAirline(portalAirline: string): string {
  const norm = cleanNorm(portalAirline);
  for (const grp of AIRLINE_GROUPS) {
    if (
      grp.canonical === norm ||
      grp.iata === norm ||
      grp.aliases.some((a) => cleanNorm(a) === norm)
    ) {
      return grp.canonical;
    }
  }
  return norm;
}

/**
 * Matches a portal airline string (e.g. "saudi arabian airlines") against single or multiple
 * user queries including colloquial aliases ("Saudia", "SV", "PA", "Air Blue").
 */
export function matchesAirlineQuery(
  portalAirline: string,
  flightNumbers: string[],
  singleQuery?: string,
  multiQueries?: string[],
): boolean {
  const queries = [
    ...(singleQuery ? [singleQuery] : []),
    ...(multiQueries ?? []),
  ]
    .map((q) => q.trim())
    .filter(Boolean);
  if (queries.length === 0) return true;

  const normPortal = cleanNorm(portalAirline);
  const flightPrefixes = flightNumbers
    .map((fn) => fn.trim().match(/^([A-Za-z0-9]{2})\b/)?.[1]?.toLowerCase())
    .filter((p): p is string => Boolean(p));

  return queries.some((q) => {
    const tokens = expandAirlineSearchTokens(q);
    return tokens.some((tok) => {
      if (tok.length <= 2) {
        return normPortal === tok || flightPrefixes.includes(tok);
      }
      return normPortal.includes(tok);
    });
  });
}

function resolveAirportCodeOrToken(rawPart: string): string {
  const lower = cleanNorm(rawPart);
  const hit = CITY_AIRPORT_GROUPS.find(
    (g) => g.iata.toLowerCase() === lower || g.names.includes(lower),
  );
  return hit ? hit.iata : rawPart.trim().toUpperCase();
}

function expandSectorQueryToTokens(rawQuery: string): {
  directionalSegments: string[] | null;
  iataOrCityVariants: string[][];
} {
  const trimmed = rawQuery.trim();
  // Directional multi-segment queries: "LHE-JED-LHE", "JED-LHE", "Lahore to Jeddah", "Lahore/Jeddah"
  const toNormalized = trimmed.replace(/\s+to\s+/gi, "-");
  if (toNormalized.includes("-") || toNormalized.includes("/")) {
    const parts = toNormalized
      .split(/[-/]+/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length >= 2) {
      const directionalSegments = parts.map(resolveAirportCodeOrToken);
      return {
        directionalSegments,
        iataOrCityVariants: directionalSegments.map((code) => [
          code.toLowerCase(),
        ]),
      };
    }
  }

  const lower = cleanNorm(trimmed);
  const hit = CITY_AIRPORT_GROUPS.find(
    (g) => g.iata.toLowerCase() === lower || g.names.includes(lower),
  );
  if (hit) {
    return {
      directionalSegments: null,
      iataOrCityVariants: [[hit.iata.toLowerCase(), ...hit.names]],
    };
  }
  return {
    directionalSegments: null,
    iataOrCityVariants: [[lower]],
  };
}

/**
 * Matches sector / origin / destination queries with full city <-> IATA alias expansion AND
 * origin-anchored directional route matching (Spec 0009 AC-1: "JED-LHE" never matches "LHE-JED-LHE",
 * whereas "LHE-JED", "Lahore to Jeddah", and "LHE-JED-LHE" all match "LHE-JED-LHE").
 */
export function matchesSectorQuery(
  portalSector: string,
  auxiliaryLabels: string[],
  singleSector?: string,
  multiSectors?: string[],
): boolean {
  const queries = [
    ...(singleSector ? [singleSector] : []),
    ...(multiSectors ?? []),
  ]
    .map((q) => q.trim())
    .filter(Boolean);
  if (queries.length === 0) return true;

  const portalSegments = portalSector
    .toUpperCase()
    .split(/[-/\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const haystack = `${portalSector} ${auxiliaryLabels.join(" ")}`.toLowerCase();

  return queries.some((q) => {
    const expanded = expandSectorQueryToTokens(q);
    if (expanded.directionalSegments) {
      const qSegs = expanded.directionalSegments;
      if (portalSegments.length < qSegs.length) return false;
      return qSegs.every((seg, idx) => portalSegments[idx] === seg);
    }
    return expanded.iataOrCityVariants.every((synonymGroup) =>
      synonymGroup.some((syn) => haystack.includes(syn)),
    );
  });
}

/**
 * Parses clock strings like "11:25 AM", "11:00 PM", or "01:35 - 05:15" into minutes since 00:00.
 */
export function parseDepartureClockMinutes(
  raw: string | null | undefined,
): number | null {
  if (!raw) return null;
  const ampm = raw.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (ampm) {
    let h = Number.parseInt(ampm[1]!, 10);
    const m = Number.parseInt(ampm[2]!, 10);
    const mer = ampm[3]!.toUpperCase();
    if (mer === "PM" && h < 12) h += 12;
    if (mer === "AM" && h === 12) h = 0;
    return h * 60 + m;
  }
  const h24 = raw.match(/\b(\d{1,2}):(\d{2})\b/);
  if (h24) {
    const h = Number.parseInt(h24[1]!, 10);
    const m = Number.parseInt(h24[2]!, 10);
    if (h >= 0 && h < 24 && m >= 0 && m < 60) return h * 60 + m;
  }
  return null;
}

export function classifyTimeWindow(minutes: number | null): TimeWindow | null {
  if (minutes === null) return null;
  if (minutes >= 300 && minutes < 720) return "morning"; // 05:00 - 11:59
  if (minutes >= 720 && minutes < 1020) return "afternoon"; // 12:00 - 16:59
  if (minutes >= 1020 && minutes < 1380) return "evening"; // 17:00 - 22:59
  return "late_night"; // 23:00 - 04:59 (red-eye)
}

export function getIsoDayOfWeek(isoDate: string): DayOfWeek | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  const utcDay = new Date(ms).getUTCDay(); // 0 = Sun .. 6 = Sat
  const map: DayOfWeek[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  return map[utcDay] ?? null;
}

/**
 * Parses checked baggage allowances across KG and Piece formats:
 * "46 KG" -> 46, "20+7 KG" -> 20, "2x23 KG" / "23x2 KG" -> 46, "2 PC" / "2 Pieces" -> 46, "1 PC" -> 23.
 */
export function parseFlexibleBaggageKg(
  raw: string | null | undefined,
): number | null {
  if (!raw) return null;
  const text = raw.trim();
  const multMatch =
    text.match(/(\d+)\s*[x*]\s*(\d+)\s*KG/i) ??
    text.match(/(\d+)\s*KG\s*[x*]\s*(\d+)/i);
  if (multMatch) {
    return Number.parseInt(multMatch[1]!, 10) * Number.parseInt(multMatch[2]!, 10);
  }
  const plusKg = text.match(/(\d+)\s*\+\s*\d+\s*KG/i);
  if (plusKg) {
    return Number.parseInt(plusKg[1]!, 10);
  }
  const simpleKg = text.match(/(\d+)\s*KG/i);
  if (simpleKg) {
    return Number.parseInt(simpleKg[1]!, 10);
  }
  const pieces = text.match(/(\d+)\s*(?:PC|PCS|PIECE|PIECES)\b/i);
  if (pieces) {
    const count = Number.parseInt(pieces[1]!, 10);
    return count > 0 ? count * 23 : 0;
  }
  if (/\b(?:nil|no\s*bag|hand\s*carry\s*only|0)\b/i.test(text)) {
    return 0;
  }
  return null;
}

export function isDirectFlightText(flightNumber: string, extraText = ""): boolean {
  const combined = `${flightNumber} ${extraText}`;
  if (
    /\b(?:1\s*stop|2\s*stops|stopover|via\s+[a-z]{3,}|transit|connecting)\b/i.test(
      combined,
    )
  ) {
    return false;
  }
  if (
    /[A-Z0-9]{2}\s*\d{2,4}\s*[/+]\s*[A-Z0-9]{2}\s*\d{2,4}/i.test(flightNumber)
  ) {
    return false;
  }
  return true;
}

export function detectRoutePattern(
  sector: string,
  outboundToCity?: string | null,
  returnFromCity?: string | null,
): RoutePattern {
  const parts = sector
    .toUpperCase()
    .split("-")
    .map((p) => p.trim())
    .filter(Boolean);
  const outCity = (outboundToCity ?? "").toLowerCase();
  const retCity = (returnFromCity ?? "").toLowerCase();

  if (parts[1] === "MED" || /madin|medin/.test(outCity)) {
    return "madinah_first_med";
  }
  if (
    (parts.length >= 3 && parts[parts.length - 2] === "MED") ||
    /madin|medin/.test(retCity)
  ) {
    return "madinah_return";
  }
  if (parts.includes("JED") || /jeddah/.test(outCity)) {
    return "makkah_first_jed";
  }
  return "other";
}
