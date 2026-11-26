import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  hasAutoLoginCredentials,
  loadAutoLoginCredentials,
  parseDotEnv,
} from "../../src/auth-vault.js";
import { formatLogLine, redactSecrets } from "../../src/logger.js";
import { formatPktTimestamp } from "../../src/platform.js";

// covers: Spec 0001 AC-1, AC-4 (CONST-SEC-02, CONST-SEC-04, CONST-SEC-05)
describe("logger secret redaction & local .env vault", () => {
  it("redacts PHPSESSID, passwords, emails, bearer tokens, and explicit secrets", () => {
    const raw =
      'Cookie: PHPSESSID=abc123xyz987; email=agent@alramlahtravels.com password="MySuperSecret99!" Authorization: Bearer tok_live_12345 code=AG7788';
    const scrubbed = redactSecrets(raw, ["AG7788", "MySuperSecret99!"]);

    expect(scrubbed).not.toContain("abc123xyz987");
    expect(scrubbed).not.toContain("agent@alramlahtravels.com");
    expect(scrubbed).not.toContain("MySuperSecret99!");
    expect(scrubbed).not.toContain("tok_live_12345");
    expect(scrubbed).not.toContain("AG7788");
    expect(scrubbed).toContain("PHPSESSID=[REDACTED]");
    expect(scrubbed).toContain("[REDACTED_EMAIL]");
  });

  it("formats structured JSON log lines with scrubbed metadata", () => {
    const line = formatLogLine(
      "warn",
      "Login rejected for user@example.com",
      { token: "secrethex999" },
      ["secrethex999"],
    );
    expect(line).not.toContain("user@example.com");
    expect(line).not.toContain("secrethex999");
    const parsed = JSON.parse(line) as { level: string; msg: string };
    expect(parsed.level).toBe("warn");
  });

  it("parses ~/.upsky-mcp/.env credentials cleanly and returns null when incomplete", () => {
    const parsed = parseDotEnv(`
      # UpSky local vault
      UPSKY_AGENT_CODE="ART-442"
      UPSKY_EMAIL='ops@alramlahtravels.com'
      UPSKY_PASSWORD=PlainValue123
    `);
    expect(parsed.UPSKY_AGENT_CODE).toBe("ART-442");
    expect(parsed.UPSKY_EMAIL).toBe("ops@alramlahtravels.com");
    expect(parsed.UPSKY_PASSWORD).toBe("PlainValue123");

    const dir = mkdtempSync(join(tmpdir(), "upsky-vault-test-"));
    try {
      const envFile = join(dir, ".env");
      writeFileSync(
        envFile,
        "UPSKY_AGENT_CODE=101\nUPSKY_EMAIL=a@b.com\nUPSKY_PASSWORD=sec\n",
        "utf8",
      );
      expect(hasAutoLoginCredentials(envFile)).toBe(true);
      expect(loadAutoLoginCredentials(envFile)).toEqual({
        agentCode: "101",
        email: "a@b.com",
        password: "sec",
      });

      const incomplete = join(dir, "partial.env");
      writeFileSync(incomplete, "UPSKY_AGENT_CODE=101\n", "utf8");
      expect(hasAutoLoginCredentials(incomplete)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("formats Asia/Karachi PKT timestamps deterministically", () => {
    const ts = formatPktTimestamp(new Date("2026-11-25T07:00:00Z"));
    expect(ts).toBe("2026-11-25 12:00:00 PKT");
  });
});
