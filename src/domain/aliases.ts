/**
 * Pakistani B2B Travel-Trade Alias Normalizer & Itinerary Signal Parsers (Spec 0008 & Spec 0009 AC-1).
 * Maps colloquial airline names, 2-letter IATA carrier codes, city nicknames, origin-anchored directional
 * route tokens, baggage formats, departure/return time windows, weekdays, direct-flight checks, and route patterns.
 */

import { isValidIsoCalendarDate } from "./normalize.js";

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
  {
    canonical: "flyadeal",
    iata: "f3",
    aliases: ["flyadeal", "fly adeal", "adeal", "f3"],
  },
  {
    canonical: "turkish airlines",
    iata: "tk",
    aliases: ["turkish", "turkish airlines", "thy", "tk"],
  },
  {
    canonical: "srilankan airlines",
    iata: "ul",
    aliases: ["srilankan", "sri lankan", "srilankan airlines", "ul"],
  },
  {
    canonical: "british airways",
    iata: "ba",
    aliases: ["british", "british airways", "ba"],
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
  { iata: "DGK", names: ["dera ghazi khan", "d g khan", "dg khan", "dgk"] },
  { iata: "RYK", names: ["rahim yar khan", "rahimyarkhan", "ryk"] },
  { iata: "BWP", names: ["bahawalpur", "bwp"] },
  { iata: "JED", names: ["jeddah", "makkah", "mecca"] },
  { iata: "MED", names: ["madinah", "madina", "medina"] },
  { iata: "RUH", names: ["riyadh"] },
  { iata: "DMM", names: ["dammam", "dhahran", "khobar"] },
  { iata: "TIF", names: ["taif"] },
  { iata: "YNB", names: ["yanbu"] },
  { iata: "GIZ", names: ["jizan", "gizan", "jazan"] },
  { iata: "AHB", names: ["abha"] },
  { iata: "ELQ", names: ["qassim", "buraidah", "gassim"] },
  { iata: "DXB", names: ["dubai"] },
  { iata: "SHJ", names: ["sharjah"] },
  { iata: "AUH", names: ["abu dhabi", "abudhabi"] },
  { iata: "DWC", names: ["al maktoum", "dwc"] },
  { iata: "MCT", names: ["muscat", "oman"] },
  { iata: "LHR", names: ["london", "heathrow"] },
  { iata: "LGW", names: ["gatwick"] },
  { iata: "MAN", names: ["manchester"] },
  { iata: "BHX", names: ["birmingham"] },
  { iata: "STN", names: ["stansted"] },
  { iata: "BAH", names: ["bahrain", "manama"] },
  { iata: "DOH", names: ["doha", "qatar"] },
  { iata: "KWI", names: ["kuwait"] },
  { iata: "IST", names: ["istanbul"] },
  { iata: "SAW", names: ["sabiha"] },
  { iata: "CAI", names: ["cairo"] },
  { iata: "AMM", names: ["amman"] },
];

export const KNOWN_AIRPORT_CODES = new Set<string>([
  ...CITY_AIRPORT_GROUPS.map((g) => g.iata),
  "SLL",
  "BKK",
  "CMB",
  "KUL",
  "SIN",
  "CAN",
  "YYZ",
  "JFK",
  "IAD",
]);

const AIRLINE_DISPLAY_NAMES: Record<string, string> = {
  sv: "Saudi Arabian Airlines",
  pa: "Airblue",
  xy: "Flynas",
  pk: "PIA",
  pf: "AirSial",
  er: "Serene Air",
  rx: "Riyadh Air",
  "9p": "Fly Jinnah",
  ek: "Emirates",
  ey: "Etihad Airways",
  qr: "Qatar Airways",
  fz: "Flydubai",
  g9: "Air Arabia",
  gf: "Gulf Air",
  wy: "Oman Air",
  ov: "Salam Air",
  j9: "Jazeera Airways",
  ku: "Kuwait Airways",
  f3: "Flyadeal",
  tk: "Turkish Airlines",
  ul: "SriLankan Airlines",
  ba: "British Airways",
};

