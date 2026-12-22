import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { hasAutoLoginCredentials } from "./auth-vault.js";
import {
  CDP_PORT,
  PROFILE_DIR,
  getUpskyPage,
  isCdpUp,
  withBrowserPageLock,
} from "./chrome.js";
import {
  PackageVsTicketInputSchema,
  evaluatePackageVsTicketLandCost,
  type PackageVsTicketEvaluation,
} from "./domain/land-cost.js";
import {
  FamilyPaxSchema,
  MarkupSchema,
  ROOM_TIERS,
  RoomAllocationItemSchema,
  computeAllRoomTiersPricing,
  type MarkupConfig,
  type RoomTier,
} from "./domain/pricing.js";
import {
  PackagesSearchFilterSchema,
  compareCrossTabOptions,
  searchAndRankPackageOptions,
  type CrossTabComparisonSummary,
  type DistanceBand,
  type FlightGroupedPackage,
  type NearMissOption,
  type RankedPackageOption,
} from "./domain/ranking.js";
import {
  buildAlRamlahVendorSyncV2,
  pushAlRamlahVendorSync,
  type AlRamlahCalculatorCatalogHotelV2,
  type AlRamlahVendorSyncPayloadV2,
  type PushAlRamlahVendorSyncResult,
  type TicketSyncInput,
} from "./formatters/alramlah-studio.js";
import { matchesSectorQuery } from "./domain/aliases.js";
import { type TicketCategory } from "./site/selectors.js";
import { formatAlRamlahWhatsappQuote } from "./formatters/whatsapp-quote.js";
import { OUTPUT_ROOT, formatPktTimestamp } from "./platform.js";
import { fetchHaramainHotelRatesCatalog } from "./site/hotels.js";
import {
  fetchFullUmrahPackages,
  type UmrahPackageCard,
} from "./site/packages.js";
import {
  PackagePosterInputSchema,
  exportPackagePoster,
  normalizeNumericPackageId,
  type PosterExportResult,
} from "./site/poster.js";
import {
  ensureAuthenticated,
  inspectPortalSession,
  type PortalSessionState,
} from "./site/session.js";
import {
  UpskyCooldownError,
  readUpskyCooldownState,
} from "./site/pacing.js";
import {
  TICKET_CATEGORIES,
  TicketsSearchFilterSchema,
  fetchAllCategoriesGroupTickets,
  fetchGroupTickets,
  searchGroupTickets,
  type GroupTicketRow,
  type PricedGroupTicket,
  type TicketNearMiss,
} from "./site/tickets.js";

const packagesCompareObject = PackagesSearchFilterSchema.omit({
  tab: true,
  limit: true,
});

const packageDetailsObject = z.object({
  packageId: z
    .string()
    .min(1)
    .describe("Numeric package ID (e.g. '683') or UPV code (e.g. 'UPV683')."),
  commissionPerPersonPkr: z.number().min(0).default(0),
  infantBaseNetPkr: z
    .number()
    .finite()
    .min(0)
    .max(5_000_000)
    .nullable()
    .optional()
    .describe(
      "Optional override for UpSky with_flight Umrah infant base net in PKR (defaults to 72,000; pass null or 0 to emit infant: null).",
    ),
  markup: MarkupSchema.default({ type: "none", value: 0 }),
  pax: FamilyPaxSchema.default({
    adults: 1,
    children: 0,
    infants: 0,
    infantPricePkr: 0,
  }),
  refresh: z.boolean().default(false),
});

const formatQuoteObject = z.object({
  optionKeys: z
    .array(z.string())
    .default([])
    .describe(
      "Package optionKeys returned by upsky_packages_search (format '<packageId>:<hotelOptionId>', e.g. '658:933').",
    ),
  ticketGroupIds: z
    .array(z.string())
    .default([])
    .describe("Ticket groupIds returned by upsky_tickets_search (e.g. '3641')."),
  ticketCategory: z.enum(TICKET_CATEGORIES).default("umrah"),
  roomType: z.enum(ROOM_TIERS).default("quad"),
  roomAllocations: z
    .array(RoomAllocationItemSchema)
    .optional()
    .describe(
      "Optional split-room group allocation (e.g. [{ tier: 'triple', beds: 3 }, { tier: 'double', beds: 2 }]).",
    ),
  commissionPerPersonPkr: z.number().min(0).default(0),
  infantBaseNetPkr: z
    .number()
    .finite()
    .min(0)
    .max(5_000_000)
    .nullable()
    .optional()
    .describe(
      "Optional override for UpSky with_flight Umrah infant base net in PKR (defaults to 72,000; pass null or 0 to emit infant: null).",
    ),
  markup: MarkupSchema.default({ type: "none", value: 0 }),
  pax: FamilyPaxSchema.default({
    adults: 1,
    children: 0,
    infants: 0,
    infantPricePkr: 0,
  }),
  customerName: z.string().optional(),
  showAllRoomTiers: z.boolean().default(true),
  customNote: z.string().optional(),
});

