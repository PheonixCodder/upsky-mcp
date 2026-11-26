import { ROOM_TIERS, type RoomTier } from "../domain/pricing.js";
import type { RankedPackageOption } from "../domain/ranking.js";
import type { PricedGroupTicket } from "../site/tickets.js";

export const AL_RAMLAH_BRAND = {
  name: "Al Ramlah Travels (سفريات الرملة)",
  address: "Office No. 38, Street 1, Sector C, Askari 10, Lahore Cantt",
  phone: "+92 327 4029701",
} as const;

const TIER_LABELS: Record<RoomTier, string> = {
  sharing: "Sharing",
  quint: "Quint",
  quad: "Quad",
  triple: "Triple",
  double: "Double",
};

function formatPkr(amount: number | null): string {
  if (amount === null || !Number.isFinite(amount) || amount <= 0) {
    return "On Request";
  }
  return `PKR ${Math.round(amount).toLocaleString("en-US")}`;
}

function sanitizeSupplierText(raw: string): string {
  return raw
    .replace(/\bupsky(?:\s+group\s+of\s+travels)?\b/gi, "")
    .replace(/\(?\s*AG#\s*\d+\s*\)?/gi, "")
    .replace(/\bUPV\d+\b/gi, "")
    .replace(/\bPNR\s*[:#-]?\s*[A-Z0-9]{5,8}\b/gi, "")
    .replace(/\(\s*(?:via\s*)?\)/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function titleCaseAirline(raw: string): string {
  return sanitizeSupplierText(raw)
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

/**
 * Post-generation constitutional redaction check (CONST-SEC-03).
 * Throws if any supplier identifier, AG#/UPV code, or commission label survived formatting.
 */
export function assertZeroSupplierLeakage(text: string): void {
  const forbiddenPatterns: Array<{ label: string; re: RegExp }> = [
    { label: "UpSky brand", re: /\bupsky\b/i },
    { label: "AG# supplier code", re: /\bAG#\s*\d+/i },
    { label: "UPV package code", re: /\bUPV\d+\b/i },
    {
      label: "commission disclosure",
      re: /\b(?:non[- ]?commission|commission\s*[:=])/i,
    },
    { label: "trueNetPkr field", re: /\btrueNet(?:Pkr)?\b/i },
  ];

  for (const check of forbiddenPatterns) {
    if (check.re.test(text)) {
      throw new Error(
        `CONST-SEC-03 redaction violation: output contained forbidden ${check.label}.`,
      );
    }
  }
}

export interface WhatsappQuoteInput {
  customerName?: string;
  packages?: RankedPackageOption[];
  tickets?: PricedGroupTicket[];
  showAllRoomTiers?: boolean;
  customNote?: string;
}

/**
 * Generates a copy-ready, pilgrim-safe WhatsApp quote for Al Ramlah Travels (Spec 0005 & 0007).
 * Strips 100% of wholesale trueNetPkr, commissions, AG#/UPV codes, and UpSky supplier branding (CONST-SEC-03).
 */
export function formatAlRamlahWhatsappQuote(input: WhatsappQuoteInput): string {
  const pkgs = input.packages ?? [];
  const tix = input.tickets ?? [];
  const showAllTiers = input.showAllRoomTiers ?? true;

  const lines: string[] = [];
  lines.push(`*${AL_RAMLAH_BRAND.name}*`);
  if (input.customerName?.trim()) {
    lines.push(
      `Assalamu Alaikum *${sanitizeSupplierText(input.customerName.trim())}*,`,
    );
  } else {
    lines.push("Assalamu Alaikum,");
  }
  lines.push("Please find your tailored travel options below:");
  lines.push("");

  pkgs.forEach((pkg, idx) => {
    const optionHeader =
      pkgs.length > 1
        ? `*Option ${idx + 1}: ${pkg.durationDays} Days Umrah Package*`
        : `*${pkg.durationDays} Days Umrah Package*`;
    lines.push(optionHeader);
    lines.push(
      `✈️ *Airline & Route:* ${titleCaseAirline(pkg.airline)} (${pkg.sector})`,
    );

    if (pkg.outboundLeg) {
      const bag = pkg.outboundLeg.baggageKg
        ? ` · ${pkg.outboundLeg.baggageKg} KG`
        : "";
      lines.push(
        `🛫 *Outbound:* ${pkg.outboundLeg.departureDateLabel} (${pkg.outboundLeg.departureTime}) · ${sanitizeSupplierText(pkg.outboundLeg.flightNumber)}${bag}`,
      );
    } else {
      lines.push(`🛫 *Departure:* ${pkg.departureDate}`);
    }

    if (pkg.returnLeg) {
      const bag = pkg.returnLeg.baggageKg
        ? ` · ${pkg.returnLeg.baggageKg} KG`
        : "";
      lines.push(
        `🛬 *Return:* ${pkg.returnLeg.departureDateLabel} (${pkg.returnLeg.departureTime}) · ${sanitizeSupplierText(pkg.returnLeg.flightNumber)}${bag}`,
      );
    }

    const makkahDist =
      pkg.makkahDistanceM !== null ? `${pkg.makkahDistanceM}m from Haram` : "";
    const makkahNights =
      pkg.makkahNights !== null ? `${pkg.makkahNights} Nights` : "";
    const makkahMeta = [makkahDist, makkahNights].filter(Boolean).join(" · ");
    lines.push(
      `🕋 *Makkah Hotel:* ${sanitizeSupplierText(pkg.makkahHotel)}${makkahMeta ? ` (${makkahMeta})` : ""}`,
    );

    const madinahDist =
      pkg.madinahDistanceM !== null
        ? `${pkg.madinahDistanceM}m from Masjid an-Nabawi`
        : "";
    const madinahNights =
      pkg.madinahNights !== null ? `${pkg.madinahNights} Nights` : "";
    const madinahMeta = [madinahDist, madinahNights].filter(Boolean).join(" · ");
    lines.push(
      `🕌 *Madinah Hotel:* ${sanitizeSupplierText(pkg.madinahHotel)}${madinahMeta ? ` (${madinahMeta})` : ""}`,
    );

    if (showAllTiers) {
      lines.push("*Per Person Package Rates:*");
      for (const tier of ["sharing", "quad", "triple", "double"] as const) {
        const tierInfo = pkg.allRoomPricing[tier];
        const val =
          tierInfo.status === "On Request"
            ? "On Request"
            : formatPkr(tierInfo.retailUnitPkr);
        lines.push(`• ${TIER_LABELS[tier]}: *${val}*`);
      }
      if (pkg.allRoomPricing.quint.status === "Available") {
        lines.push(
          `• ${TIER_LABELS.quint}: *${formatPkr(pkg.allRoomPricing.quint.retailUnitPkr)}*`,
        );
      }
    } else {
      const sel = pkg.selectedPricing;
      const val =
        sel.status === "On Request" ? "On Request" : formatPkr(sel.retailUnitPkr);
      lines.push(
        `💰 *${TIER_LABELS[pkg.selectedRoomType]} Rate (Per Person):* ${val}`,
      );
    }

    if (
      pkg.mixedRoomPricing &&
      pkg.mixedRoomPricing.status === "Available" &&
      pkg.mixedRoomPricing.totalRetailPkr !== null
    ) {
      const splitDesc = pkg.mixedRoomPricing.lines
        .map(
          (l) =>
            `${l.beds}× ${TIER_LABELS[l.tier]} (${formatPkr(l.retailUnitPkr)}/pax)`,
        )
        .join(" + ");
      const infantSuffix =
        pkg.mixedRoomPricing.infantTotalPkr > 0
          ? ` + Infant (${formatPkr(pkg.mixedRoomPricing.infantTotalPkr)})`
          : "";
      lines.push(
        `👨‍👩‍👧‍👦 *Split-Room Total (${splitDesc}${infantSuffix}):* *${formatPkr(pkg.mixedRoomPricing.totalRetailPkr)}*`,
      );
    } else {
      const sel = pkg.selectedPricing;
      if (
        sel.status === "Available" &&
        sel.familyRetailTotalPkr !== null &&
        (sel.bedsAndSeatsRequired > 1 || sel.infantTotalPkr > 0)
      ) {
        const infantSuffix =
          sel.infantTotalPkr > 0
            ? ` + Infant (${formatPkr(sel.infantTotalPkr)})`
            : "";
        lines.push(
          `👨‍👩‍👧‍👦 *Total (${TIER_LABELS[pkg.selectedRoomType]} · ${sel.bedsAndSeatsRequired} Beds/Seats${infantSuffix}):* *${formatPkr(sel.familyRetailTotalPkr)}*`,
        );
      }
    }

    lines.push(
      "✅ *Includes:* Umrah Visa, Return Air Ticket, Hotel Accommodation & Transport",
    );
    lines.push("");
  });

  tix.forEach((ticket, idx) => {
    const header =
      tix.length > 1
        ? `*Flight Option ${idx + 1}: ${titleCaseAirline(ticket.airline)} (${ticket.sector})*`
        : `*Flight Option: ${titleCaseAirline(ticket.airline)} (${ticket.sector})*`;
    lines.push(header);
    const outBag = ticket.outboundBaggageKg
      ? ` · ${ticket.outboundBaggageKg} KG`
      : "";
    lines.push(
      `🛫 *Outbound:* ${ticket.outboundDate} · ${sanitizeSupplierText(ticket.outboundFlight)} (${ticket.outboundTime})${outBag}`,
    );
    if (ticket.isRoundTrip && ticket.returnDate) {
      const retBag = ticket.returnBaggageKg
        ? ` · ${ticket.returnBaggageKg} KG`
        : "";
      lines.push(
        `🛬 *Return:* ${ticket.returnDate} · ${sanitizeSupplierText(ticket.returnFlight ?? "")} (${ticket.returnTime ?? ""})${retBag}`,
      );
    }
    lines.push(`🍽️ *In-Flight Meal:* ${ticket.mealIncluded ? "Included" : "No"}`);
    lines.push(`💵 *Adult Fare:* *${formatPkr(ticket.adultRetailPkr)}*`);
    if (ticket.childRetailPkr !== ticket.adultRetailPkr) {
      lines.push(`💵 *Child Fare:* *${formatPkr(ticket.childRetailPkr)}*`);
    }
    if (ticket.infantRetailPkr > 0) {
      lines.push(`👶 *Infant Fare:* *${formatPkr(ticket.infantRetailPkr)}*`);
    }
    if (
      ticket.seatsRequired > 1 ||
      ticket.familyRetailTotalPkr !== ticket.adultRetailPkr
    ) {
      lines.push(
        `👨‍👩‍👧‍👦 *Total Family Fare:* *${formatPkr(ticket.familyRetailTotalPkr)}*`,
      );
    }
    lines.push("");
  });

  if (input.customNote?.trim()) {
    lines.push(`📝 ${sanitizeSupplierText(input.customNote.trim())}`);
    lines.push("");
  }

  lines.push(`📍 ${AL_RAMLAH_BRAND.address}`);
  lines.push(`📞 WhatsApp / Call: ${AL_RAMLAH_BRAND.phone}`);
  lines.push("_Rates and seats are subject to availability at confirmation._");

  const output = lines.join("\n");
  assertZeroSupplierLeakage(output);
  return output;
}

export { ROOM_TIERS };
