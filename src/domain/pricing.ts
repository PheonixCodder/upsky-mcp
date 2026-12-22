import { z } from "zod";

export const ROOM_TIERS = ["sharing", "quint", "quad", "triple", "double"] as const;
export type RoomTier = (typeof ROOM_TIERS)[number];

export const ROOM_TIER_MULTIPLES: Readonly<Record<RoomTier, number>> = {
  sharing: 1,
  double: 2,
  triple: 3,
  quad: 4,
  quint: 5,
};

export const DEFAULT_UPSKY_INFANT_NET_PKR = 72_000;
export const MIN_INFANT_MARKUP_FLOOR_PKR = 2_500;

export const PACKAGE_TABS = ["non_commission", "commission"] as const;
export type PackageTab = (typeof PACKAGE_TABS)[number];

export const MarkupSchema = z.object({
  type: z
    .enum(["none", "percent", "fixed_pkr"])
    .default("none")
    .describe("Markup mode: 'none', 'percent' (% added to base/net), or 'fixed_pkr' (PKR per bed-occupying pax)."),
  value: z
    .number()
    .min(0)
    .default(0)
    .describe("Markup percentage (e.g. 5 for 5%) or fixed PKR per person (e.g. 8000)."),
});

export type MarkupConfig = z.infer<typeof MarkupSchema>;

export const FamilyPaxSchema = z.object({
  adults: z.number().int().min(1).max(50).default(1),
  children: z.number().int().min(0).max(50).default(0),
  infants: z.number().int().min(0).max(20).default(0),
  infantPricePkr: z
    .number()
    .min(0)
    .default(0)
    .describe("Per-infant package charge in PKR (Infants occupy 0 beds and 0 airline seats per CONST-DOM-02)."),
});

export type FamilyPax = z.infer<typeof FamilyPaxSchema>;

export const RoomAllocationItemSchema = z
  .object({
    tier: z.enum(ROOM_TIERS),
    beds: z
      .number()
      .int()
      .min(1)
      .max(50)
      .describe("Number of bed-occupying pilgrims (adults + children) assigned to this room tier."),
  })
  .superRefine((item, ctx) => {
    const multiple = ROOM_TIER_MULTIPLES[item.tier];
    if (item.beds % multiple !== 0) {
      ctx.addIssue({
        code: "custom",
        path: ["beds"],
        message: `Whole-room multiple required for ${item.tier}: beds (${item.beds}) must be a multiple of ${multiple}.`,
      });
    }
  });

export type RoomAllocationItem = z.infer<typeof RoomAllocationItemSchema>;

export interface RoomTierPricing {
  tier: RoomTier;
  status: "Available" | "On Request";
  publishedBasePkr: number | null;
  commissionDeductedPkr: number;
  trueNetPkr: number | null;
  markupPerPersonPkr: number;
  marginPerPersonPkr: number;
  retailUnitPkr: number | null;
  bedsAndSeatsRequired: number;
  infantTotalPkr: number;
  familyTrueNetTotalPkr: number | null;
  familyRetailTotalPkr: number | null;
}

export type AllRoomTierPricing = Record<RoomTier, RoomTierPricing>;

export interface MixedRoomAllocationLine {
  tier: RoomTier;
  beds: number;
  status: "Available" | "On Request";
  trueNetUnitPkr: number | null;
  retailUnitPkr: number | null;
  lineTrueNetPkr: number | null;
  lineRetailPkr: number | null;
}

export interface MixedRoomPricing {
  status: "Available" | "On Request";
  totalBedsAndSeats: number;
  infants: number;
  infantTotalPkr: number;
  lines: MixedRoomAllocationLine[];
  totalTrueNetPkr: number | null;
  totalRetailPkr: number | null;
  totalMarginPkr: number | null;
}

/**
 * Applies retail markup to a positive base PKR price.
 * Returns null if basePkr is null or <= 0 (CONST-DOM-01: never add markup onto 0 / "On Request").
 */
export function applyRetailMarkup(
  basePkr: number | null | undefined,
  markup: MarkupConfig = { type: "none", value: 0 },
): { retailUnitPkr: number | null; markupPerPersonPkr: number } {
  if (basePkr === null || basePkr === undefined || basePkr <= 0) {
    return { retailUnitPkr: null, markupPerPersonPkr: 0 };
  }
  if (markup.type === "none" || markup.value <= 0) {
    return { retailUnitPkr: Math.round(basePkr), markupPerPersonPkr: 0 };
  }
  if (markup.type === "percent") {
    const added = Math.round((basePkr * markup.value) / 100);
    return {
      retailUnitPkr: Math.round(basePkr) + added,
      markupPerPersonPkr: added,
    };
  }
  const fixed = Math.round(markup.value);
  return {
    retailUnitPkr: Math.round(basePkr) + fixed,
    markupPerPersonPkr: fixed,
  };
}