function titleCaseWords(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

/**
 * Resolves a portal airline string + flight numbers into canonical display name and 2-char uppercase IATA code.
 */
export function resolveAirlineMetadata(
  portalAirline: string,
  flightNumbers: Array<string | null | undefined> = [],
): { airlineName: string; airlineIataCode: string | null } {
  const norm = cleanNorm(portalAirline);
  for (const grp of AIRLINE_GROUPS) {
    if (
      grp.canonical === norm ||
      grp.iata === norm ||
      grp.aliases.some((a) => cleanNorm(a) === norm)
    ) {
      return {
        airlineName:
          AIRLINE_DISPLAY_NAMES[grp.iata] ?? titleCaseWords(grp.canonical),
        airlineIataCode: grp.iata.toUpperCase(),
      };
    }
  }

  const flightPrefix =
    flightNumbers
      .map((fn) =>
        fn?.trim().match(/^([A-Za-z0-9]{2})(?:\s*\d|\b)/)?.[1]?.toUpperCase(),
      )
      .find((p): p is string => Boolean(p && /[A-Z]/.test(p))) ?? null;

  if (flightPrefix) {
    const byFlight = AIRLINE_GROUPS.find(
      (grp) => grp.iata.toUpperCase() === flightPrefix,
    );
    if (byFlight) {
      return {
        airlineName:
          portalAirline.trim().length > 0
            ? titleCaseWords(portalAirline)
            : (AIRLINE_DISPLAY_NAMES[byFlight.iata] ??
                titleCaseWords(byFlight.canonical)),
        airlineIataCode: flightPrefix,
      };
    }
  }

  return {
    airlineName:
      portalAirline.trim().length > 0
        ? titleCaseWords(portalAirline)
        : "Unknown Airline",
    airlineIataCode: flightPrefix,
  };
}

/**
 * Resolves a city name or airport token to a 3-letter uppercase IATA code if recognized.
 */
export function resolveAirportIata(
  rawCityOrCode: string | null | undefined,
): string | null {
  if (!rawCityOrCode) return null;
  const trimmed = rawCityOrCode.trim();
  if (/^[A-Za-z]{3}$/.test(trimmed)) return trimmed.toUpperCase();
  const lower = cleanNorm(trimmed);
  if (!lower) return null;
  const hit = CITY_AIRPORT_GROUPS.find(
    (g) => g.iata.toLowerCase() === lower || g.names.includes(lower),
  );
  return hit ? hit.iata : null;
}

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
    .map((fn) =>
      fn.trim().match(/^([A-Za-z0-9]{2})(?:\s*\d|\b)/)?.[1]?.toLowerCase(),
    )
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
  if (!isValidIsoCalendarDate(isoDate)) return null;
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  const utcDay = new Date(ms).getUTCDay(); // 0 = Sun .. 6 = Sat
  const map: DayOfWeek[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  return map[utcDay] ?? null;
}

/**
 * Parses checked baggage allowances across KG and Piece formats:
 * "46 KG" -> 46, "23+23 KG" -> 46, "20+7 KG" -> 20, "2x23 KG" -> 46, "2 PC" -> 46,
 * "Hand Carry 7 KG" -> 0, "0 Stops" -> null (E-096).
 */
export function parseFlexibleBaggageKg(
  raw: string | null | undefined,
): number | null {
  if (!raw) return null;
  const text = raw.trim();
  const withoutHandCarry = text
    .replace(
      /(?:hand\s*carry|cabin(?:\s*bag(?:gage)?)?)\s*[:=-]?\s*\d+(?:\s*\+\s*\d+)?\s*k?g?/gi,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();

  const multMatch =
    withoutHandCarry.match(/(\d+)\s*[x*]\s*(\d+)\s*KG/i) ??
    withoutHandCarry.match(/(\d+)\s*KG\s*[x*]\s*(\d+)/i);
  if (multMatch) {
    return (
      Number.parseInt(multMatch[1]!, 10) * Number.parseInt(multMatch[2]!, 10)
    );
  }

  const plusKg = withoutHandCarry.match(/(\d+(?:\s*\+\s*\d+)+)\s*KG/i);
  if (plusKg) {
    const parts = plusKg[1]!
      .split("+")
      .map((p) => Number.parseInt(p.trim(), 10))
      .filter((n) => Number.isFinite(n) && n >= 0);
    const checkedParts = parts.filter((n) => n >= 15);
    if (checkedParts.length > 0) {
      return checkedParts.reduce((acc, n) => acc + n, 0);
    }
    if (parts.length > 0) {
      return parts[0]!;
    }
  }

  const simpleKg = withoutHandCarry.match(/(\d+)\s*KG/i);
  if (simpleKg) {
    return Number.parseInt(simpleKg[1]!, 10);
  }
  const pieces = withoutHandCarry.match(
    /(\d+)\s*(?:PC|PCS|PIECE|PIECES)\b/i,
  );
  if (pieces) {
    const count = Number.parseInt(pieces[1]!, 10);
    return count > 0 ? count * 23 : 0;
  }
  if (
    /\b(?:nil|no\s*bag(?:gage)?|hand\s*carry(?:\s*only)?)\b/i.test(text) ||
    /\b0\s*kg\b/i.test(withoutHandCarry)
  ) {
    return 0;
  }
  return null;
}

const TRANSIT_HUB_CODES = new Set([
  "DXB",
  "SHJ",
  "AUH",
  "DWC",
  "DOH",
  "MCT",
  "BAH",
  "KWI",
  "IST",
  "SAW",
  "CAI",
  "AMM",
  "CMB",
  "BKK",
]);

export function isDirectFlightText(
  flightNumber: string,
  extraText = "",
  sector = "",
): boolean {
  const combined = `${flightNumber} ${extraText}`;
  if (
    /\b(?:[1-9]\d*\s*stops?|stopover|via\s+[a-z]{3,}|transit|connecting|layover)\b/i.test(
      combined,
    )
  ) {
    return false;
  }
  if (
    /[A-Z0-9]{2}\s*\d{2,4}\s*[-/,+&]\s*[A-Z0-9]{2}\s*\d{2,4}/i.test(
      flightNumber,
    )
  ) {
    return false;
  }

  if (sector) {
    const parts = sector
      .trim()
      .toUpperCase()
      .split(/[-/\s]+/)
      .map((s) => s.trim())
      .filter((s) => /^[A-Z0-9]{3}$/.test(s));
    const isSimpleThreePartRoundTrip =
      parts.length === 3 && parts[0] === parts[2];
    if (parts.length >= 3 && !isSimpleThreePartRoundTrip) {
      const middle = parts.slice(1, -1);
      const hasKsaHolyAirport =
        parts.includes("JED") || parts.includes("MED");
      if (
        middle.some(
          (code) =>
            TRANSIT_HUB_CODES.has(code) || (hasKsaHolyAirport && code === "RUH"),
        )
      ) {
        return false;
      }
    }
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
