import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Page, Response } from "playwright-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalCore } from "../src/core.js";
import {
  UPSKY_COOLDOWN_DURATION_MS,
  UpskyCooldownError,
  assertUpskyCircuitClosed,
  readUpskyCooldownState,
  resetUpskyPacingState,
  tripUpskyCircuitBreaker,
  waitForUpskyPacingSlot,
} from "../src/site/pacing.js";
import { SELECTORS } from "../src/site/selectors.js";
import {
  ensureAuthenticated,
  gotoAuthenticatedPortalUrl,
} from "../src/site/session.js";
import { clearTicketsCache } from "../src/site/tickets.js";

const mockChromeState: {
  page: Page | null;
  getUpskyPageCalls: number;
  cdpUp: boolean;
} = {
  page: null,
  getUpskyPageCalls: 0,
  cdpUp: true,
};

vi.mock("../src/chrome.js", () => ({
  CDP_PORT: 9334,
  PROFILE_DIR: "C:/tmp/upsky-mock-profile",
  isCdpUp: async () => mockChromeState.cdpUp,
  withBrowserPageLock: async <T>(work: () => Promise<T>): Promise<T> => work(),
  getUpskyPage: async (): Promise<Page> => {
    mockChromeState.getUpskyPageCalls += 1;
    if (!mockChromeState.page) {
      throw new Error("Mock UpSky Page not configured in test.");
    }
    return mockChromeState.page;
  },
}));

const ticketsFixtureHtml = readFileSync(
  resolve(process.cwd(), "tests/fixtures/upsky/tickets-sample.html"),
  "utf8",
);

interface MockPageConfig {
  initialUrl?: string;
  signedIn?: boolean;
  captchaOnUrls?: RegExp[];
  statusByUrl?: Array<{ match: RegExp; status: number }>;
  htmlByUrl?: Array<{ match: RegExp; html: string }>;
}

function createMockUpskyPage(cfg: MockPageConfig = {}): {
  page: Page;
  visitedUrls: string[];
  loginSubmitClicks: number;
} {
  let currentUrl = cfg.initialUrl ?? "https://upsky.pk/index.php";
  const visitedUrls: string[] = [];
  const state = { loginSubmitClicks: 0 };

  const pageStub = {
    url: (): string => currentUrl,
    isClosed: (): boolean => false,
    goto: async (targetUrl: string): Promise<Response | null> => {
      visitedUrls.push(targetUrl);
      currentUrl = targetUrl;
      const matched = cfg.statusByUrl?.find((s) => s.match.test(targetUrl));
      const statusCode = matched ? matched.status : 200;
      return {
        status: () => statusCode,
      } as unknown as Response;
    },
    content: async (): Promise<string> => {
      const matched = cfg.htmlByUrl?.find((h) => h.match.test(currentUrl));
      return matched ? matched.html : ticketsFixtureHtml;
    },
    waitForTimeout: async (): Promise<void> => undefined,
    waitForNavigation: async (): Promise<null> => null,
    evaluate: async (
      _fn: unknown,
      arg?: unknown,
    ): Promise<Record<string, unknown>> => {
      if (
        typeof arg === "object" &&
        arg !== null &&
        "groupsDataSel" in arg
      ) {
        return { loadingVisible: false, rowCount: 4 };
      }
      const signedIn = cfg.signedIn ?? true;
      return {
        hasPasswordInput: !signedIn,
        hasLoginNowLink: !signedIn,
        detectedAgencyName: signedIn ? "Al Ramlah Travels" : null,
      };
    },
    locator: (selector: string) => {
      const isCaptchaSel = selector === SELECTORS.login.captchaFrame;
      const isSubmitSel = selector === SELECTORS.login.submitButton;
      const locatorStub = {
        count: async (): Promise<number> => {
          if (!isCaptchaSel) return 0;
          const hit = cfg.captchaOnUrls?.some((re) => re.test(currentUrl));
          return hit ? 1 : 0;
        },
        first: () => ({
          fill: async (): Promise<void> => undefined,
          click: async (): Promise<void> => {
            if (isSubmitSel) state.loginSubmitClicks += 1;
          },
          innerText: async (): Promise<string> => "",
          waitFor: async (): Promise<void> => undefined,
        }),
      };
      return locatorStub;
    },
  };

  return {
    page: pageStub as unknown as Page,
    visitedUrls,
    get loginSubmitClicks(): number {
      return state.loginSubmitClicks;
    },
  };
}

