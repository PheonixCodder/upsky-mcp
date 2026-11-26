import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { HOME_DIR, chromeExecutable } from "./platform.js";

export const UPSKY_BASE_URL = "https://upsky.pk";
export const UPSKY_LOGIN_URL = `${UPSKY_BASE_URL}/agent-login.php`;
export const UPSKY_DASHBOARD_URL = `${UPSKY_BASE_URL}/index.php`;
export const UPSKY_PACKAGES_URL = `${UPSKY_BASE_URL}/package2/index.php`;
export const UPSKY_TICKETS_V2_URL = `${UPSKY_BASE_URL}/groups-by-filter-new.php`;

const UPSKY_HOST_RE = /^https:\/\/(www\.)?upsky\.pk(\/|$)/i;

export const PROFILE_DIR = join(HOME_DIR, "chrome-profile");
export const CDP_PORT = Number(process.env.UPSKY_MCP_CDP_PORT ?? 9334);
export const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;

let browser: Browser | null = null;
let pageLockTail: Promise<void> = Promise.resolve();

/**
 * Serializes Playwright Page operations in strict FIFO order (Spec 0008 AC-1).
 * Prevents concurrent MCP tool calls (e.g. parallel upsky_packages_search + upsky_tickets_search)
 * from colliding on `page.goto()` inside the single shared Chrome session.
 */
export async function withBrowserPageLock<T>(
  work: () => Promise<T>,
): Promise<T> {
  const prev = pageLockTail;
  let release!: () => void;
  pageLockTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await work();
  } finally {
    release();
  }
}

export async function isCdpUp(): Promise<boolean> {
  try {
    const res = await fetch(`${CDP_URL}/json/version`, {
      signal: AbortSignal.timeout(1_500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function launchDedicatedChrome(
  initialUrl: string = UPSKY_LOGIN_URL,
): Promise<void> {
  const chromePath = chromeExecutable();
  mkdirSync(PROFILE_DIR, { recursive: true });
  const child = spawn(
    chromePath,
    [
      `--user-data-dir=${PROFILE_DIR}`,
      `--remote-debugging-port=${CDP_PORT}`,
      "--no-first-run",
      "--no-default-browser-check",
      initialUrl,
    ],
    { detached: true, stdio: "ignore", windowsHide: false },
  );
  child.unref();

  for (let i = 0; i < 40; i++) {
    if (await isCdpUp()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(
    `Dedicated Chrome launched (${PROFILE_DIR}), but CDP port ${CDP_PORT} did not respond within 20s.`,
  );
}

export async function getBrowser(initialUrl?: string): Promise<Browser> {
  if (browser?.isConnected()) return browser;
  browser = null;
  if (!(await isCdpUp())) {
    await launchDedicatedChrome(initialUrl);
  }
  browser = await chromium.connectOverCDP(CDP_URL);
  browser.on("disconnected", () => {
    browser = null;
  });
  return browser;
}

export async function getUpskyPage(
  targetUrl: string = UPSKY_DASHBOARD_URL,
): Promise<Page> {
  let b = await getBrowser(targetUrl);
  let context = b.contexts()[0];
  if (!context) {
    browser = null;
    b = await getBrowser(targetUrl);
    context = b.contexts()[0];
  }
  if (!context) {
    throw new Error(
      "Dedicated Chrome has no default browser context; reopen with `npm run login`.",
    );
  }
  const existing = context
    .pages()
    .find((p) => !p.isClosed() && UPSKY_HOST_RE.test(p.url()));
  if (existing) return existing;

  const anyOpenTab = context.pages().find((p) => !p.isClosed());
  if (anyOpenTab && anyOpenTab.url() === "about:blank") {
    await anyOpenTab.goto(targetUrl, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    return anyOpenTab;
  }

  const page = await context.newPage();
  await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
  return page;
}