const TICKET_SYNC_TABS = [
  ...TICKET_CATEGORIES,
  "ksa",
  "uae",
  "oman",
  "bahrain",
  "uk",
] as const;

type TicketSyncTab = (typeof TICKET_SYNC_TABS)[number];

const ALL_SYNC_TABS = [
  "both",
  "non_commission",
  "commission",
  ...TICKET_SYNC_TABS,
] as const;

function isTicketSyncTab(value: string | undefined): value is TicketSyncTab {
  return (
    value !== undefined &&
    (TICKET_SYNC_TABS as readonly string[]).includes(value)
  );
}

function mapSyncTabToTicketCategory(tab: TicketSyncTab): TicketCategory {
  if (tab === "ksa") return "ksa_one_way";
  if (tab === "uae") return "uae_one_way";
  if (tab === "oman") return "oman_one_way";
  if (tab === "bahrain") return "all";
  if (tab === "uk") return "uk_one_way";
  return tab;
}

const exportAlramlahObject = z.object({
  includePackages: z
    .boolean()
    .default(true)
    .describe("Include Full Umrah Packages in packages[] (default true)."),
  optionKeys: z
    .array(z.string())
    .default([])
    .describe(
      "Specific package optionKeys ('<packageId>:<hotelOptionId>') to export. Leave empty to export top matching options from filters.",
    ),
  includeTickets: z
    .boolean()
    .default(false)
    .describe(
      "When true, fetches and exports Group Air Tickets into tickets[] (automatically true when ticketGroupIds, ticketCategory, or ticketTab is provided).",
    ),
  ticketGroupIds: z
    .array(z.string())
    .default([])
    .describe(
      "Specific ticket groupIds (e.g. '3641' or 'AG#3641') to include in tickets[].",
    ),
  tab: z
    .enum(ALL_SYNC_TABS)
    .optional()
    .describe(
      "Package tab ('both' | 'non_commission' | 'commission') or ticket tab ('umrah' | 'ksa' | 'uae' | 'oman' | 'bahrain' | 'uk' | 'all').",
    ),
  packageTab: z
    .enum(["both", "non_commission", "commission"])
    .optional()
    .describe("Explicit Full Umrah Packages tab filter."),
  ticketCategory: z
    .enum(TICKET_SYNC_TABS)
    .optional()
    .describe("Explicit Group Tickets tab filter."),
  ticketTab: z
    .enum(TICKET_SYNC_TABS)
    .optional()
    .describe("Alias for ticketCategory ('umrah' | 'ksa' | 'uae' | 'oman' | 'bahrain' | 'uk' | 'all')."),
  sweepAllTicketCategories: z
    .boolean()
    .default(false)
    .describe(
      "When false (default), exporting 'all' or omitted ticketCategory makes a single paced page load to groups-by-filter-new.php?groups=all (with compact_view.php fallback only if empty). Set true only when explicitly sweeping all 6 regional ticket tabs.",
    ),
  origin: z
    .string()
    .optional()
    .describe("Origin airport/city filter across packages and tickets (e.g. 'LHE', 'Lahore', 'Pindi')."),
  sector: z.string().optional(),
  sectors: z.array(z.string()).optional(),
  airline: z.string().optional(),
  airlines: z.array(z.string()).optional(),
  durationDays: z
    .union([z.number().int().positive(), z.array(z.number().int().positive())])
    .optional(),
  departureDateFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  departureDateTo: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  includeIncompleteStays: z.boolean().default(false),
  includeCallNow: z
    .boolean()
    .default(false)
    .describe("When true, includes '.callnow' ticket rows alongside instant '.booknow' rows."),
  groupByFlightMatrix: z
    .boolean()
    .default(true)
    .describe(
      "When true (default), groups package options by flightGroupKey with lead option at top-level and all hotel variants inside hotelOptions[].",
    ),
  includeCalculatorCatalog: z
    .boolean()
    .default(false)
    .describe(
      "When true, exports deduplicated Makkah & Madinah hotels into calculatorCatalog.hotels.",
    ),
  includeHotelRates: z
    .boolean()
    .default(false)
    .describe(
      "When true (with includeCalculatorCatalog), also scrapes makkah-hotels-rates.php and madina-hotels-rates.php.",
    ),
  commissionPerPersonPkr: z.number().min(0).default(0),
  infantBaseNetPkr: z
    .number()
    .finite()
    .min(0)
    .max(5_000_000)
    .nullable()
    .optional()
    .describe(
      "Optional override for UpSky with_flight Umrah infant base net in PKR (defaults to 72,000; pass null or 0 to emit infant: null).",
    ),
  markup: MarkupSchema.default({ type: "none", value: 0 }),
  limit: z
    .number()
    .int()
    .min(0)
    .max(50000)
    .default(0)
    .describe("Maximum number of package options to export (0 returns all matching packages)."),
  ticketLimit: z
    .number()
    .int()
    .min(0)
    .max(10000)
    .default(100)
    .describe("Maximum number of tickets to export (0 returns all matching tickets)."),
  refresh: z.boolean().default(false),
  saveToFile: z
    .boolean()
    .default(false)
    .describe("When true, also writes JSON to ~/upsky-mcp-out/exports/."),
});

