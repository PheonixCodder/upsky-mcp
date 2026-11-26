import { z } from "zod";
import { canonicalizeAirline } from "./aliases.js";
import {
  FamilyPaxSchema,
  ROOM_TIERS,
  computeAllRoomTiersPricing,
  type RoomTier,
} from "./pricing.js";
import type { UmrahPackageCard } from "../site/packages.js";
import type { GroupTicketRow } from "../site/tickets.js";

export const PackageVsTicketInputSchema = z.object({
  packageId: z
    .string()
    .min(1)
    .describe("Package ID or UPV code (e.g. '648' or 'UPV648') to compare against UpSky Group Tickets."),
  roomType: z
    .enum(ROOM_TIERS)
    .default("quad")
    .describe("Room tier used to evaluate per-person implied land cost."),
  commissionPerPersonPkr: z
    .number()
    .min(0)
    .default(0)
    .describe("Optional per-person commission deducted if the package is on the Commission tab."),
  diyLandEstimatePerPersonPkr: z
    .number()
    .min(0)
    .optional()
    .describe(
      "Optional agency estimate (PKR/person) for arranging your own Visa + Hotel + Transport separately, to compute exact DIY vs Full-Package savings.",
    ),
  pax: FamilyPaxSchema.default({
    adults: 2,
    children: 0,
    infants: 0,
    infantPricePkr: 0,
  }),
  refresh: z.boolean().default(false),
});

export type PackageVsTicketInput = z.input<typeof PackageVsTicketInputSchema>;

export interface HotelLandCostBreakdown {
  optionKey: string;
  hotelOptionId: string;
  makkahHotel: string;
  makkahDistanceM: number | null;
  makkahNights: number | null;
  madinahHotel: string;
  madinahDistanceM: number | null;
  madinahNights: number | null;
  totalHotelNights: number | null;
  roomType: RoomTier;
  packageTrueNetPkr: number | null;
  ticketAdultFarePkr: number;
  impliedLandCostPerPersonPkr: number | null;
  impliedPerNightLandPkr: number | null;
  diyTotalPerPersonPkr?: number;
  cheaperPath?: "full_package" | "diy_ticket_plus_land" | "tie";
  savingsPerPersonPkr?: number;
  familySavingsPkr?: number;
}

export interface PackageVsTicketEvaluation {
  packageCode: string;
  packageId: string;
  tab: "non_commission" | "commission";
  airline: string;
  sector: string;
  departureDate: string;
  returnDate: string | null;
  durationDays: number;
  matchedTicket: {
    groupId: string;
    outboundDate: string;
    returnDate: string | null;
    exactDateMatch: boolean;
    dateDeltaDays: number;
    outboundFlight: string;
    returnFlight: string | null;
    adultFarePkr: number;
    childFarePkr: number;
    infantFarePkr: number;
    seatsAvailable: number;
  } | null;
  summary: string;
  hotelBreakdowns: HotelLandCostBreakdown[];
}

function dateDiffDays(a: string, b: string): number {
  const msA = Date.parse(`${a}T00:00:00Z`);
  const msB = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(msA) || !Number.isFinite(msB)) return 999;
  return Math.round(Math.abs(msA - msB) / 86_400_000);
}

/**
 * Matches a Full Umrah Package against the closest same-airline, same-sector Group Ticket
 * on `groups-by-filter-new.php` and calculates implied Visa + Hotel + Transport land cost (Spec 0009 AC-6).
 */
