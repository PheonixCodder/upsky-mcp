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
  exportForAlRamlahStudio,
  type AlRamlahStudioExport,
} from "./formatters/alramlah-studio.js";
import { formatAlRamlahWhatsappQuote } from "./formatters/whatsapp-quote.js";
import { OUTPUT_ROOT, formatPktTimestamp } from "./platform.js";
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
  TICKET_CATEGORIES,
  TicketsSearchFilterSchema,
  fetchGroupTickets,
  searchGroupTickets,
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

const exportAlramlahObject = z.object({
  optionKeys: z
    .array(z.string())
    .default([])
    .describe(
      "Specific optionKeys ('<packageId>:<hotelOptionId>') to export. Leave empty to export top matching options from filters.",
    ),
  sector: z.string().optional(),
  airline: z.string().optional(),
  durationDays: z.number().int().positive().optional(),
  commissionPerPersonPkr: z.number().min(0).default(0),
  markup: MarkupSchema.default({ type: "none", value: 0 }),
  limit: z.number().int().min(1).max(50).default(10),
  saveToFile: z
    .boolean()
    .default(false)
    .describe("When true, also writes JSON to ~/upsky-mcp-out/exports/."),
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

export interface ExportAlramlahResult extends AlRamlahStudioExport {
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
}

export class LocalCore implements Core {
  async status(args: { detailed?: boolean }): Promise<StatusResult> {
    const detailed = args.detailed ?? true;
    const cdpUp = await isCdpUp();
    const autoLoginConfigured = hasAutoLoginCredentials();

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
        hint: "Dedicated Chrome is not open yet. Call upsky_status with detailed=true or run `npm run login`.",
      };
    }

    return withBrowserPageLock(async () => {
      const page = await getUpskyPage();
      const session: PortalSessionState = autoLoginConfigured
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
        ...(session.hint ? { hint: session.hint } : {}),
      };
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
          limit: 300,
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
        limit: 200,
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

  async exportAlramlah(
    rawArgs: z.input<typeof exportAlramlahObject>,
  ): Promise<ExportAlramlahResult> {
    const parsed = exportAlramlahObject.parse(rawArgs);
    const snap = await fetchFullUmrahPackages();

    let selected: RankedPackageOption[];
    if (parsed.optionKeys.length > 0) {
      const keySet = new Set(parsed.optionKeys.map((k) => k.trim()));
      selected = [];
      for (const card of snap.packages) {
        const cardRanked = searchAndRankPackageOptions([card], {
          tab: "both",
          includeOnRequest: true,
          includeIncompleteStays: true,
          commissionPerPersonPkr: parsed.commissionPerPersonPkr,
          markup: parsed.markup,
          minSeats: 0,
          limit: 300,
        }).results;
        for (const r of cardRanked) {
          if (keySet.has(r.optionKey)) selected.push(r);
        }
      }
    } else {
      selected = searchAndRankPackageOptions(snap.packages, {
        tab: "both",
        sector: parsed.sector,
        airline: parsed.airline,
        durationDays: parsed.durationDays,
        commissionPerPersonPkr: parsed.commissionPerPersonPkr,
        markup: parsed.markup,
        limit: parsed.limit,
      }).results;
    }

    const exported = exportForAlRamlahStudio(selected);
    if (parsed.saveToFile) {
      const outDir = join(OUTPUT_ROOT, "exports");
      mkdirSync(outDir, { recursive: true });
      const savedFilePath = join(
        outDir,
        `alramlah-packages-${Date.now()}.json`,
      );
      writeFileSync(savedFilePath, JSON.stringify(exported, null, 2), "utf8");
      return { ...exported, savedFilePath };
    }
    return exported;
  }
}