const pushAlramlahObject = exportAlramlahObject.extend({
  syncUrl: z
    .string()
    .url()
    .optional()
    .describe(
      "Optional override for ALRAMLAH_SYNC_URL (only http://localhost:..., http://127.0.0.1:..., or https://alramlahtravels.com/... allowed; upsky.pk is strictly forbidden).",
    ),
});

export const shapes = {
  status: {
    detailed: z
      .boolean()
      .default(true)
      .describe(
        "When true, attaches over CDP (launching Chrome if needed) and verifies live UpSky PHPSESSID session state.",
      ),
  },
  wait: {
    task_ids: z
      .array(z.string())
      .optional()
      .describe(
        "Task IDs returned by a slow call that answered still_working: true. Omit to wait on all active tasks.",
      ),
    timeout_seconds: z
      .number()
      .int()
      .min(5)
      .max(300)
      .default(40)
      .describe("Maximum seconds to wait in this poll before returning current task states."),
  },
  packagesSearch: PackagesSearchFilterSchema.shape,
  packagesCompare: packagesCompareObject.shape,
  packageDetails: packageDetailsObject.shape,
  packageVsTicket: PackageVsTicketInputSchema.shape,
  packagePoster: PackagePosterInputSchema.shape,
  ticketsSearch: TicketsSearchFilterSchema.shape,
  formatQuote: formatQuoteObject.shape,
  exportAlramlah: exportAlramlahObject.shape,
  pushAlramlah: pushAlramlahObject.shape,
};

export interface StatusResult {
  signedIn: boolean;
  inPortal: boolean;
  agencyName: string | null;
  currentUrl: string | null;
  cdpUp: boolean;
  cdpPort: number;
  profileDir: string;
  autoLoginConfigured: boolean;
  reauthenticated: boolean;
  checkedAtPkt: string;
  cooldown?: ReturnType<typeof readUpskyCooldownState>;
  hint?: string;
}

export interface PackagesSearchResult {
  cached: boolean;
  cacheAgeSeconds: number;
  fetchedAtPkt: string;
  domWarning?: string;
  totalCardsScanned: number;
  totalHotelOptionsScanned: number;
  excludedIncompleteCount: number;
  matchedCount: number;
  returnedCount: number;
  effectiveMarkup: MarkupConfig;
  perTierMatchCounts: Partial<Record<RoomTier, number>>;
  distanceBandCounts: Partial<Record<DistanceBand, number>>;
  advisories: string[];
  nearMisses: NearMissOption[];
  flightGroups?: FlightGroupedPackage[];
  results: RankedPackageOption[];
}

export interface PackagesCompareResult extends CrossTabComparisonSummary {
  cached: boolean;
  cacheAgeSeconds: number;
  fetchedAtPkt: string;
}

export interface PackageDetailsResult {
  cached: boolean;
  cacheAgeSeconds: number;
  fetchedAtPkt: string;
  package: UmrahPackageCard;
  pricedHotelOptions: Array<{
    optionKey: string;
    hotelOptionId: string;
    makkahHotel: string;
    makkahDistanceM: number | null;
    makkahNights: number | null;
    madinahHotel: string;
    madinahDistanceM: number | null;
    madinahNights: number | null;
    isCompleteDualHaramStay: boolean;
    dataWarnings: string[];
    roomPricing: ReturnType<typeof computeAllRoomTiersPricing>;
  }>;
}

export interface PackageVsTicketResult extends PackageVsTicketEvaluation {
  packagesCached: boolean;
  ticketsCached: boolean;
  evaluatedAtPkt: string;
}

