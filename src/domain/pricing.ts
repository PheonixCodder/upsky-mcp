import { z } from "zod";

export const ROOM_TIERS = ["sharing", "quint", "quad", "triple", "double"] as const;
export type RoomTier = (typeof ROOM_TIERS)[number];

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

export const RoomAllocationItemSchema = z.object({
  tier: z.enum(ROOM_TIERS),
  beds: z
    .number()
    .int()
    .min(1)
    .max(50)
    .describe("Number of bed-occupying pilgrims (adults + children) assigned to this room tier."),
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
