import type { RankedPackageOption } from "../domain/ranking.js";
import { formatPktTimestamp } from "../platform.js";

export interface AlRamlahStudioPackageRecord {
  slug: string;
  title: string;
  durationDays: number;
  airline: string;
  sector: string;
  departureDate: string;
  returnDate: string | null;
  seatsAvailable: number;
  flights: {
    outbound: RankedPackageOption["outboundLeg"];
    return: RankedPackageOption["returnLeg"];
  };
  hotels: {
    makkah: {
      name: string;
      distanceFromHaramM: number | null;
      nights: number | null;
      shuttle: boolean;
    };
    madinah: {
      name: string;
      distanceFromNabawiM: number | null;
      nights: number | null;
      shuttle: boolean;
    };
  };
  retailPricingPkr: {
    sharing: number | "On Request";
    quint: number | "On Request";
    quad: number | "On Request";
    triple: number | "On Request";
    double: number | "On Request";
  };
  inclusions: string[];
}

export interface AlRamlahStudioExport {
  schemaVersion: "al-ramlah-studio/v1";
  exportedAtPkt: string;
  agency: "Al Ramlah Travels";
  count: number;
  packages: AlRamlahStudioPackageRecord[];
}

function tierRetailOrOnRequest(
  opt: RankedPackageOption,
  tier: keyof RankedPackageOption["allRoomPricing"],
): number | "On Request" {
  const p = opt.allRoomPricing[tier];
  if (p.status === "On Request" || p.retailUnitPkr === null) {
    return "On Request";
  }
  return p.retailUnitPkr;
}

/**
 * Exports ranked UpSky package options into an `al-ramlah-travels` Studio-compatible JSON payload (Spec 0005 AC-3).
 * Excludes wholesale net, commissions, and UpSky supplier codes by design (CONST-SEC-03).
 */
export function exportForAlRamlahStudio(
  options: RankedPackageOption[],
): AlRamlahStudioExport {
  const packages: AlRamlahStudioPackageRecord[] = options.map((opt, idx) => {
    const cleanAir = opt.airline
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const slug = `umrah-${opt.durationDays}d-${opt.sector.toLowerCase()}-${opt.departureDate}-${cleanAir}-${idx + 1}`;

    return {
      slug,
      title: `${opt.durationDays} Days Umrah Package (${opt.sector})`,
      durationDays: opt.durationDays,
      airline: opt.airline,
      sector: opt.sector,
      departureDate: opt.departureDate,
      returnDate: opt.returnDate,
      seatsAvailable: opt.seatsAvailable,
      flights: {
        outbound: opt.outboundLeg,
        return: opt.returnLeg,
      },
      hotels: {
        makkah: {
          name: opt.makkahHotel,
          distanceFromHaramM: opt.makkahDistanceM,
          nights: opt.makkahNights,
          shuttle: opt.makkahShuttle,
        },
        madinah: {
          name: opt.madinahHotel,
          distanceFromNabawiM: opt.madinahDistanceM,
          nights: opt.madinahNights,
          shuttle: opt.madinahShuttle,
        },
      },
      retailPricingPkr: {
        sharing: tierRetailOrOnRequest(opt, "sharing"),
        quint: tierRetailOrOnRequest(opt, "quint"),
        quad: tierRetailOrOnRequest(opt, "quad"),
        triple: tierRetailOrOnRequest(opt, "triple"),
        double: tierRetailOrOnRequest(opt, "double"),
      },
      inclusions: [
        "Umrah Visa",
        "Return Economy Air Ticket",
        "Makkah & Madinah Hotel Accommodation",
        "Ground Transport",
      ],
    };
  });

  return {
    schemaVersion: "al-ramlah-studio/v1",
    exportedAtPkt: formatPktTimestamp(),
    agency: "Al Ramlah Travels",
    count: packages.length,
    packages,
  };
}