/**
 * Unified infant retail markup formula (Spec 0064 AC-2 / MCP-02 / MCP-15).
 * - Returns null when netPkr is null/undefined/non-finite/<= 0 (CONST-DOM-01).
 * - When explicit infantMarkupPkr >= 0 is provided, returns net + round(infantMarkupPkr).
 * - When markup is 'none' or <= 0, returns net (+0, no phantom floor).
 * - When positive 'percent' markup is applied: net + Math.max(2500, Math.round(net * pct / 100)).
 * - When positive 'fixed_pkr' markup is applied: net + Math.max(2500, Math.round(flat * 0.25)).
 */
export function computeInfantRetailPricePkr(
  netPkr: number | null | undefined,
  markup: MarkupConfig = { type: "none", value: 0 },
  infantMarkupPkr?: number,
): { retailInfantPkr: number | null; markupPerInfantPkr: number } {
  if (
    netPkr === null ||
    netPkr === undefined ||
    !Number.isFinite(netPkr) ||
    netPkr <= 0
  ) {
    return { retailInfantPkr: null, markupPerInfantPkr: 0 };
  }
  const baseNet = Math.round(netPkr);
  if (
    infantMarkupPkr !== undefined &&
    Number.isFinite(infantMarkupPkr) &&
    infantMarkupPkr >= 0
  ) {
    const bump = Math.round(infantMarkupPkr);
    return {
      retailInfantPkr: baseNet + bump,
      markupPerInfantPkr: bump,
    };
  }
  if (
    markup.type === "none" ||
    !Number.isFinite(markup.value) ||
    markup.value <= 0
  ) {
    return { retailInfantPkr: baseNet, markupPerInfantPkr: 0 };
  }
  const bump =
    markup.type === "percent"
      ? Math.max(
          MIN_INFANT_MARKUP_FLOOR_PKR,
          Math.round((baseNet * markup.value) / 100),
        )
      : Math.max(
          MIN_INFANT_MARKUP_FLOOR_PKR,
          Math.round(markup.value * 0.25),
        );
  return {
    retailInfantPkr: baseNet + bump,
    markupPerInfantPkr: bump,
  };
}

/**
 * Computes True-Net, Retail Unit, Agency Margin, and Haramain Family Totals for a single room tier (Spec 0003 & 0007).
 * Enforces CONST-DOM-01 (0-priced tiers stay "On Request" / null) and CONST-DOM-02 (Adults + Children = beds/seats; Infants = 0 beds/0 seats).
 */
export function computeRoomTierPricing(params: {
  tier: RoomTier;
  rawBasePkr: number | null | undefined;
  tab: PackageTab;
  commissionPerPersonPkr?: number;
  markup?: MarkupConfig;
  pax?: FamilyPax;
  markupBasis?: "true_net" | "published";
}): RoomTierPricing {
  const pax: FamilyPax = params.pax ?? {
    adults: 1,
    children: 0,
    infants: 0,
    infantPricePkr: 0,
  };
  const markup: MarkupConfig = params.markup ?? { type: "none", value: 0 };
  const bedsAndSeatsRequired = pax.adults + pax.children;
  const infantTotalPkr = Math.round(pax.infants * pax.infantPricePkr);

  if (
    params.rawBasePkr === null ||
    params.rawBasePkr === undefined ||
    !Number.isFinite(params.rawBasePkr) ||
    params.rawBasePkr <= 0
  ) {
    return {
      tier: params.tier,
      status: "On Request",
      publishedBasePkr: null,
      commissionDeductedPkr: 0,
      trueNetPkr: null,
      markupPerPersonPkr: 0,
      marginPerPersonPkr: 0,
      retailUnitPkr: null,
      bedsAndSeatsRequired,
      infantTotalPkr,
      familyTrueNetTotalPkr: null,
      familyRetailTotalPkr: null,
    };
  }

  const publishedBasePkr = Math.round(params.rawBasePkr);
  const rawDeduction =
    params.tab === "commission"
      ? Math.max(0, Math.round(params.commissionPerPersonPkr ?? 0))
      : 0;
  const trueNetPkr = publishedBasePkr - rawDeduction;
  if (trueNetPkr <= 0) {
    return {
      tier: params.tier,
      status: "On Request",
      publishedBasePkr,
      commissionDeductedPkr: 0,
      trueNetPkr: null,
      markupPerPersonPkr: 0,
      marginPerPersonPkr: 0,
      retailUnitPkr: null,
      bedsAndSeatsRequired,
      infantTotalPkr,
      familyTrueNetTotalPkr: null,
      familyRetailTotalPkr: null,
    };
  }
  const commissionDeductedPkr = rawDeduction;

  const basisPrice =
    (params.markupBasis ?? "true_net") === "published"
      ? publishedBasePkr
      : trueNetPkr;
  const { retailUnitPkr, markupPerPersonPkr } = applyRetailMarkup(
    basisPrice,
    markup,
  );
  const marginPerPersonPkr =
    retailUnitPkr !== null ? retailUnitPkr - trueNetPkr : 0;

  return {
    tier: params.tier,
    status: "Available",
    publishedBasePkr,
    commissionDeductedPkr,
    trueNetPkr,
    markupPerPersonPkr,
    marginPerPersonPkr,
    retailUnitPkr,
    bedsAndSeatsRequired,
    infantTotalPkr,
    familyTrueNetTotalPkr: trueNetPkr * bedsAndSeatsRequired + infantTotalPkr,
    familyRetailTotalPkr:
      retailUnitPkr !== null
        ? retailUnitPkr * bedsAndSeatsRequired + infantTotalPkr
        : null,
  };
}