// covers: Spec 0011 AC-1, AC-2, AC-3, AC-4 (CONST-SYNC-02 / Spec 0044)
describe("UpSky Anti-Burst Pacing, 60-Minute Circuit Breaker & Single-Page Ticket Default", () => {
  const tempDirs: string[] = [];
  let prevHomeEnv: string | undefined;

  beforeEach(() => {
    prevHomeEnv = process.env.UPSKY_MCP_HOME;
    const dir = mkdtempSync(join(tmpdir(), "upsky-pacing-test-"));
    tempDirs.push(dir);
    process.env.UPSKY_MCP_HOME = dir;
    mockChromeState.page = null;
    mockChromeState.getUpskyPageCalls = 0;
    mockChromeState.cdpUp = true;
    clearTicketsCache();
    resetUpskyPacingState();
  });

  afterEach(() => {
    resetUpskyPacingState();
    clearTicketsCache();
    if (prevHomeEnv === undefined) {
      delete process.env.UPSKY_MCP_HOME;
    } else {
      process.env.UPSKY_MCP_HOME = prevHomeEnv;
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
  });

  it("enforces 5,000-9,000ms randomized human jitter between consecutive page loads and 0ms default in Vitest", async () => {
    const cooldownFilePath = join(tempDirs[0]!, "cooldown-jitter.json");
    let clockMs = 1_000_000;
    const sleepCalls: number[] = [];
    const sleepFn = async (ms: number): Promise<void> => {
      sleepCalls.push(ms);
      clockMs += ms;
    };

    // Call 1: initial request runs immediately with 0ms delay
    const firstWait = await waitForUpskyPacingSlot({
      cooldownFilePath,
      sleepFn,
      randomFn: () => 0.5,
      nowFn: () => clockMs,
    });
    expect(firstWait).toBe(0);
    expect(sleepCalls).toEqual([]);

    // Call 2 (random=0.5 -> 7,000ms target minus 500ms elapsed = 6,500ms sleep)
    clockMs += 500;
    const secondWait = await waitForUpskyPacingSlot({
      cooldownFilePath,
      sleepFn,
      randomFn: () => 0.5,
      nowFn: () => clockMs,
    });
    expect(secondWait).toBe(6_500);
    expect(sleepCalls).toEqual([6_500]);

    // Call 3 (random=0 -> 5,000ms lower bound, 0ms elapsed)
    const thirdWait = await waitForUpskyPacingSlot({
      cooldownFilePath,
      sleepFn,
      randomFn: () => 0,
      nowFn: () => clockMs,
    });
    expect(thirdWait).toBe(5_000);

    // Call 4 (random=0.999 -> 9,000ms upper bound, 0ms elapsed)
    const fourthWait = await waitForUpskyPacingSlot({
      cooldownFilePath,
      sleepFn,
      randomFn: () => 0.999_9,
      nowFn: () => clockMs,
    });
    expect(fourthWait).toBe(9_000);

    // Call 5 inside the 60s window triggers the <= 4 req/60s sliding-window cap
    clockMs += 9_500;
    const fifthWait = await waitForUpskyPacingSlot({
      cooldownFilePath,
      sleepFn,
      randomFn: () => 0.5,
      nowFn: () => clockMs,
    });
    expect(fifthWait).toBeGreaterThanOrEqual(29_500);

    // After > 60s natural idle time, next call requires 0ms extra sleep
    clockMs += 61_000;
    const sixthWait = await waitForUpskyPacingSlot({
      cooldownFilePath,
      sleepFn,
      randomFn: () => 0.5,
      nowFn: () => clockMs,
    });
    expect(sixthWait).toBe(0);

    // Default Vitest mode without injected sleepFn/overrides uses 0ms jitter
    const fastPath = join(tempDirs[0]!, "cooldown-fast.json");
    expect(await waitForUpskyPacingSlot({ cooldownFilePath: fastPath })).toBe(0);
    expect(await waitForUpskyPacingSlot({ cooldownFilePath: fastPath })).toBe(0);
  });

  it("trips persistent 60-minute circuit breaker on HTTP 429 with 0 retries and blocks subsequent navigation until expiry", async () => {
    const cooldownFilePath = join(tempDirs[0]!, "cooldown-429.json");
    let clockMs = Date.parse("2026-12-08T12:00:00.000Z");
    const sleepCalls: number[] = [];
    const pacingOptions = {
      cooldownFilePath,
      nowFn: () => clockMs,
      randomFn: () => 0.25,
      sleepFn: async (ms: number): Promise<void> => {
        sleepCalls.push(ms);
        clockMs += ms;
      },
    };

    const mock = createMockUpskyPage({
      initialUrl: "https://upsky.pk/index.php",
      signedIn: true,
      statusByUrl: [{ match: /package2\/index\.php/i, status: 429 }],
    });

    await expect(
      gotoAuthenticatedPortalUrl(
        mock.page,
        "https://upsky.pk/package2/index.php",
        "domcontentloaded",
        pacingOptions,
      ),
    ).rejects.toBeInstanceOf(UpskyCooldownError);

    // Zero retries: page.goto called exactly once
    expect(mock.visitedUrls).toEqual(["https://upsky.pk/package2/index.php"]);

    const persisted = readUpskyCooldownState({
      cooldownFilePath,
      nowFn: () => clockMs,
    });
    expect(persisted).not.toBeNull();
    expect(persisted?.active).toBe(true);
    expect(persisted?.status).toBe(429);
    expect(Date.parse(persisted!.cooldownUntilIso) - clockMs).toBe(
      UPSKY_COOLDOWN_DURATION_MS,
    );

    // Subsequent call during cooldown fails immediately without hitting page.goto
    await expect(
      gotoAuthenticatedPortalUrl(
        mock.page,
        "https://upsky.pk/groups-by-filter-new.php?groups=all",
        "domcontentloaded",
        pacingOptions,
      ),
    ).rejects.toBeInstanceOf(UpskyCooldownError);
    expect(mock.visitedUrls).toHaveLength(1);

    // Advancing clock past 60 minutes clears the cooldown cleanly
    clockMs += UPSKY_COOLDOWN_DURATION_MS + 1_000;
    expect(
      readUpskyCooldownState({ cooldownFilePath, nowFn: () => clockMs }),
    ).toBeNull();
    expect(() =>
      assertUpskyCircuitClosed({ cooldownFilePath, nowFn: () => clockMs }),
    ).not.toThrow();
  });

  it("trips 60-minute 'challenge' cooldown with 0 retries on CAPTCHA / Turnstile in ensureAuthenticated & after navigation", async () => {
    const cooldownFilePath = join(tempDirs[0]!, "cooldown-captcha.json");
    const clockMs = Date.parse("2026-12-08T13:00:00.000Z");
    const pacingOptions = {
      cooldownFilePath,
      nowFn: () => clockMs,
    };

    const loginCaptchaMock = createMockUpskyPage({
      initialUrl: "https://upsky.pk/agent-login.php",
      signedIn: false,
      captchaOnUrls: [/agent-login\.php/i],
    });

    const authState = await ensureAuthenticated(loginCaptchaMock.page, pacingOptions);
    expect(authState.signedIn).toBe(false);
    expect(loginCaptchaMock.loginSubmitClicks).toBe(0);

    const cooldown = readUpskyCooldownState({
      cooldownFilePath,
      nowFn: () => clockMs,
    });
    expect(cooldown?.active).toBe(true);
    expect(cooldown?.status).toBe("challenge");

    await expect(
      ensureAuthenticated(loginCaptchaMock.page, pacingOptions),
    ).rejects.toBeInstanceOf(UpskyCooldownError);

    // Also verify post-navigation challenge detection on gotoAuthenticatedPortalUrl
    const postNavFile = join(tempDirs[0]!, "cooldown-post-captcha.json");
    const postNavMock = createMockUpskyPage({
      initialUrl: "https://upsky.pk/index.php",
      signedIn: true,
      captchaOnUrls: [/groups-by-filter-new\.php/i],
    });

    await expect(
      gotoAuthenticatedPortalUrl(
        postNavMock.page,
        "https://upsky.pk/groups-by-filter-new.php?groups=all",
        "domcontentloaded",
        { cooldownFilePath: postNavFile, nowFn: () => clockMs },
      ),
    ).rejects.toMatchObject({ status: "challenge" });
    expect(postNavMock.visitedUrls).toEqual([
      "https://upsky.pk/groups-by-filter-new.php?groups=all",
    ]);
  });

  it("defaults exportAlramlah({ includeTickets: true }) to 1 single groups=all page load, sweeps 6 tabs only when sweepAllTicketCategories=true, and surfaces cooldown in status", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T12:00:00.000Z"));
    try {
      const mock = createMockUpskyPage({
        initialUrl: "https://upsky.pk/index.php",
        signedIn: true,
      });
      mockChromeState.page = mock.page;

      const core = new LocalCore();

      // 1. Default exportAlramlah with includeTickets=true makes 1 single page load to groups=all
      const singleLoadPayload = await core.exportAlramlah({
        includePackages: false,
        includeTickets: true,
        refresh: true,
      });
      expect(mock.visitedUrls).toEqual([SELECTORS.urls.ticketCategories.all]);
      expect(singleLoadPayload.tickets.length).toBeGreaterThan(0);

      // 2. Opt-in sweepAllTicketCategories=true sweeps all 6 category tabs sequentially
      mock.visitedUrls.length = 0;
      const sweepPayload = await core.exportAlramlah({
        includePackages: false,
        includeTickets: true,
        sweepAllTicketCategories: true,
        refresh: true,
      });
      expect(mock.visitedUrls).toEqual([
        SELECTORS.urls.ticketCategories.umrah,
        SELECTORS.urls.ticketCategories.ksa_one_way,
        SELECTORS.urls.ticketCategories.uae_one_way,
        SELECTORS.urls.ticketCategories.oman_one_way,
        SELECTORS.urls.ticketCategories.uk_one_way,
        SELECTORS.urls.ticketCategories.all,
      ]);
      expect(sweepPayload.tickets.length).toBeGreaterThan(0);

      // 3. StatusResult surfaces persisted cooldown without touching Chrome
      mockChromeState.getUpskyPageCalls = 0;
      tripUpskyCircuitBreaker({
        status: 503,
        reason: "Service temporarily unavailable",
      });
      const statusWhileOpen = await core.status({ detailed: true });
      expect(statusWhileOpen.signedIn).toBe(false);
      expect(statusWhileOpen.cooldown?.active).toBe(true);
      expect(statusWhileOpen.cooldown?.status).toBe(503);
      expect(mockChromeState.getUpskyPageCalls).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