export function evaluatePackageVsTicketLandCost(params: {
  pkg: UmrahPackageCard;
  tickets: GroupTicketRow[];
  roomType: RoomTier;
  commissionPerPersonPkr?: number;
  diyLandEstimatePerPersonPkr?: number;
  bedsCount: number;
}): PackageVsTicketEvaluation {
  const pkgAirline = canonicalizeAirline(params.pkg.airline);
  const pkgSector = params.pkg.sector.toUpperCase();

  const sameRouteTickets = params.tickets
    .filter(
      (t) =>
        t.currency === "PKR" &&
        t.bookingStatus === "bookable" &&
        canonicalizeAirline(t.airline) === pkgAirline &&
        t.sector.toUpperCase() === pkgSector,
    )
    .map((t) => ({
      ticket: t,
      deltaDays: dateDiffDays(params.pkg.departureDate, t.outboundDate),
    }))
    .filter((x) => x.deltaDays <= 5)
    .sort((a, b) => {
      if (a.deltaDays !== b.deltaDays) return a.deltaDays - b.deltaDays;
      return a.ticket.adultFarePkr - b.ticket.adultFarePkr;
    });

  const bestMatch = sameRouteTickets[0] ?? null;

  if (!bestMatch) {
    return {
      packageCode: params.pkg.packageCode,
      packageId: params.pkg.packageId,
      tab: params.pkg.tab,
      airline: params.pkg.airline,
      sector: params.pkg.sector,
      departureDate: params.pkg.departureDate,
      returnDate: params.pkg.returnDate,
      durationDays: params.pkg.durationDays,
      matchedTicket: null,
      summary: `No matching ${params.pkg.airline} (${params.pkg.sector}) Group Ticket within ±5 days of ${params.pkg.departureDate} was found on groups-by-filter-new.php.`,
      hotelBreakdowns: [],
    };
  }

  const t = bestMatch.ticket;
  const breakdowns: HotelLandCostBreakdown[] = params.pkg.hotelOptions
    .filter((opt) => opt.isCompleteDualHaramStay)
    .map((opt) => {
      const pricing = computeAllRoomTiersPricing({
        basePrices: opt.basePricesPkr,
        tab: params.pkg.tab,
        commissionPerPersonPkr: params.commissionPerPersonPkr ?? 0,
      })[params.roomType];

      const pkgNet = pricing.trueNetPkr;
      const impliedLand =
        pkgNet !== null ? pkgNet - t.adultFarePkr : null;
      const impliedPerNight =
        impliedLand !== null &&
        opt.totalHotelNights !== null &&
        opt.totalHotelNights > 0
          ? Math.round(impliedLand / opt.totalHotelNights)
          : null;

      let diyExtras: Pick<
        HotelLandCostBreakdown,
        | "diyTotalPerPersonPkr"
        | "cheaperPath"
        | "savingsPerPersonPkr"
        | "familySavingsPkr"
      > = {};

      if (
        params.diyLandEstimatePerPersonPkr !== undefined &&
        pkgNet !== null
      ) {
        const diyTotal = Math.round(
          t.adultFarePkr + params.diyLandEstimatePerPersonPkr,
        );
        const diff = Math.abs(pkgNet - diyTotal);
        const cheaperPath =
          pkgNet < diyTotal
            ? ("full_package" as const)
            : diyTotal < pkgNet
              ? ("diy_ticket_plus_land" as const)
              : ("tie" as const);
        diyExtras = {
          diyTotalPerPersonPkr: diyTotal,
          cheaperPath,
          savingsPerPersonPkr: diff,
          familySavingsPkr: diff * params.bedsCount,
        };
      }

      return {
        optionKey: `${params.pkg.packageId}:${opt.hotelOptionId}`,
        hotelOptionId: opt.hotelOptionId,
        makkahHotel: opt.makkahHotel,
        makkahDistanceM: opt.makkahDistanceM,
        makkahNights: opt.makkahNights,
        madinahHotel: opt.madinahHotel,
        madinahDistanceM: opt.madinahDistanceM,
        madinahNights: opt.madinahNights,
        totalHotelNights: opt.totalHotelNights,
        roomType: params.roomType,
        packageTrueNetPkr: pkgNet,
        ticketAdultFarePkr: t.adultFarePkr,
        impliedLandCostPerPersonPkr: impliedLand,
        impliedPerNightLandPkr: impliedPerNight,
        ...diyExtras,
      };
    });

  const firstAvail = breakdowns.find(
    (b) => b.impliedLandCostPerPersonPkr !== null,
  );
  const matchTag = bestMatch.deltaDays === 0
    ? `exact-date ticket (${t.outboundDate})`
    : `nearest ticket (${t.outboundDate}, ±${bestMatch.deltaDays}d)`;
  const summary = firstAvail
    ? `${params.pkg.packageCode} (${params.roomType} True-Net PKR ${firstAvail.packageTrueNetPkr?.toLocaleString()}) minus ${matchTag} adult fare PKR ${t.adultFarePkr.toLocaleString()} = PKR ${firstAvail.impliedLandCostPerPersonPkr?.toLocaleString()}/person implied Visa+Hotels+Transport (${firstAvail.impliedPerNightLandPkr ? `~PKR ${firstAvail.impliedPerNightLandPkr.toLocaleString()}/night` : "n/a"}).`
    : `Matched ${matchTag} at PKR ${t.adultFarePkr.toLocaleString()}, but ${params.roomType} is On Request on all complete hotel rows.`;

  return {
    packageCode: params.pkg.packageCode,
    packageId: params.pkg.packageId,
    tab: params.pkg.tab,
    airline: params.pkg.airline,
    sector: params.pkg.sector,
    departureDate: params.pkg.departureDate,
    returnDate: params.pkg.returnDate,
    durationDays: params.pkg.durationDays,
    matchedTicket: {
      groupId: t.groupId,
      outboundDate: t.outboundDate,
      returnDate: t.returnDate,
      exactDateMatch: bestMatch.deltaDays === 0,
      dateDeltaDays: bestMatch.deltaDays,
      outboundFlight: t.outboundFlight,
      returnFlight: t.returnFlight,
      adultFarePkr: t.adultFarePkr,
      childFarePkr: t.childFarePkr,
      infantFarePkr: t.infantFarePkr,
      seatsAvailable: t.seatsAvailable,
    },
    summary,
    hotelBreakdowns: breakdowns,
  };
}