export interface TicketsSearchResult {
  category: string;
  cached: boolean;
  cacheAgeSeconds: number;
  fetchedAtPkt: string;
  portalInventoryNote?: string;
  totalScanned: number;
  matchedCount: number;
  returnedCount: number;
  effectiveMarkup: MarkupConfig;
  nearMisses: TicketNearMiss[];
  results: PricedGroupTicket[];
}

export interface FormatQuoteResult {
  quoteText: string;
  packagesQuoted: number;
  ticketsQuoted: number;
  redactionVerified: true;
}

export interface ExportAlramlahResult extends AlRamlahVendorSyncPayloadV2 {
  savedFilePath?: string;
}

export interface PushAlRamlahResult extends PushAlRamlahVendorSyncResult {
  savedFilePath?: string;
}

export interface Core {
  status(args: { detailed?: boolean }): Promise<StatusResult>;
  packagesSearch(
    args: z.input<typeof PackagesSearchFilterSchema>,
  ): Promise<PackagesSearchResult>;
  packagesCompare(
    args: z.input<typeof packagesCompareObject>,
  ): Promise<PackagesCompareResult>;
  packageDetails(
    args: z.input<typeof packageDetailsObject>,
  ): Promise<PackageDetailsResult>;
  packageVsTicket(
    args: z.input<typeof PackageVsTicketInputSchema>,
  ): Promise<PackageVsTicketResult>;
  packagePoster(
    args: z.input<typeof PackagePosterInputSchema>,
  ): Promise<PosterExportResult>;
  ticketsSearch(
    args: z.input<typeof TicketsSearchFilterSchema>,
  ): Promise<TicketsSearchResult>;
  formatQuote(
    args: z.input<typeof formatQuoteObject>,
  ): Promise<FormatQuoteResult>;
  exportAlramlah(
    args: z.input<typeof exportAlramlahObject>,
  ): Promise<ExportAlramlahResult>;
  pushAlramlah(
    args: z.input<typeof pushAlramlahObject>,
  ): Promise<PushAlRamlahResult>;
}

export class LocalCore implements Core {
  async status(args: { detailed?: boolean }): Promise<StatusResult> {
    const detailed = args.detailed ?? true;
    const cdpUp = await isCdpUp();
    const autoLoginConfigured = hasAutoLoginCredentials();
    const existingCooldown = readUpskyCooldownState();

    if (existingCooldown?.active) {
      return {
        signedIn: false,
        inPortal: false,
        agencyName: null,
        currentUrl: null,
        cdpUp,
        cdpPort: CDP_PORT,
        profileDir: PROFILE_DIR,
        autoLoginConfigured,
        reauthenticated: false,
        checkedAtPkt: formatPktTimestamp(),
        cooldown: existingCooldown,
        hint: `UpSky portal circuit breaker is open until ${existingCooldown.cooldownUntilIso} (${String(existingCooldown.status)}: ${existingCooldown.reason}).`,
      };
    }

    if (!detailed && !cdpUp) {
      return {
        signedIn: false,
        inPortal: false,
        agencyName: null,
        currentUrl: null,
        cdpUp: false,
        cdpPort: CDP_PORT,
        profileDir: PROFILE_DIR,
        autoLoginConfigured,
        reauthenticated: false,
        checkedAtPkt: formatPktTimestamp(),
        cooldown: null,
        hint: "Dedicated Chrome is not open yet. Call upsky_status with detailed=true or run `npm run login`.",
      };
    }

    return withBrowserPageLock(async () => {
      const page = await getUpskyPage();
      try {
        const onUpskyOrigin = /^https?:\/\/(www\.)?upsky\.pk(\/|$)/i.test(
          page.url(),
        );
        const session: PortalSessionState =
          autoLoginConfigured || !onUpskyOrigin
            ? await ensureAuthenticated(page)
            : await inspectPortalSession(page);

        return {
          signedIn: session.signedIn,
          inPortal: session.inPortal,
          agencyName: session.agencyName,
          currentUrl: session.currentUrl,
          cdpUp: true,
          cdpPort: CDP_PORT,
          profileDir: PROFILE_DIR,
          autoLoginConfigured: session.autoLoginConfigured,
          reauthenticated: session.reauthenticated,
          checkedAtPkt: session.checkedAtPkt,
          cooldown: readUpskyCooldownState(),
          ...(session.hint ? { hint: session.hint } : {}),
        };
      } catch (err: unknown) {
        if (err instanceof UpskyCooldownError) {
          return {
            signedIn: false,
            inPortal: false,
            agencyName: null,
            currentUrl: page.url(),
            cdpUp: true,
            cdpPort: CDP_PORT,
            profileDir: PROFILE_DIR,
            autoLoginConfigured,
            reauthenticated: false,
            checkedAtPkt: formatPktTimestamp(),
            cooldown: readUpskyCooldownState(),
            hint: err.message,
          };
        }
        throw err;
      }
    });
  }

