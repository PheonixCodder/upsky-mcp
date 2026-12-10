import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { getUpskyPage, withBrowserPageLock } from "../chrome.js";
import {
  MarkupSchema,
  ROOM_TIERS,
  type MarkupConfig,
} from "../domain/pricing.js";
import { OUTPUT_ROOT, formatPktTimestamp } from "../platform.js";
import { assertUpskyCircuitClosed } from "./pacing.js";
import { SELECTORS } from "./selectors.js";
import { gotoAuthenticatedPortalUrl } from "./session.js";

export const POSTER_TEMPLATES = [
  "classic",
  "royal_gold",
  "modern_dark",
  "clean_minimal",
] as const;

export type PosterTemplate = (typeof POSTER_TEMPLATES)[number];

const TEMPLATE_BUTTON_LABELS: Record<PosterTemplate, string> = {
  classic: "Classic",
  royal_gold: "Royal Gold",
  modern_dark: "Modern Dark",
  clean_minimal: "Clean Minimal",
};

export const PackagePosterInputSchema = z.object({
  packageId: z
    .string()
    .min(1)
    .describe("Numeric package ID (e.g. '658') or UPV code (e.g. 'UPV658')."),
  markup: MarkupSchema.default({ type: "none", value: 0 }),
  template: z
    .enum(POSTER_TEMPLATES)
    .default("classic")
    .describe("Poster visual theme on poster.php: 'classic', 'royal_gold', 'modern_dark', or 'clean_minimal'."),
  includeRowIndices: z
    .array(z.number().int().positive())
    .optional()
    .describe(
      "Optional 1-based hotel row numbers on poster.php to keep visible (e.g. [2, 3] on UPV658 to hide Row 1).",
    ),
  maxDistanceM: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Optional maximum Haram walking distance (meters) for poster hotel rows; hides any row exceeding maxDistanceM.",
    ),
  hotelQuery: z
    .string()
    .optional()
    .describe(
      "Optional case-insensitive hotel substring; hides poster hotel rows that do not match.",
    ),
  includeRoomColumns: z
    .array(z.enum(ROOM_TIERS))
    .optional()
    .describe(
      "Optional subset of room columns to display on the poster (e.g. ['quad', 'double'] to hide Sharing & Triple).",
    ),
});

export interface PosterExportResult {
  packageId: string;
  template: PosterTemplate;
  markupApplied: MarkupConfig;
  totalHotelRows: number;
  visibleHotelRows: number;
  visibleRoomColumns: string[];
  filePath: string;
  sizeBytes: number;
  exportedAtPkt: string;
}

export function normalizeNumericPackageId(raw: string): string {
  const digits = raw.trim().replace(/^UPV/i, "").match(/^\d+/)?.[0];
  if (!digits) {
    throw new Error(
      `Invalid packageId "${raw}". Pass a numeric ID like "683" or package code like "UPV683".`,
    );
  }
  return digits;
}

/**
 * Renders the non-destructive UpSky package poster (`poster.php`) to a local PNG (Spec 0005, 0007, 0008 AC-6).
 * Supports selective hotel-row AND room-column visibility filtering inside `withBrowserPageLock` (CONST-SEC-01).
 */