export function computeAllRoomTiersPricing(params: {
  basePrices: Partial<Record<RoomTier, number | null>>;
  tab: PackageTab;
  commissionPerPersonPkr?: number;
  markup?: MarkupConfig;
  pax?: FamilyPax;
  markupBasis?: "true_net" | "published";
}): AllRoomTierPricing {
  const out = {} as AllRoomTierPricing;
  for (const tier of ROOM_TIERS) {
    out[tier] = computeRoomTierPricing({
      tier,
      rawBasePkr: params.basePrices[tier] ?? null,
      tab: params.tab,
      commissionPerPersonPkr: params.commissionPerPersonPkr,
      markup: params.markup,
      pax: params.pax,
      markupBasis: params.markupBasis,
    });
  }
  return out;
}

/**
 * Computes combined pricing for split-room families/groups, e.g. 1 Triple (3 beds) + 1 Double (2 beds) + 1 Infant (Spec 0007 AC-5).
 * Returns status="On Request" if any allocated tier is unavailable (CONST-DOM-01).
 */
export function computeMixedRoomAllocationPricing(params: {
  allRoomPricing: AllRoomTierPricing;
  allocations: RoomAllocationItem[];
  infants?: number;
  infantPricePkr?: number;
}): MixedRoomPricing {
  const infants = Math.max(0, Math.round(params.infants ?? 0));
  const infantTotalPkr = Math.round(infants * Math.max(0, params.infantPricePkr ?? 0));
  let totalBedsAndSeats = 0;
  let sumNet = 0;
  let sumRetail = 0;
  let anyOnRequest = false;

  const lines: MixedRoomAllocationLine[] = params.allocations.map((item) => {
    const multiple = ROOM_TIER_MULTIPLES[item.tier];
    if (!Number.isInteger(item.beds) || item.beds <= 0 || item.beds % multiple !== 0) {
      throw new Error(
        `Whole-room multiple required for ${item.tier}: beds (${item.beds}) must be a positive multiple of ${multiple}.`,
      );
    }
    const tierPricing = params.allRoomPricing[item.tier];
    totalBedsAndSeats += item.beds;
    if (
      tierPricing.status === "On Request" ||
      tierPricing.trueNetPkr === null ||
      tierPricing.retailUnitPkr === null
    ) {
      anyOnRequest = true;
      return {
        tier: item.tier,
        beds: item.beds,
        status: "On Request",
        trueNetUnitPkr: null,
        retailUnitPkr: null,
        lineTrueNetPkr: null,
        lineRetailPkr: null,
      };
    }
    const lineTrueNetPkr = tierPricing.trueNetPkr * item.beds;
    const lineRetailPkr = tierPricing.retailUnitPkr * item.beds;
    sumNet += lineTrueNetPkr;
    sumRetail += lineRetailPkr;
    return {
      tier: item.tier,
      beds: item.beds,
      status: "Available",
      trueNetUnitPkr: tierPricing.trueNetPkr,
      retailUnitPkr: tierPricing.retailUnitPkr,
      lineTrueNetPkr,
      lineRetailPkr,
    };
  });

  if (anyOnRequest || params.allocations.length === 0) {
    return {
      status: "On Request",
      totalBedsAndSeats,
      infants,
      infantTotalPkr,
      lines,
      totalTrueNetPkr: null,
      totalRetailPkr: null,
      totalMarginPkr: null,
    };
  }

  const totalTrueNetPkr = sumNet + infantTotalPkr;
  const totalRetailPkr = sumRetail + infantTotalPkr;
  return {
    status: "Available",
    totalBedsAndSeats,
    infants,
    infantTotalPkr,
    lines,
    totalTrueNetPkr,
    totalRetailPkr,
    totalMarginPkr: totalRetailPkr - totalTrueNetPkr,
  };
}
