/**
 * PII & Credential-Redacting Structured Stderr Logger (CONST-SEC-02, CONST-SEC-04).
 * Never writes to process.stdout because stdout belongs exclusively to MCP JSON-RPC.
 */

const SECRET_PATTERNS: readonly [RegExp, string][] = [
  [/PHPSESSID\s*=\s*[A-Za-z0-9,-]+/gi, "PHPSESSID=[REDACTED]"],
  [
    /((?:password|passwd|pwd|secret|token|x-upsky-token|upsky_password|upsky_agent_code|alramlah_sync_token|sync_token|synctoken)["']?\s*[:=]\s*["']?)([^"'\s,&;}]+)/gi,
    "$1[REDACTED]",
  ],
  [
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    "[REDACTED_EMAIL]",
  ],
  [/\bBearer\s+[^\s"',;]+/gi, "Bearer [REDACTED]"],
];

export function redactSecrets(input: string, extraSecrets: string[] = []): string {
  let out = input;
  const combinedSecrets = [...extraSecrets];
  const envSyncToken = process.env.ALRAMLAH_SYNC_TOKEN?.trim();
  if (envSyncToken) {
    combinedSecrets.push(envSyncToken);
  }
  for (const secret of combinedSecrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 3) {
      out = out.split(trimmed).join("[REDACTED]");
    }
  }
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export function formatLogLine(
  level: LogLevel,
  message: string,
  meta?: Record<string, unknown>,
  extraSecrets: string[] = [],
): string {
  const payload = {
    ts: new Date().toISOString(),
    level,
    msg: message,
    ...(meta ? { meta } : {}),
  };
  return redactSecrets(JSON.stringify(payload), extraSecrets);
}

export const logger = {
  debug(message: string, meta?: Record<string, unknown>): void {
    if (process.env.UPSKY_MCP_DEBUG === "1") {
      process.stderr.write(`${formatLogLine("debug", message, meta)}\n`);
    }
  },
  info(message: string, meta?: Record<string, unknown>): void {
    process.stderr.write(`${formatLogLine("info", message, meta)}\n`);
  },
  warn(message: string, meta?: Record<string, unknown>): void {
    process.stderr.write(`${formatLogLine("warn", message, meta)}\n`);
  },
  error(message: string, meta?: Record<string, unknown>): void {
    process.stderr.write(`${formatLogLine("error", message, meta)}\n`);
  },
};
