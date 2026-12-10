#!/usr/bin/env node
/**
 * Read-Only Empirical UpSky Portal Inspector (`npm run discover` — Spec 0002, OD-01, CONST-SEC-01).
 * Captures sanitized HTML & JSON/XHR structural fixtures from:
 *   1. https://upsky.pk/index.php
 *   2. https://upsky.pk/package2/index.php (Non-Commission + Commission + expanded SHOW DETAILS)
 *   3. https://upsky.pk/groups-by-filter-new.php (Umrah default + category tabs)
 * Never clicks "Book Now" or "Make TopUp".
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadAutoLoginCredentials } from "./auth-vault.js";
import { getUpskyPage } from "./chrome.js";
import { formatPktTimestamp } from "./platform.js";
import { SELECTORS } from "./site/selectors.js";
import { assertUpskyCircuitClosed } from "./site/pacing.js";
import {
  ensureAuthenticated,
  gotoAuthenticatedPortalUrl,
  scrubSensitiveHtml,
} from "./site/session.js";

const RAW_DIR = resolve(process.cwd(), "tests", "fixtures", "upsky", "raw");

const creds = loadAutoLoginCredentials();
const extraSecrets = creds
  ? [creds.agentCode, creds.email, creds.password]
  : [];

assertUpskyCircuitClosed();
const page = await getUpskyPage();
const session = await ensureAuthenticated(page);

if (!session.signedIn) {
  process.stderr.write(
    `[discover] UpSky Chrome window is not signed in yet.\n${session.hint ?? ""}\n`,
  );
  process.exit(1);
}

mkdirSync(RAW_DIR, { recursive: true });

// 1. Dashboard (index.php)
await gotoAuthenticatedPortalUrl(page, SELECTORS.urls.dashboard, "domcontentloaded");
await page.waitForTimeout(800);
writeFileSync(
  resolve(RAW_DIR, "dashboard.html"),
  scrubSensitiveHtml(await page.content(), extraSecrets),
  "utf8",
);

// 2. Full Umrah Packages (package2/index.php — renders both comtype=0 and comtype=1 in DOM)
await gotoAuthenticatedPortalUrl(
  page,
  SELECTORS.urls.fullUmrahPackages,
  "domcontentloaded",
);
await page
  .locator(SELECTORS.packagesPage.packageCard)
  .first()
  .waitFor({ state: "attached", timeout: 20_000 })
  .catch(() => undefined);

const pkgCounts = await page.evaluate(() => {
  const cards = Array.from(document.querySelectorAll(".pkg.api-flight-card"));
  return {
    total: cards.length,
    nonCommission: cards.filter((c) => c.getAttribute("data-comtype") === "0").length,
    commission: cards.filter((c) => c.getAttribute("data-comtype") === "1").length,
  };
});

writeFileSync(
  resolve(RAW_DIR, "packages.html"),
  scrubSensitiveHtml(await page.content(), extraSecrets),
  "utf8",
);

// 3. Group Air Tickets v2 (Umrah category)
await gotoAuthenticatedPortalUrl(
  page,
  SELECTORS.urls.ticketCategories.umrah,
  "domcontentloaded",
);
await page
  .locator(SELECTORS.ticketsPage.singleGroupRow)
  .first()
  .waitFor({ state: "attached", timeout: 20_000 })
  .catch(() => undefined);

const ticketCounts = await page.evaluate(() => ({
  containers: document.querySelectorAll(".groups-container").length,
  rows: document.querySelectorAll("tr.single-group").length,
}));

writeFileSync(
  resolve(RAW_DIR, "tickets-umrah.html"),
  scrubSensitiveHtml(await page.content(), extraSecrets),
  "utf8",
);

const summary = {
  capturedAtPkt: formatPktTimestamp(),
  agencyName: session.agencyName,
  packages: pkgCounts,
  ticketsUmrah: ticketCounts,
};

writeFileSync(
  resolve(RAW_DIR, "discovery-summary.json"),
  JSON.stringify(summary, null, 2),
  "utf8",
);

process.stdout.write(
  `Discovery complete (${session.agencyName ?? "Authenticated"})! Packages=${pkgCounts.total} (Non-Comm=${pkgCounts.nonCommission}, Comm=${pkgCounts.commission}), Umrah Tickets=${ticketCounts.rows}. Saved scrubbed raw snapshots to ${RAW_DIR}\n`,
);
process.exit(0);
