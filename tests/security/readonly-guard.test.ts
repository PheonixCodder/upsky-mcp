import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FORBIDDEN_PORTAL_BUTTON_LABELS } from "../../src/site/selectors.js";
import {
  evaluateSessionFromDomSnapshot,
  scrubSensitiveHtml,
} from "../../src/site/session.js";

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTsFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

// covers: Spec 0002 AC-1, AC-2, AC-3 (CONST-SEC-01, CONST-SEC-02)
describe("CONST-SEC-01 read-only booking ban & session detection", () => {
  it("verifies zero runtime click/submit selectors target Book Now or Make TopUp", () => {
    const srcDir = resolve(process.cwd(), "src");
    const files = walkTsFiles(srcDir).filter(
      (f) => !f.endsWith("selectors.ts"),
    );

    for (const file of files) {
      const code = readFileSync(file, "utf8");
      for (const label of FORBIDDEN_PORTAL_BUTTON_LABELS) {
        const clickPattern = new RegExp(
          `has-text\\(["'\`]${label}["'\`]\\)[^;]*\\.(?:click|tap|press)`,
          "i",
        );
        expect(clickPattern.test(code)).toBe(false);
      }
      // Runtime MCP server modules must never write raw logs to process.stdout
      if (
        !file.endsWith("login.ts") &&
        !file.endsWith("discover.ts") &&
        !file.endsWith("cli.ts")
      ) {
        expect(code).not.toMatch(/\bconsole\.log\s*\(/);
      }
    }
  });

  it("distinguishes agent-login.php from authenticated Al Ramlah Travels portal pages", () => {
    expect(
      evaluateSessionFromDomSnapshot({
        url: "https://upsky.pk/agent-login.php",
        hasPasswordInput: true,
        hasLoginNowLink: true,
        detectedAgencyName: null,
      }),
    ).toEqual({
      signedIn: false,
      inPortal: false,
      agencyName: null,
    });

    expect(
      evaluateSessionFromDomSnapshot({
        url: "https://upsky.pk/package2/index.php",
        hasPasswordInput: false,
        hasLoginNowLink: false,
        detectedAgencyName: "Al Ramlah Travels",
      }),
    ).toEqual({
      signedIn: true,
      inPortal: true,
      agencyName: "Al Ramlah Travels",
    });
  });

  it("scrubs password inputs, CSRF inputs, PHPSESSID, and emails from HTML fixtures", () => {
    const html = `
      <form>
        <input type="hidden" name="csrf_token" value="tok_abc999" />
        <input type="email" value="ops@alramlahtravels.com" />
        <input type="password" name="password" value="UltraSecret!" />
      </form>
      <script>document.cookie = "PHPSESSID=sess888999";</script>
    `;
    const clean = scrubSensitiveHtml(html, ["UltraSecret!"]);
    expect(clean).not.toContain("tok_abc999");
    expect(clean).not.toContain("ops@alramlahtravels.com");
    expect(clean).not.toContain("UltraSecret!");
    expect(clean).not.toContain("sess888999");
  });
});
