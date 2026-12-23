#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { LocalCore, shapes, type Core } from "./core.js";
import { logger } from "./logger.js";
import { TaskTracker } from "./patience.js";
import { PLAYBOOK } from "./playbook.js";
import { ensureCoordinator } from "./server.js";

const PATIENCE_MS = Number(process.env.UPSKY_MCP_PATIENCE_MS ?? 45_000);
const tracker = new TaskTracker(PATIENCE_MS);

const local = new LocalCore();
const coordinator = await ensureCoordinator(local);
const core: Core = coordinator.core;

logger.info("upsky-mcp initialized", {
  role: coordinator.role,
  port: coordinator.port,
});

let shuttingDown = false;
const handleShutdown = (signal: NodeJS.Signals): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("upsky-mcp shutting down", { signal, role: coordinator.role });
  void coordinator
    .close()
    .catch((err: unknown) => {
      logger.warn("Error closing UpSky coordinator during shutdown", {
        error: err instanceof Error ? err.message : String(err),
      });
    })
    .finally(() => {
      process.exit(0);
    });
};
process.once("SIGINT", () => handleShutdown("SIGINT"));
process.once("SIGTERM", () => handleShutdown("SIGTERM"));

const server = new McpServer({ name: "upsky-mcp", version: "0.1.0" });

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

async function reply(
  work: Promise<unknown>,
  extra: Record<string, unknown> = {},
): Promise<ToolResult> {
  try {
    const data = await work;
    const body =
      Array.isArray(data) || typeof data !== "object" || data === null
        ? data
        : { ...(data as Record<string, unknown>), ...extra };
    return {
      content: [{ type: "text", text: JSON.stringify(body, null, 2) }],
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("MCP tool error", { error: message });
    return {
      content: [
        { type: "text", text: JSON.stringify({ error: message }, null, 2) },
      ],
      isError: true,
    };
  }
}

server.registerResource(
  "playbook",
  "upsky://playbook",
  {
    title: "UpSky B2B Agent Portal Playbook (Al Ramlah Travels)",
    description:
      "Operational rules, cross-tab True-Net comparison workflow, Haramain family math, and CONST-SEC-01..03 safety invariants.",
    mimeType: "application/json",
  },
  async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: "application/json",
        text: JSON.stringify(PLAYBOOK, null, 2),
      },
    ],
  }),
);