  async packagesSearch(
    rawArgs: z.input<typeof PackagesSearchFilterSchema>,
  ): Promise<PackagesSearchResult> {
    const parsed = PackagesSearchFilterSchema.parse(rawArgs);
    const snap = await fetchFullUmrahPackages({ refresh: parsed.refresh });
    const search = searchAndRankPackageOptions(snap.packages, parsed);
    return {
      cached: snap.cached,
      cacheAgeSeconds: snap.cacheAgeSeconds,
      fetchedAtPkt: snap.fetchedAtPkt,
      ...(snap.domWarning ? { domWarning: snap.domWarning } : {}),
      totalCardsScanned: search.totalCardsScanned,
      totalHotelOptionsScanned: search.totalHotelOptionsScanned,
      excludedIncompleteCount: search.excludedIncompleteCount,
      matchedCount: search.matchedCount,
      returnedCount: search.results.length,
      effectiveMarkup: search.effectiveMarkup,
      perTierMatchCounts: search.perTierMatchCounts,
      distanceBandCounts: search.distanceBandCounts,
      advisories: search.advisories,
      nearMisses: search.nearMisses,
      ...(search.flightGroups ? { flightGroups: search.flightGroups } : {}),
      results: search.results,
    };
  }

  async packagesCompare(
    rawArgs: z.input<typeof packagesCompareObject>,
  ): Promise<PackagesCompareResult> {
    const parsed = packagesCompareObject.parse(rawArgs);
    const snap = await fetchFullUmrahPackages({ refresh: parsed.refresh });
    const cmp = compareCrossTabOptions(snap.packages, parsed);
    return {
      cached: snap.cached,
      cacheAgeSeconds: snap.cacheAgeSeconds,
      fetchedAtPkt: snap.fetchedAtPkt,
      ...cmp,
    };
  }

  async packageDetails(
    rawArgs: z.input<typeof packageDetailsObject>,
  ): Promise<PackageDetailsResult> {
    const parsed = packageDetailsObject.parse(rawArgs);
    const numericId = normalizeNumericPackageId(parsed.packageId);
    const snap = await fetchFullUmrahPackages({ refresh: parsed.refresh });
    const pkg = snap.packages.find(
      (p) =>
        p.packageId === numericId ||
        p.packageCode.toUpperCase() === `UPV${numericId}`,
    );
    if (!pkg) {
      throw new Error(
        `Package ${parsed.packageId} not found in live UpSky inventory (${snap.packages.length} packages checked).`,
      );
    }

    return {
      cached: snap.cached,
      cacheAgeSeconds: snap.cacheAgeSeconds,
      fetchedAtPkt: snap.fetchedAtPkt,
      package: pkg,
      pricedHotelOptions: pkg.hotelOptions.map((opt) => ({
        optionKey: `${pkg.packageId}:${opt.hotelOptionId}`,
        hotelOptionId: opt.hotelOptionId,
        makkahHotel: opt.makkahHotel,
        makkahDistanceM: opt.makkahDistanceM,
        makkahNights: opt.makkahNights,
        madinahHotel: opt.madinahHotel,
        madinahDistanceM: opt.madinahDistanceM,
        madinahNights: opt.madinahNights,
        isCompleteDualHaramStay: opt.isCompleteDualHaramStay,
        dataWarnings: opt.dataWarnings,
        roomPricing: computeAllRoomTiersPricing({
          basePrices: opt.basePricesPkr,
          tab: pkg.tab,
          commissionPerPersonPkr: parsed.commissionPerPersonPkr,
          markup: parsed.markup,
          pax: parsed.pax,
        }),
      })),
    };
  }

  async packageVsTicket(
    rawArgs: z.input<typeof PackageVsTicketInputSchema>,
  ): Promise<PackageVsTicketResult> {
    const parsed = PackageVsTicketInputSchema.parse(rawArgs);
    const numericId = normalizeNumericPackageId(parsed.packageId);
    const pkgSnap = await fetchFullUmrahPackages({ refresh: parsed.refresh });
    const pkg = pkgSnap.packages.find(
      (p) =>
        p.packageId === numericId ||
        p.packageCode.toUpperCase() === `UPV${numericId}`,
    );
    if (!pkg) {
      throw new Error(
        `Package ${parsed.packageId} not found in live UpSky inventory (${pkgSnap.packages.length} packages checked).`,
      );
    }

    const tixSnap = await fetchGroupTickets({
      category: "umrah",
      refresh: parsed.refresh,
    });

    const evalRes = evaluatePackageVsTicketLandCost({
      pkg,
      tickets: tixSnap.tickets,
      roomType: parsed.roomType,
      commissionPerPersonPkr: parsed.commissionPerPersonPkr,
      diyLandEstimatePerPersonPkr: parsed.diyLandEstimatePerPersonPkr,
      bedsCount: parsed.pax.adults + parsed.pax.children,
    });

    return {
      ...evalRes,
      packagesCached: pkgSnap.cached,
      ticketsCached: tixSnap.cached,
      evaluatedAtPkt: formatPktTimestamp(),
    };
  }

