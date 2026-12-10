import type { Page, Response } from "playwright-core";
import {
  hasAutoLoginCredentials,
  loadAutoLoginCredentials,
} from "../auth-vault.js";
import { logger, redactSecrets } from "../logger.js";
import { formatPktTimestamp } from "../platform.js";
import {
  UpskyCooldownError,
  assertUpskyCircuitClosed,
  hasCloudflareChallengeMarker,
  isUpskyCircuitBreakerStatus,
  tripUpskyCircuitBreaker,
  waitForUpskyPacingSlot,
  type UpskyPacingOptions,
} from "./pacing.js";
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
  hasPortalShellSignal?: boolean;
  isChallengeOrErrorPage?: boolean;
  httpStatus?: number;
}): { signedIn: boolean; inPortal: boolean; agencyName: string | null } {
  const isLoginUrl = /agent-login\.php/i.test(input.url);
  const isUpskyOrigin = /^https?:\/\/(www\.)?upsky\.pk(\/|$)/i.test(input.url);

  if (
    !isUpskyOrigin ||
    isLoginUrl ||
    input.hasPasswordInput ||
    input.isChallengeOrErrorPage ||
    (input.httpStatus !== undefined &&
      isUpskyCircuitBreakerStatus(input.httpStatus))
  ) {
    return { signedIn: false, inPortal: false, agencyName: null };
  }
  if (input.hasLoginNowLink && !input.detectedAgencyName) {
    return { signedIn: false, inPortal: false, agencyName: null };
  }
  const hasPositivePortalSignal =
    Boolean(input.detectedAgencyName) || input.hasPortalShellSignal === true;
  if (!hasPositivePortalSignal) {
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
  httpStatus?: number,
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

  if (httpStatus !== undefined && isUpskyCircuitBreakerStatus(httpStatus)) {
    return {
      signedIn: false,
      inPortal: false,
      agencyName: null,
      currentUrl,
      checkedAtPkt: formatPktTimestamp(),
      reauthenticated: false,
      autoLoginConfigured,
      hint: `UpSky returned HTTP ${httpStatus}; portal session unavailable.`,
    };
  }

  const pageHtml = await page.content().catch(() => "");
  if (hasCloudflareChallengeMarker(pageHtml)) {
    return {
      signedIn: false,
      inPortal: false,
      agencyName: null,
      currentUrl,
      checkedAtPkt: formatPktTimestamp(),
      reauthenticated: false,
      autoLoginConfigured,
      hint: "Cloudflare / security challenge page detected on UpSky.",
    };
  }

  const domSignals = (await page.evaluate((agencySelector) => {
    const hasPasswordInput = Array.from(
      document.querySelectorAll('input[type="password"]'),
    ).some((el) => (el as HTMLElement).offsetParent !== null);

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

    const hasPortalShellSignal = Boolean(
      detectedAgencyName ||
        document.querySelector(
          "#accountWrap, #accountDropdown, .user-pill, #packagesList, #groups-data, a[href*='logout' i], a[href*='topup' i]",
        ) ||
        /\bmake\s+topup\b/i.test(document.body?.innerText ?? ""),
    );

    const titleAndSnippet = `${document.title ?? ""} ${(document.body?.innerText ?? "").slice(0, 2_000)}`;
    const isChallengeOrErrorPage =
      Boolean(
        document.querySelector(
          "#challenge-form, #cf-challenge-running, [data-cf-challenge], .cf-turnstile",
        ),
      ) ||
      /\b(?:500\s+internal\s+server\s+error|502\s+bad\s+gateway|503\s+service\s+unavailable|504\s+gateway\s+time-?out|just\s+a\s+moment\.\.\.)\b/i.test(
        titleAndSnippet,
      );

    return {
      hasPasswordInput,
      hasLoginNowLink,
      detectedAgencyName,
      hasPortalShellSignal,
      isChallengeOrErrorPage,
    };
  }, SELECTORS.portalShell.agencyNameBadge)) as {
    hasPasswordInput: boolean;
    hasLoginNowLink: boolean;
    detectedAgencyName: string | null;
    hasPortalShellSignal?: boolean;
    isChallengeOrErrorPage?: boolean;
  };

  const evaluated = evaluateSessionFromDomSnapshot({
    url: currentUrl,
    ...domSignals,
    httpStatus,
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

async function hasCaptchaChallenge(
  page: Page,
  response?: Response | null,
): Promise<boolean> {
  if (response && typeof (response as { headers?: unknown }).headers === "function") {
    const cfMitigated = String(
      response.headers()["cf-mitigated"] ?? "",
    ).toLowerCase();
    if (cfMitigated.includes("challenge")) {
      return true;
    }
  }
  const count = await page
    .locator(SELECTORS.login.captchaFrame)
    .count()
    .catch(() => 0);
  if (count > 0) return true;
  const html = await page.content().catch(() => "");
  return hasCloudflareChallengeMarker(html);
}

async function assertResponseNotBlocked(
  response: Response | null,
  targetUrl: string,
  pacingOptions?: UpskyPacingOptions,
): Promise<void> {
  const status = response?.status();
  if (status !== undefined && isUpskyCircuitBreakerStatus(status)) {
    const state = tripUpskyCircuitBreaker({
      status,
      reason: `UpSky portal returned HTTP ${status} for ${targetUrl}`,
      cooldownFilePath: pacingOptions?.cooldownFilePath,
      nowFn: pacingOptions?.nowFn,
    });
    throw new UpskyCooldownError({
      status: state.status,
      reason: state.reason,
      cooldownUntilIso: state.cooldownUntilIso,
    });
  }
}

/**
 * Ensures the Playwright page has an active authenticated PHP session on upsky.pk (OD-02).
 * Performs at most ONE automatic login attempt if ~/.upsky-mcp/.env is configured,
 * immediately tripping the 60-minute circuit breaker on HTTP 429/403/5xx or CAPTCHA/Turnstile (CONST-SEC-02, CONST-SYNC-02).
 */
export async function ensureAuthenticated(
  page: Page,
  pacingOptions?: UpskyPacingOptions,
): Promise<PortalSessionState> {
  assertUpskyCircuitClosed(pacingOptions);

  let dashResponse: Response | null = null;
  if (!/^https?:\/\/(www\.)?upsky\.pk(\/|$)/i.test(page.url())) {
    await waitForUpskyPacingSlot(pacingOptions);
    dashResponse = await page.goto(SELECTORS.urls.dashboard, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    await assertResponseNotBlocked(
      dashResponse,
      SELECTORS.urls.dashboard,
      pacingOptions,
    );
  }

  if (await hasCaptchaChallenge(page, dashResponse)) {
    const state = tripUpskyCircuitBreaker({
      status: "challenge",
      reason: `CAPTCHA / verification challenge detected on ${page.url() || SELECTORS.urls.dashboard}`,
      cooldownFilePath: pacingOptions?.cooldownFilePath,
      nowFn: pacingOptions?.nowFn,
    });
    return {
      signedIn: false,
      inPortal: false,
      agencyName: null,
      currentUrl: page.url(),
      checkedAtPkt: formatPktTimestamp(),
      reauthenticated: false,
      autoLoginConfigured: hasAutoLoginCredentials(),
      hint: `CAPTCHA / verification challenge detected. Tripped 60-minute cooldown until ${state.cooldownUntilIso} with 0 retries; complete sign-in manually in the UpSky Chrome window.`,
    };
  }

  const initial = await inspectPortalSession(page, dashResponse?.status());
  if (initial.signedIn) return initial;

  const creds = loadAutoLoginCredentials();
  if (!creds) {
    if (!/agent-login\.php/i.test(page.url())) {
      await waitForUpskyPacingSlot(pacingOptions);
      const loginResponse = await page.goto(SELECTORS.urls.login, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      });
      await assertResponseNotBlocked(
        loginResponse,
        SELECTORS.urls.login,
        pacingOptions,
      );
      if (await hasCaptchaChallenge(page, loginResponse)) {
        const state = tripUpskyCircuitBreaker({
          status: "challenge",
          reason: "CAPTCHA / verification challenge detected on agent-login.php",
          cooldownFilePath: pacingOptions?.cooldownFilePath,
          nowFn: pacingOptions?.nowFn,
        });
        return {
          signedIn: false,
          inPortal: false,
          agencyName: null,
          currentUrl: page.url(),
          checkedAtPkt: formatPktTimestamp(),
          reauthenticated: false,
          autoLoginConfigured: false,
          hint: `CAPTCHA / verification challenge detected on agent-login.php. Tripped 60-minute cooldown until ${state.cooldownUntilIso} with 0 retries.`,
        };
      }
    }
    return {
      ...(await inspectPortalSession(page)),
      hint: "Not signed in. Please log in once in the dedicated UpSky Chrome window (or save UPSKY_AGENT_CODE, UPSKY_EMAIL, and UPSKY_PASSWORD in ~/.upsky-mcp/.env).",
    };
  }

  logger.info("UpSky session unauthenticated; attempting single auto-login via ~/.upsky-mcp/.env");
  if (!/agent-login\.php/i.test(page.url())) {
    await waitForUpskyPacingSlot(pacingOptions);
    const loginResponse = await page.goto(SELECTORS.urls.login, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    await assertResponseNotBlocked(
      loginResponse,
      SELECTORS.urls.login,
      pacingOptions,
    );
  }

  if (await hasCaptchaChallenge(page)) {
    const state = tripUpskyCircuitBreaker({
      status: "challenge",
      reason: "CAPTCHA / verification challenge detected on agent-login.php",
      cooldownFilePath: pacingOptions?.cooldownFilePath,
      nowFn: pacingOptions?.nowFn,
    });
    return {
      signedIn: false,
      inPortal: false,
      agencyName: null,
      currentUrl: page.url(),
      checkedAtPkt: formatPktTimestamp(),
      reauthenticated: false,
      autoLoginConfigured: true,
      hint: `CAPTCHA / verification challenge detected on agent-login.php. Auto-login paused (60-minute cooldown until ${state.cooldownUntilIso}) with 0 retries; please complete sign-in manually in the UpSky Chrome window.`,
    };
  }

  await page.locator(SELECTORS.login.agentCodeInput).first().fill(creds.agentCode);
  await page.locator(SELECTORS.login.emailInput).first().fill(creds.email);
  await page.locator(SELECTORS.login.passwordInput).first().fill(creds.password);

  await waitForUpskyPacingSlot(pacingOptions);
  const waitForPostFn = (page as { waitForResponse?: Page["waitForResponse"] })
    .waitForResponse;
  const loginPostPromise: Promise<Response | null> =
    typeof waitForPostFn === "function"
      ? waitForPostFn
          .call(
            page,
            (res: Response) =>
              res.request().method() === "POST" &&
              /^https?:\/\/(www\.)?upsky\.pk/i.test(res.url()),
            { timeout: 15_000 },
          )
          .catch(() => null)
      : Promise.resolve(null);

  const [navResponse] = await Promise.all([
    page
      .waitForNavigation({ waitUntil: "domcontentloaded", timeout: 20_000 })
      .catch(() => null),
    page.locator(SELECTORS.login.submitButton).first().click({ timeout: 10_000 }),
  ]);
  const loginPostResponse = await Promise.race([
    loginPostPromise,
    new Promise<null>((resolvePromise) => {
      setTimeout(() => resolvePromise(null), 500);
    }),
  ]);
  const effectiveLoginResponse = loginPostResponse ?? navResponse;

  await assertResponseNotBlocked(
    effectiveLoginResponse,
    SELECTORS.urls.login,
    pacingOptions,
  );

  if (await hasCaptchaChallenge(page, effectiveLoginResponse)) {
    const state = tripUpskyCircuitBreaker({
      status: "challenge",
      reason: "CAPTCHA / verification challenge appeared after UpSky login submission",
      cooldownFilePath: pacingOptions?.cooldownFilePath,
      nowFn: pacingOptions?.nowFn,
    });
    return {
      signedIn: false,
      inPortal: false,
      agencyName: null,
      currentUrl: page.url(),
      checkedAtPkt: formatPktTimestamp(),
      reauthenticated: false,
      autoLoginConfigured: true,
      hint: `CAPTCHA / verification challenge detected after sign-in attempt. Tripped 60-minute cooldown until ${state.cooldownUntilIso} with 0 retries.`,
    };
  }

  const after = await inspectPortalSession(page, effectiveLoginResponse?.status());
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
  const postStatus = effectiveLoginResponse?.status();
  const state = tripUpskyCircuitBreaker({
    status:
      postStatus !== undefined && postStatus >= 400 ? postStatus : 403,
    reason: safeError
      ? `UpSky auto-login rejected (${safeError})`
      : "UpSky auto-login remained unauthenticated after submission",
    cooldownFilePath: pacingOptions?.cooldownFilePath,
    nowFn: pacingOptions?.nowFn,
  });

  return {
    ...after,
    reauthenticated: false,
    hint: safeError
      ? `Single auto-login attempt did not succeed (${safeError}). Tripped cooldown until ${state.cooldownUntilIso} with 0 retries; please check ~/.upsky-mcp/.env or sign in manually.`
      : `Single auto-login attempt remained unauthenticated. Tripped cooldown until ${state.cooldownUntilIso} with 0 retries; please check ~/.upsky-mcp/.env or sign in manually.`,
  };
}

/**
 * Navigates to an authenticated UpSky portal URL with human-jittered pacing (`5-9s`),
 * persistent 60-minute circuit breaking on HTTP `429/403/5xx` or CAPTCHA/Cloudflare (`0` retries),
 * and single PHPSESSID expiration recovery with post-recovery session re-verification (Spec 0008 AC-2, Spec 0011, E-087).
 */
export async function gotoAuthenticatedPortalUrl(
  page: Page,
  targetUrl: string,
  waitUntil: "domcontentloaded" | "networkidle" = "domcontentloaded",
  pacingOptions?: UpskyPacingOptions,
): Promise<PortalSessionState> {
  assertUpskyCircuitClosed(pacingOptions);

  const preSession = await ensureAuthenticated(page, pacingOptions);
  if (!preSession.signedIn) {
    assertUpskyCircuitClosed(pacingOptions);
    throw new Error(
      preSession.hint ??
        "Not signed in to UpSky portal. Run `npm run login` or configure ~/.upsky-mcp/.env.",
    );
  }

  await waitForUpskyPacingSlot(pacingOptions);
  const response = await page.goto(targetUrl, { waitUntil, timeout: 45_000 });
  await assertResponseNotBlocked(response, targetUrl, pacingOptions);

  if (await hasCaptchaChallenge(page, response)) {
    const state = tripUpskyCircuitBreaker({
      status: "challenge",
      reason: `CAPTCHA / verification challenge detected after navigating to ${targetUrl}`,
      cooldownFilePath: pacingOptions?.cooldownFilePath,
      nowFn: pacingOptions?.nowFn,
    });
    throw new UpskyCooldownError({
      status: state.status,
      reason: state.reason,
      cooldownUntilIso: state.cooldownUntilIso,
    });
  }

  // Post-navigation check: catch mid-session PHPSESSID expiration redirect
  const postSession = await inspectPortalSession(page, response?.status());
  if (postSession.signedIn) {
    return postSession;
  }

  logger.warn("Portal navigation redirected to login (expired PHPSESSID); attempting single recovery");
  const recovered = await ensureAuthenticated(page, pacingOptions);
  if (!recovered.signedIn) {
    assertUpskyCircuitClosed(pacingOptions);
    throw new Error(
      recovered.hint ??
        "UpSky session expired during navigation and re-authentication did not succeed.",
    );
  }

  await waitForUpskyPacingSlot(pacingOptions);
  const retryResponse = await page.goto(targetUrl, { waitUntil, timeout: 45_000 });
  await assertResponseNotBlocked(retryResponse, targetUrl, pacingOptions);

  if (await hasCaptchaChallenge(page, retryResponse)) {
    const state = tripUpskyCircuitBreaker({
      status: "challenge",
      reason: `CAPTCHA / verification challenge detected after recovery navigation to ${targetUrl}`,
      cooldownFilePath: pacingOptions?.cooldownFilePath,
      nowFn: pacingOptions?.nowFn,
    });
    throw new UpskyCooldownError({
      status: state.status,
      reason: state.reason,
      cooldownUntilIso: state.cooldownUntilIso,
    });
  }

  const verifiedAfterRetry = await inspectPortalSession(
    page,
    retryResponse?.status(),
  );
  if (!verifiedAfterRetry.signedIn) {
    throw new Error(
      verifiedAfterRetry.hint ??
        "UpSky session remained unauthenticated after PHPSESSID recovery reload.",
    );
  }

  return verifiedAfterRetry;
}