server.registerTool(
  "upsky_status",
  {
    title: "UpSky portal session & coordinator status",
    description:
      "Check the dedicated UpSky Chrome session (signed in, agency name, PHPSESSID readiness, optional ~/.upsky-mcp/.env auto-login availability), coordinator role, and agent playbook. Call this first.",
    inputSchema: shapes.status,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  (args) =>
    reply(tracker.runPatient("upsky_status", core.status(args)), {
      coordinatorRole: coordinator.role,
      playbook: PLAYBOOK,
      ...(tracker.listSummaries().length > 0
        ? { activeTasks: tracker.listSummaries() }
        : {}),
    }),
);

server.registerTool(
  "upsky_wait",
  {
    title: "Wait for slow UpSky tasks",
    description:
      "Wait up to ~40s for a task_id returned by a call that answered still_working: true, returning its status and finished payload.",
    inputSchema: shapes.wait,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  (args) =>
    reply(tracker.waitForTasks(args.task_ids, args.timeout_seconds ?? 40)),
);

server.registerTool(
  "upsky_packages_search",
  {
    title: "Search & rank Full Umrah Packages across Non-Commission & Commission tabs",
    description:
      "Search https://upsky.pk/package2/index.php across both Non-Commission and Commission tabs simultaneously. Supports colloquial aliases ('Saudia', 'Pindi'), multi-room OR ('roomTypes'), return-home deadlines ('returnDateTo'), Makkah/Madinah hotel queries & 'excludeHotelQuery' blacklists, progressive Haram distance bands, 40-Salah nights, daytime/return time windows, VIP min-price floors, agency margin guard, and split-room family allocations.",
    inputSchema: shapes.packagesSearch,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  (args) =>
    reply(tracker.runPatient("upsky_packages_search", core.packagesSearch(args))),
);

server.registerTool(
  "upsky_packages_compare",
  {
    title: "Compare Non-Commission vs Commission Full Umrah Packages side by side",
    description:
      "Compare the best Non-Commission package vs best Commission package apples-to-apples per room tier or split-room allocation and calculate exact True-Net savings.",
    inputSchema: shapes.packagesCompare,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  (args) =>
    reply(
      tracker.runPatient("upsky_packages_compare", core.packagesCompare(args)),
    ),
);

server.registerTool(
  "upsky_package_details",
  {
    title: "Inspect all hotel options and room-tier pricing for one Full Umrah Package",
    description:
      "Return full flight itinerary and every nested Makkah/Madinah hotel option with Sharing/Quint/Quad/Triple/Double pricing and supplier dataWarnings for a packageId (e.g. '683' or 'UPV683').",
    inputSchema: shapes.packageDetails,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  (args) =>
    reply(
      tracker.runPatient("upsky_package_details", core.packageDetails(args)),
    ),
);

server.registerTool(
  "upsky_package_vs_ticket",
  {
    title: "Evaluate Full Umrah Package vs DIY Group Ticket + Implied Land Cost",
    description:
      "Match a Full Umrah Package (e.g. 'UPV648') against UpSky's own Group Air Tickets on the same airline/sector/date to compute the exact implied Visa + Hotels + Transport cost per person and per night (and compare against an optional DIY land estimate).",
    inputSchema: shapes.packageVsTicket,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  (args) =>
    reply(
      tracker.runPatient("upsky_package_vs_ticket", core.packageVsTicket(args)),
    ),
);

server.registerTool(
  "upsky_package_poster",
  {
    title: "Export a Full Umrah Package poster PNG with optional markup & row/column filters",
    description:
      "Safely render https://upsky.pk/package2/poster.php for a packageId with optional markup, template ('classic' | 'royal_gold' | 'modern_dark' | 'clean_minimal'), selective hotel-row filters, and selective room columns ('includeRoomColumns') to ~/upsky-mcp-out/posters/.",
    inputSchema: shapes.packagePoster,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  (args) =>
    reply(tracker.runPatient("upsky_package_poster", core.packagePoster(args))),
);

server.registerTool(
  "upsky_tickets_search",
  {
    title: "Search Group Air Tickets v2 across Umrah, UAE One Way, KSA One Way & All Types",
    description:
      "Search https://upsky.pk/groups-by-filter-new.php by category, tripType ('round_trip' | 'one_way'), origin-anchored sector/aliases, airline, outbound/return dates, tripDaysMin/Max, departure/return time windows, baggage, budget/margin guard, and seats, with automatic nearMisses.",
    inputSchema: shapes.ticketsSearch,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  (args) =>
    reply(tracker.runPatient("upsky_tickets_search", core.ticketsSearch(args))),
);

server.registerTool(
  "upsky_format_quote",
  {
    title: "Format wholesale-redacted Al Ramlah Travels WhatsApp pilgrim quote",
    description:
      "Generate a copy-ready WhatsApp quote for selected package optionKeys and/or ticketGroupIds branded for Al Ramlah Travels. Enforces CONST-SEC-03 (100% strips wholesale trueNetPkr, commissions, AG#/UPV codes, and UpSky supplier branding).",
    inputSchema: shapes.formatQuote,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  (args) =>
    reply(tracker.runPatient("upsky_format_quote", core.formatQuote(args))),
);

server.registerTool(
  "upsky_export_alramlah",
  {
    title: "Export UpSky packages & tickets as Al Ramlah Vendor Sync v2.1 JSON",
    description:
      "Export all or filtered UpSky Full Umrah Packages (optional groupByFlightMatrix, includeIncompleteStays, includeCalculatorCatalog, limit=0 unlimited) and optional Group Air Tickets across all tabs (includeCallNow, ticketLimit=0 unlimited) into al-ramlah-vendor-sync/v2.1 JSON (OD-07 agency-internal use only).",
    inputSchema: shapes.exportAlramlah,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  (args) =>
    reply(
      tracker.runPatient("upsky_export_alramlah", core.exportAlramlah(args)),
    ),
);

server.registerTool(
  "upsky_push_alramlah",
  {
    title: "Push UpSky packages & tickets (v2.1) to Al Ramlah Travels",
    description:
      "Build an al-ramlah-vendor-sync/v2.1 payload (packages[] + tickets[] + optional hotelOptions/calculatorCatalog with trueNetPkr) and POST it with Bearer auth to Al Ramlah Travels (/api/admin/vendor-sync). Enforces URL allowlist (never upsky.pk per CONST-SEC-01) and agency-internal OD-07 contract.",
    inputSchema: shapes.pushAlramlah,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) =>
    reply(tracker.runPatient("upsky_push_alramlah", core.pushAlramlah(args))),
);

await server.connect(new StdioServerTransport());
