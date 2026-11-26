import type { Page } from "playwright-core";
import {
  hasAutoLoginCredentials,
  loadAutoLoginCredentials,
} from "../auth-vault.js";
import { logger, redactSecrets } from "../logger.js";
import { formatPktTimestamp } from "../platform.js";
import { SELECTORS } from "./selectors.js";

export interface PortalSessionState {
  signedIn: boolean;
  inPortal: boolean;
  agencyName: string | null;
  currentUrl: string;
  checkedAtPkt: string;
  reauthenticated: boolean;
  autoLoginConfigured: boolean;
  hint?: string;
}

export function scrubSensitiveHtml(raw: string, extraSecrets: string[] = []): string {
  let out = redactSecrets(raw, extraSecrets);
  out = out.replace(
    /(<input[^>]*type=["']password["'][^>]*value=["'])([^"']*)(["'])/gi,
    "$1[REDACTED]$3",
  );
  out = out.replace(
    /(<input[^>]*name=["'][^"']*(?:csrf|token|code|pass|agent_id)[^"']*["'][^>]*value=["'])([^"']*)(["'])/gi,
    "$1[REDACTED]$3",
  );
  out = out.replace(
    /(\bdata-agentid=["'])([^"']*)(["'])/gi,
    "$1[REDACTED]$3",
  );
  out = out.replace(
    /(\bdata-pnr_[12]=["'])([^"']+)(["'])/gi,
    "$1[REDACTED]$3",
  );
  return out;
}

/**
 * Determines whether a raw HTML document + URL represents an authenticated UpSky agent session.
 * Pure helper so unit tests can verify login vs dashboard HTML deterministically (AC-1).
 */
export function evaluateSessionFromDomSnapshot(input: {
  url: string;
  hasPasswordInput: boolean;
  hasLoginNowLink: boolean;
  detectedAgencyName: string | null;
}): { signedIn: boolean; inPortal: boolean; agencyName: string | null } {
  const isLoginUrl = /agent-login\.php/i.test(input.url);
  const isUpskyOrigin = /^https?:\/\/(www\.)?upsky\.pk(\/|$)/i.test(input.url);

  if (!isUpskyOrigin || isLoginUrl || input.hasPasswordInput) {
    return { signedIn: false, inPortal: false, agencyName: null };
  }
  if (input.hasLoginNowLink && !input.detectedAgencyName) {
    return { signedIn: false, inPortal: false, agencyName: null };
  }
  return {
    signedIn: true,
    inPortal: true,
    agencyName: input.detectedAgencyName,
  };
}

export async function inspectPortalSession(
  page: Page,
): Promise<PortalSessionState> {
  const currentUrl = page.url();
  const autoLoginConfigured = hasAutoLoginCredentials();

  if (!/^https?:\/\/(www\.)?upsky\.pk(\/|$)/i.test(currentUrl)) {
    return {
      signedIn: false,
      inPortal: false,
      agencyName: null,
      currentUrl,
      checkedAtPkt: formatPktTimestamp(),
      reauthenticated: false,
      autoLoginConfigured,
      hint: "Browser is not on upsky.pk yet.",
    };
  }

  const domSignals = await page.evaluate((agencySelector) => {
    const hasPasswordInput =
      document.querySelector('input[type="password"]') !== null;
    const links = Array.from(document.querySelectorAll("a, button"));
    const hasLoginNowLink = links.some((el) =>
      /\blogin\s+now\b/i.test(el.textContent ?? ""),
    );

    let detectedAgencyName: string | null = null;
    const directPill = document.querySelector(agencySelector);
    if (directPill) {
      const pillText = (directPill.textContent ?? "").replace(/\s+/g, " ").trim();
      if (pillText.length >= 2) {
        detectedAgencyName = pillText;
      }
    }

    if (!detectedAgencyName) {
      const headerCandidates = Array.from(
        document.querySelectorAll(
          "[class*='account-name'], [class*='dh-name'], [class*='pill-text'], [class*='profile'], [class*='user']",
        ),
      );
      for (const el of headerCandidates) {
        const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
        if (
          text.length >= 4 &&
          text.length <= 50 &&
          !/^(group tickets|umrah group tickets|full umrah|complete umrah|umrah packages|umrah calculator|hotels|banks|make topup|whatsapp|register now|login now)/i.test(
            text,
          ) &&
          /[A-Za-z]{2,}/.test(text)
        ) {
          detectedAgencyName = text.replace(/^[A-Z]\s+/, "").trim();
          break;
        }
      }
    }

    return { hasPasswordInput, hasLoginNowLink, detectedAgencyName };
  }, SELECTORS.portalShell.agencyNameBadge);

  const evaluated = evaluateSessionFromDomSnapshot({
    url: currentUrl,
    ...domSignals,
  });

  const state: PortalSessionState = {
    ...evaluated,
    currentUrl,
    checkedAtPkt: formatPktTimestamp(),
    reauthenticated: false,
    autoLoginConfigured,
  };

  if (!state.signedIn) {
    state.hint = autoLoginConfigured
      ? "Session expired; automatic re-login from ~/.upsky-mcp/.env is available."
      : "Not signed in to UpSky. Sign in inside the open UpSky Chrome window (run `npm run login`), or configure UPSKY_AGENT_CODE, UPSKY_EMAIL, and UPSKY_PASSWORD in ~/.upsky-mcp/.env.";
  }

  return state;
}

/**
 * Ensures the Playwright page has an active authenticated PHP session on upsky.pk (OD-02).
 * Performs at most ONE automatic login attempt if ~/.upsky-mcp/.env is configured,
 * immediately aborting if CAPTCHA or an invalid-credential error is present (CONST-SEC-02).
 */
export async function ensureAuthenticated(
  page: Page,
): Promise<PortalSessionState> {
  if (!/^https?:\/\/(www\.)?upsky\.pk(\/|$)/i.test(page.url())) {
    await page.goto(SELECTORS.urls.dashboard, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
  }

  const initial = await inspectPortalSession(page);
  if (initial.signedIn) return initial;

  const creds = loadAutoLoginCredentials();
  if (!creds) {
    if (!/agent-login\.php/i.test(page.url())) {
      await page.goto(SELECTORS.urls.login, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      });
    }
    return {
      ...(await inspectPortalSession(page)),
      hint: "Not signed in. Please log in once in the dedicated UpSky Chrome window (or save UPSKY_AGENT_CODE, UPSKY_EMAIL, and UPSKY_PASSWORD in ~/.upsky-mcp/.env).",
    };
  }

  logger.info("UpSky session unauthenticated; attempting single auto-login via ~/.upsky-mcp/.env");
  if (!/agent-login\.php/i.test(page.url())) {
    await page.goto(SELECTORS.urls.login, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
  }

  const hasCaptcha =
    (await page.locator(SELECTORS.login.captchaFrame).count()) > 0;
  if (hasCaptcha) {
    return {
      signedIn: false,
      inPortal: false,
      agencyName: null,
      currentUrl: page.url(),
      checkedAtPkt: formatPktTimestamp(),
      reauthenticated: false,
      autoLoginConfigured: true,
      hint: "CAPTCHA / verification challenge detected on agent-login.php. Auto-login paused per safety rules; please complete sign-in manually in the UpSky Chrome window.",
    };
  }

  await page.locator(SELECTORS.login.agentCodeInput).first().fill(creds.agentCode);
  await page.locator(SELECTORS.login.emailInput).first().fill(creds.email);
  await page.locator(SELECTORS.login.passwordInput).first().fill(creds.password);

  await Promise.all([
    page
      .waitForNavigation({ waitUntil: "domcontentloaded", timeout: 20_000 })
      .catch(() => undefined),
    page.locator(SELECTORS.login.submitButton).first().click({ timeout: 10_000 }),
  ]);

  const after = await inspectPortalSession(page);
  if (after.signedIn) {
    return { ...after, reauthenticated: true, hint: undefined };
  }

  const rawError = await page
    .locator(SELECTORS.login.errorBanner)
    .first()
    .innerText({ timeout: 1_500 })
    .catch(() => "");
  const safeError = redactSecrets(rawError.replace(/\s+/g, " ").trim(), [
    creds.agentCode,
    creds.email,
    creds.password,
  ]);

  return {
    ...after,
    reauthenticated: false,
    hint: safeError
      ? `Single auto-login attempt did not succeed (${safeError}). Stopped without retrying; please check ~/.upsky-mcp/.env or sign in manually.`
      : "Single auto-login attempt remained on login page. Stopped without retrying; please check ~/.upsky-mcp/.env or sign in manually.",
  };
}

/**
 * Navigates to an authenticated UpSky portal URL and recovers automatically if an expired
 * server-side PHPSESSID caused PHP to redirect an idle tab to `agent-login.php` (Spec 0008 AC-2).
 */
export async function gotoAuthenticatedPortalUrl(
  page: Page,
  targetUrl: string,
  waitUntil: "domcontentloaded" | "networkidle" = "domcontentloaded",
): Promise<PortalSessionState> {
  const preSession = await ensureAuthenticated(page);
  if (!preSession.signedIn) {
    throw new Error(
      preSession.hint ??
        "Not signed in to UpSky portal. Run `npm run login` or configure ~/.upsky-mcp/.env.",
    );
  }

  await page
    .goto(targetUrl, { waitUntil, timeout: 45_000 })
    .catch(() =>
      page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 45_000 }),
    );

  // Post-navigation check: catch mid-session PHPSESSID expiration redirect
  const postSession = await inspectPortalSession(page);
  if (postSession.signedIn) {
    return postSession;
  }

  logger.warn("Portal navigation redirected to login (expired PHPSESSID); attempting single recovery");
  const recovered = await ensureAuthenticated(page);
  if (!recovered.signedIn) {
    throw new Error(
      recovered.hint ??
        "UpSky session expired during navigation and re-authentication did not succeed.",
    );
  }

  await page
    .goto(targetUrl, { waitUntil, timeout: 45_000 })
    .catch(() =>
      page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 45_000 }),
    );

  return recovered;
}
