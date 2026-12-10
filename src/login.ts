#!/usr/bin/env node
/**
 * Opens the dedicated UpSky Chrome window (:9334) on https://upsky.pk/agent-login.php
 * so the operator can sign in manually (OD-01, OD-02).
 */
import { credentialsFilePath, hasAutoLoginCredentials } from "./auth-vault.js";
import { CDP_PORT, PROFILE_DIR, UPSKY_LOGIN_URL, getUpskyPage } from "./chrome.js";
import { waitForUpskyPacingSlot } from "./site/pacing.js";
import { ensureAuthenticated, inspectPortalSession } from "./site/session.js";

const page = await getUpskyPage(UPSKY_LOGIN_URL);
await page.bringToFront();

if (!/^https?:\/\/(www\.)?upsky\.pk(\/|$)/i.test(page.url())) {
  await waitForUpskyPacingSlot();
  await page.goto(UPSKY_LOGIN_URL, {
    waitUntil: "domcontentloaded",
    timeout: 30_000,
  });
}

const session = hasAutoLoginCredentials()
  ? await ensureAuthenticated(page)
  : await inspectPortalSession(page);

process.stdout.write(`Dedicated Chrome is open on: ${page.url()}\n`);
process.stdout.write(`CDP Port: 127.0.0.1:${CDP_PORT}\n`);
process.stdout.write(`Chrome Profile: ${PROFILE_DIR}\n`);
process.stdout.write(
  `Auto-Login (~/.upsky-mcp/.env): ${session.autoLoginConfigured ? "CONFIGURED" : `NOT SET (optional: create ${credentialsFilePath()} with UPSKY_AGENT_CODE, UPSKY_EMAIL, UPSKY_PASSWORD)`}\n`,
);
process.stdout.write(
  `Session State: ${session.signedIn ? `SIGNED IN${session.agencyName ? ` (${session.agencyName})` : ""}` : "AWAITING SIGN-IN"}\n`,
);
if (!session.signedIn) {
  process.stdout.write(
    "Sign in to UpSky inside that Chrome window and leave it open, then run `npm run discover`.\n",
  );
}
process.exit(0);