  async packagePoster(
    rawArgs: z.input<typeof PackagePosterInputSchema>,
  ): Promise<PosterExportResult> {
    return exportPackagePoster(rawArgs);
  }

  async ticketsSearch(
    rawArgs: z.input<typeof TicketsSearchFilterSchema>,
  ): Promise<TicketsSearchResult> {
    const parsed = TicketsSearchFilterSchema.parse(rawArgs);
    const snap = await fetchGroupTickets({
      category: parsed.category,
      refresh: parsed.refresh,
    });
    const search = searchGroupTickets(snap.tickets, parsed);
    return {
      category: snap.category,
      cached: snap.cached,
      cacheAgeSeconds: snap.cacheAgeSeconds,
      fetchedAtPkt: snap.fetchedAtPkt,
      ...(snap.portalInventoryNote
        ? { portalInventoryNote: snap.portalInventoryNote }
        : {}),
      totalScanned: search.totalScanned,
      matchedCount: search.matchedCount,
      returnedCount: search.results.length,
      effectiveMarkup: search.effectiveMarkup,
      nearMisses: search.nearMisses,
      results: search.results,
    };
  }

  async formatQuote(
    rawArgs: z.input<typeof formatQuoteObject>,
  ): Promise<FormatQuoteResult> {
    const parsed = formatQuoteObject.parse(rawArgs);
    if (
      parsed.optionKeys.length === 0 &&
      parsed.ticketGroupIds.length === 0
    ) {
      throw new Error(
        "Provide at least one package optionKey in optionKeys or ticket ID in ticketGroupIds.",
      );
    }

    const matchedPackages: RankedPackageOption[] = [];
    if (parsed.optionKeys.length > 0) {
      const snap = await fetchFullUmrahPackages();
      const byKey = new Map<string, RankedPackageOption>();
      for (const card of snap.packages) {
        const cardRanked = searchAndRankPackageOptions([card], {
          tab: "both",
          roomType: parsed.roomType,
          roomAllocations: parsed.roomAllocations,
          includeOnRequest: true,
          includeIncompleteStays: true,
          commissionPerPersonPkr: parsed.commissionPerPersonPkr,
          markup: parsed.markup,
          pax: parsed.pax,
          minSeats: 0,
          limit: 0,
        });
        for (const r of cardRanked.results) byKey.set(r.optionKey, r);
      }

      for (const key of parsed.optionKeys) {
        const hit = byKey.get(key.trim());
        if (!hit) {
          throw new Error(
            `Package optionKey "${key}" not found. Run upsky_packages_search first to get valid optionKeys.`,
          );
        }
        matchedPackages.push(hit);
      }
    }

    const matchedTickets: PricedGroupTicket[] = [];
    if (parsed.ticketGroupIds.length > 0) {
      const snap = await fetchGroupTickets({
        category: parsed.ticketCategory,
      });
      const priced = searchGroupTickets(snap.tickets, {
        category: parsed.ticketCategory,
        markup: parsed.markup,
        pax: {
          adults: parsed.pax.adults,
          children: parsed.pax.children,
          infants: parsed.pax.infants,
        },
        minSeats: 0,
        limit: 0,
      }).results;
      const byId = new Map(priced.map((t) => [t.groupId, t]));
      for (const rawId of parsed.ticketGroupIds) {
        const cleanId = rawId.trim().replace(/^AG#\s*/i, "");
        const hit = byId.get(cleanId);
        if (!hit) {
          throw new Error(
            `Ticket groupId "${rawId}" not found in category "${parsed.ticketCategory}".`,
          );
        }
        matchedTickets.push(hit);
      }
    }

    const quoteText = formatAlRamlahWhatsappQuote({
      customerName: parsed.customerName,
      packages: matchedPackages,
      tickets: matchedTickets,
      showAllRoomTiers: parsed.showAllRoomTiers,
      customNote: parsed.customNote,
    });

    return {
      quoteText,
      packagesQuoted: matchedPackages.length,
      ticketsQuoted: matchedTickets.length,
      redactionVerified: true,
    };
  }

  private async buildVendorSyncPayload(
    parsed: z.output<typeof exportAlramlahObject>,
  ): Promise<AlRamlahVendorSyncPayloadV2> {
    const resolvedPackageTab: "both" | "non_commission" | "commission" =
      parsed.packageTab ??
      (parsed.tab === "non_commission" ||
      parsed.tab === "commission" ||
      parsed.tab === "both"
        ? parsed.tab
        : "both");

    const rawTicketTab: TicketSyncTab | undefined =
      parsed.ticketCategory ??
      parsed.ticketTab ??
      (isTicketSyncTab(parsed.tab) ? parsed.tab : undefined);

    const shouldIncludeTickets =
      parsed.includeTickets ||
      parsed.ticketGroupIds.length > 0 ||
      rawTicketTab !== undefined;

    const shouldIncludeCalculatorCatalog =
      parsed.includeCalculatorCatalog || parsed.includeHotelRates;

    let sourcePackageCards: UmrahPackageCard[] | undefined;
    let selectedPackages: RankedPackageOption[] = [];
    if (parsed.includePackages || shouldIncludeCalculatorCatalog) {
      const packageRefresh = parsed.includePackages ? parsed.refresh : false;
      const snap = await fetchFullUmrahPackages({ refresh: packageRefresh });
      sourcePackageCards = snap.packages;
      if (parsed.includePackages) {
        if (parsed.optionKeys.length > 0) {
          const keySet = new Set(parsed.optionKeys.map((k) => k.trim()));
          const byKey = new Map<string, RankedPackageOption>();
          for (const card of snap.packages) {
            const cardRanked = searchAndRankPackageOptions([card], {
              tab: "both",
              includeOnRequest: true,
              includeIncompleteStays: true,
              commissionPerPersonPkr: parsed.commissionPerPersonPkr,
              markup: parsed.markup,
              minSeats: 0,
              limit: 0,
            }).results;
            for (const r of cardRanked) {
              if (keySet.has(r.optionKey)) byKey.set(r.optionKey, r);
            }
          }
          selectedPackages = parsed.optionKeys
            .map((k) => byKey.get(k.trim()))
            .filter((item): item is RankedPackageOption => Boolean(item));
          if (selectedPackages.length === 0) {
            throw new Error(
              `None of the requested package optionKeys (${parsed.optionKeys.join(", ")}) matched live UpSky inventory.`,
            );
          }
        } else {
          selectedPackages = searchAndRankPackageOptions(snap.packages, {
            tab: resolvedPackageTab,
            originCity: parsed.origin,
            sector: parsed.sector,
            sectors: parsed.sectors,
            airline: parsed.airline,
            airlines: parsed.airlines,
            durationDays: parsed.durationDays,
            departureDateFrom: parsed.departureDateFrom,
            departureDateTo: parsed.departureDateTo,
            includeIncompleteStays: parsed.includeIncompleteStays,
            roomTypes: ["sharing", "quint", "quad", "triple", "double"],
            commissionPerPersonPkr: parsed.commissionPerPersonPkr,
            markup: parsed.markup,
            minSeats: 0,
            limit: parsed.limit,
          }).results;
        }
      }
    }

    let selectedTickets: TicketSyncInput[] = [];
    if (shouldIncludeTickets) {
      const effectiveTab: TicketSyncTab = rawTicketTab ?? "all";
      const fetchCategory = mapSyncTabToTicketCategory(effectiveTab);
      const shouldSweepAllTabs =
        parsed.sweepAllTicketCategories === true &&
        (rawTicketTab === undefined ||
          effectiveTab === "all" ||
          fetchCategory === "all");
      const rawFetchedTickets: GroupTicketRow[] = shouldSweepAllTabs
        ? await fetchAllCategoriesGroupTickets({ refresh: parsed.refresh })
        : (
            await fetchGroupTickets({
              category: fetchCategory,
              refresh: parsed.refresh,
            })
          ).tickets;

      const baseRows: TicketSyncInput[] = rawFetchedTickets
        .filter((row) => row.currency === "PKR" && row.adultFarePkr > 0)
        .filter((row) =>
          effectiveTab === "bahrain"
            ? /\bbahrain\b|\bbah\b/i.test(
                `${row.groupCategoryLabel} ${row.sector} ${row.routeLabel}`,
              )
            : true,
        )
        .map((row) => ({
          ...row,
          tabCategory:
            rawTicketTab && rawTicketTab !== "all" ? rawTicketTab : row.category,
        }));

      if (parsed.ticketGroupIds.length > 0) {
        const cleanIds = parsed.ticketGroupIds.map((id) =>
          id.trim().replace(/^AG#\s*/i, ""),
        );
        const byId = new Map(baseRows.map((row) => [row.groupId, row]));
        selectedTickets = cleanIds
          .map((id) => byId.get(id))
          .filter((item): item is TicketSyncInput => Boolean(item));
        if (selectedTickets.length === 0) {
          throw new Error(
            `None of the requested ticketGroupIds (${parsed.ticketGroupIds.join(", ")}) matched category "${fetchCategory}".`,
          );
        }
      } else {
        const originFiltered = parsed.origin
          ? baseRows.filter((row) => {
              const originSeg = row.sector.split(/[-/\s]+/)[0] ?? "";
              return matchesSectorQuery(
                originSeg,
                [row.routeLabel],
                parsed.origin,
              );
            })
          : baseRows;

        const availabilityFiltered = originFiltered.filter(
          (row) =>
            (row.bookingStatus === "bookable" && row.seatsAvailable >= 0) ||
            (parsed.includeCallNow && row.bookingStatus === "call_now"),
        );

        const searched = searchGroupTickets(availabilityFiltered, {
          category: fetchCategory,
          sector: parsed.sector,
          sectors: parsed.sectors,
          airline: parsed.airline,
          airlines: parsed.airlines,
          departureDateFrom: parsed.departureDateFrom,
          departureDateTo: parsed.departureDateTo,
          includeCallNow: parsed.includeCallNow,
          minSeats: 0,
          limit: parsed.ticketLimit,
        }).results;

        const byId = new Map<string, TicketSyncInput>();
        for (const row of availabilityFiltered) {
          const prev = byId.get(row.groupId);
          if (!prev || row.seatsAvailable > prev.seatsAvailable) {
            byId.set(row.groupId, row);
          }
        }
        const seenTicketIds = new Set<string>();
        selectedTickets = [];
        for (const row of searched) {
          if (seenTicketIds.has(row.groupId)) continue;
          seenTicketIds.add(row.groupId);
          selectedTickets.push(
            byId.get(row.groupId) ?? {
              ...row,
              tabCategory:
                rawTicketTab && rawTicketTab !== "all"
                  ? rawTicketTab
                  : row.category,
            },
          );
        }
      }
    }

    let extraCatalogHotels: AlRamlahCalculatorCatalogHotelV2[] | undefined;
    if (shouldIncludeCalculatorCatalog && parsed.includeHotelRates) {
      extraCatalogHotels = await fetchHaramainHotelRatesCatalog({
        refresh: parsed.refresh,
      });
    }

    return buildAlRamlahVendorSyncV2({
      packages: selectedPackages,
      sourcePackages: sourcePackageCards,
      tickets: selectedTickets,
      upskyCommissionAppliedPkr: parsed.commissionPerPersonPkr,
      ...(parsed.infantBaseNetPkr !== undefined
        ? { infantBaseNetPkr: parsed.infantBaseNetPkr }
        : {}),
      groupByFlightMatrix: parsed.groupByFlightMatrix,
      includeCalculatorCatalog: shouldIncludeCalculatorCatalog,
      extraCatalogHotels,
    });
  }

  private maybeSaveVendorSyncFile(
    payload: AlRamlahVendorSyncPayloadV2,
    saveToFile: boolean,
  ): string | undefined {
    if (!saveToFile) return undefined;
    const outDir = join(OUTPUT_ROOT, "exports");
    mkdirSync(outDir, { recursive: true });
    const savedFilePath = join(
      outDir,
      `alramlah-sync-v2-${Date.now()}.json`,
    );
    writeFileSync(savedFilePath, JSON.stringify(payload, null, 2), "utf8");
    return savedFilePath;
  }

  async exportAlramlah(
    rawArgs: z.input<typeof exportAlramlahObject>,
  ): Promise<ExportAlramlahResult> {
    const parsed = exportAlramlahObject.parse(rawArgs);
    const payload = await this.buildVendorSyncPayload(parsed);
    const savedFilePath = this.maybeSaveVendorSyncFile(
      payload,
      parsed.saveToFile,
    );
    return savedFilePath ? { ...payload, savedFilePath } : payload;
  }

  async pushAlramlah(
    rawArgs: z.input<typeof pushAlramlahObject>,
  ): Promise<PushAlRamlahResult> {
    const parsed = pushAlramlahObject.parse(rawArgs);
    const payload = await this.buildVendorSyncPayload(parsed);
    const savedFilePath = this.maybeSaveVendorSyncFile(
      payload,
      parsed.saveToFile,
    );
    const pushRes = await pushAlRamlahVendorSync(
      payload,
      parsed.syncUrl ? { syncUrl: parsed.syncUrl } : undefined,
    );
    return savedFilePath ? { ...pushRes, savedFilePath } : pushRes;
  }
}