export async function exportPackagePoster(
  rawInput: z.input<typeof PackagePosterInputSchema>,
): Promise<PosterExportResult> {
  const parsed = PackagePosterInputSchema.parse(rawInput);
  const numericId = normalizeNumericPackageId(parsed.packageId);

  return withBrowserPageLock(async () => {
    assertUpskyCircuitClosed();
    const page = await getUpskyPage();

    const mt = parsed.markup.type === "percent" ? "percent" : "fixed";
    const mv =
      parsed.markup.type === "none" ? 0 : Math.round(parsed.markup.value);
    const query = new URLSearchParams({
      id: numericId,
      mt,
      mv: String(mv),
    });

    await gotoAuthenticatedPortalUrl(
      page,
      `${SELECTORS.urls.packagePosterBase}?${query.toString()}`,
      "domcontentloaded",
    );

    const posterLocator = page.locator("#poster").first();
    await posterLocator.waitFor({ state: "visible", timeout: 15_000 });

    if (parsed.template !== "classic") {
      const label = TEMPLATE_BUTTON_LABELS[parsed.template];
      const tplBtn = page.locator(`button.tpl:has-text("${label}")`).first();
      if (await tplBtn.isVisible().catch(() => false)) {
        await tplBtn.click({ timeout: 5_000 }).catch(() => undefined);
      }
    }

    const filterOutcome = await page.evaluate(
      (filterCfg) => {
        // 0. Clean UpSky's duplicated "Hotel + Hotel n" PHP bug & enforce CONST-DOM-01 ("On Request" on data-base="0")
        document
          .querySelectorAll<HTMLElement>("#ptable .hotel-name")
          .forEach((el) => {
            const raw = (el.textContent ?? "").replace(/\s+/g, " ").trim();
            const parts = raw.split(/\s*\+\s*/);
            const cleaned =
              parts.length === 2 &&
              parts[0]!.replace(/\s+n$/i, "").toLowerCase() ===
                parts[1]!.replace(/\s+n$/i, "").toLowerCase()
                ? parts[0]!.replace(/\s+n$/i, "").trim()
                : raw.replace(/\s+n$/i, "").trim();
            el.textContent = cleaned;
          });

        document
          .querySelectorAll<HTMLElement>("#ptable td.p[data-base]")
          .forEach((td) => {
            const baseVal = Number.parseInt(
              (td.dataset.base ?? "0").replace(/,/g, ""),
              10,
            );
            if (!Number.isFinite(baseVal) || baseVal <= 0) {
              td.textContent = "On Request";
            }
          });

        // 1. Optional room-column visibility filter (always keep Makkah "mk" & Madinah "md" columns visible!)
        if (filterCfg.includeRoomColumns && filterCfg.includeRoomColumns.length > 0) {
          const allowedCols = new Set<string>(["mk", "md", "makkah", "madinah"]);
          for (const t of filterCfg.includeRoomColumns) {
            allowedCols.add(t.toLowerCase());
            if (t === "sharing") allowedCols.add("shared");
          }
          const colToggles = Array.from(
            document.querySelectorAll<HTMLInputElement>("input[data-col-toggle]"),
          );
          for (const cb of colToggles) {
            const colKey = (cb.dataset.colToggle ?? "").trim().toLowerCase();
            if (!colKey) continue;
            const shouldShow = allowedCols.has(colKey);
            if (cb.checked !== shouldShow) {
              cb.click();
            }
          }
        }

        const visibleHeaders = Array.from(
          document.querySelectorAll<HTMLElement>("#ptable thead th"),
        )
          .filter(
            (th) =>
              !th.classList.contains("hide") && th.style.display !== "none",
          )
          .map((th) => (th.textContent ?? "").replace(/\s+/g, " ").trim())
          .filter(Boolean);

        // 2. Selective hotel-row visibility filter (Spec 0007 AC-6)
        const trs = Array.from(
          document.querySelectorAll<HTMLTableRowElement>("#ptable tbody tr"),
        );
        const totalHotelRows = trs.length;
        if (
          totalHotelRows === 0 ||
          (!filterCfg.includeRowIndices &&
            filterCfg.maxDistanceM === null &&
            !filterCfg.hotelQuery)
        ) {
          return {
            totalHotelRows,
            visibleHotelRows: totalHotelRows,
            visibleRoomColumns: visibleHeaders,
          };
        }

        const allowedSet = filterCfg.includeRowIndices
          ? new Set(filterCfg.includeRowIndices)
          : null;
        const q = filterCfg.hotelQuery
          ? filterCfg.hotelQuery.toLowerCase()
          : null;

        const checkboxes = Array.from(
          document.querySelectorAll<HTMLInputElement>(
            "#rowList .rl input[type='checkbox']",
          ),
        );

        let visibleCount = 0;
        trs.forEach((tr, idx) => {
          const oneBased = idx + 1;
          const rowText = `${tr.dataset.label ?? ""} ${tr.textContent ?? ""}`.replace(
            /\s+/g,
            " ",
          );

          let keep = true;
          if (allowedSet && !allowedSet.has(oneBased)) {
            keep = false;
          }
          if (keep && filterCfg.maxDistanceM !== null) {
            const mDistances = Array.from(
              rowText.matchAll(/(\d+(?:,\d{3})*)\s*m(?:eters?|trs?)?\b/gi),
            ).map((m) =>
              Number.parseInt((m[1] ?? "0").replace(/,/g, ""), 10),
            );
            const kmDistances = Array.from(
              rowText.matchAll(
                /(\d+(?:,\d{3})*(?:\.\d+)?)\s*km\b/gi,
              ),
            ).map((m) =>
              Math.round(
                Number.parseFloat((m[1] ?? "0").replace(/,/g, "")) * 1_000,
              ),
            );
            const distMatches = [...mDistances, ...kmDistances].filter(
              (d) => Number.isFinite(d) && d > 0,
            );
            if (
              distMatches.length > 0 &&
              Math.max(...distMatches) > filterCfg.maxDistanceM
            ) {
              keep = false;
            }
            if (
              /\bshuttle\b/i.test(rowText) &&
              filterCfg.maxDistanceM <= 1_000
            ) {
              keep = false;
            }
          }
          if (keep && q && !rowText.toLowerCase().includes(q)) {
            keep = false;
          }

          if (keep) {
            visibleCount++;
          }
          const cb = checkboxes[idx];
          if (cb && cb.checked !== keep) {
            cb.click();
          } else {
            tr.style.display = keep ? "" : "none";
          }
        });

        let serial = 0;
        trs.forEach((tr) => {
          if (tr.style.display === "none") return;
          serial++;
          const numEl = tr.querySelector(".num");
          if (numEl) numEl.textContent = String(serial);
        });

        return {
          totalHotelRows,
          visibleHotelRows: visibleCount,
          visibleRoomColumns: visibleHeaders,
        };
      },
      {
        includeRowIndices: parsed.includeRowIndices ?? null,
        maxDistanceM: parsed.maxDistanceM ?? null,
        hotelQuery: parsed.hotelQuery ?? null,
        includeRoomColumns: parsed.includeRoomColumns ?? null,
      },
    );

    if (
      filterOutcome.totalHotelRows > 0 &&
      filterOutcome.visibleHotelRows === 0
    ) {
      throw new Error(
        `Poster row filter matched 0 of ${filterOutcome.totalHotelRows} hotel rows on package ${numericId}. Relax maxDistanceM, includeRowIndices, or hotelQuery.`,
      );
    }

    await page
      .evaluate(async () => {
        const imgs = Array.from(document.querySelectorAll("#poster img"));
        await Promise.all(
          imgs.map((img) =>
            (img as HTMLImageElement).complete
              ? Promise.resolve()
              : new Promise<void>((res) => {
                  img.addEventListener("load", () => res(), { once: true });
                  img.addEventListener("error", () => res(), { once: true });
                  setTimeout(res, 2_500);
                }),
          ),
        );
      })
      .catch(() => undefined);

    const outDir = join(OUTPUT_ROOT, "posters");
    mkdirSync(outDir, { recursive: true });
    const filePath = join(
      outDir,
      `upsky-pkg-${numericId}-${parsed.template}-${Date.now()}.png`,
    );

    await posterLocator.screenshot({ path: filePath, type: "png" });
    const sizeBytes = statSync(filePath).size;

    return {
      packageId: numericId,
      template: parsed.template,
      markupApplied: parsed.markup,
      totalHotelRows: filterOutcome.totalHotelRows,
      visibleHotelRows: filterOutcome.visibleHotelRows,
      visibleRoomColumns: filterOutcome.visibleRoomColumns,
      filePath,
      sizeBytes,
      exportedAtPkt: formatPktTimestamp(),
    };
  });
}
