import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { logger, redactSecrets } from "../logger.js";
import { HOME_DIR, atomicWriteFileSync } from "../platform.js";

export const UPSKY_COOLDOWN_DURATION_MS = 60 * 60 * 1_000;
export const UPSKY_PACING_MIN_JITTER_MS = 5_000;
export const UPSKY_PACING_MAX_JITTER_MS = 9_000;
export const UPSKY_MAX_REQUESTS_PER_MINUTE = 4;
export const UPSKY_SLIDING_WINDOW_MS = 60_000;

export const UPSKY_CIRCUIT_BREAKER_STATUSES = new Set<number>([
  429, 403, 500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 528, 529,
  530,
]);

const CLOUDFLARE_CHALLENGE_PATTERNS: readonly RegExp[] = [
  /just\s+a\s+moment\.\.\./i,
  /_cf_chl_opt/i,
  /challenge-platform/i,
  /cf-mitigated/i,
  /attention\s+required!\s*\|\s*cloudflare/i,
  /\bcf-turnstile\b/i,
];

export function hasCloudflareChallengeMarker(htmlOrText: string): boolean {
  if (!htmlOrText) return false;
  return CLOUDFLARE_CHALLENGE_PATTERNS.some((re) => re.test(htmlOrText));
}

export function defaultUpskyCooldownFilePath(): string {
  const home = process.env.UPSKY_MCP_HOME?.trim() || HOME_DIR;
  return join(home, "cooldown.json");
}

const PersistedCooldownSchema = z.object({
  status: z.union([z.number().int(), z.literal("challenge")]),
  reason: z.string().min(1),
  trippedAtIso: z.string().min(1),
  cooldownUntilIso: z.string().min(1),
});

export const UpskyCooldownStateSchema = PersistedCooldownSchema.extend({
  active: z.boolean(),
  remainingSeconds: z.number().int().nonnegative(),
});

export type UpskyCooldownState = z.infer<typeof UpskyCooldownStateSchema>;

export interface UpskyPacingOptions {
  cooldownFilePath?: string;
  sleepFn?: (ms: number) => Promise<void>;
  randomFn?: () => number;
  nowFn?: () => number;
  minDelayMs?: number;
  maxDelayMs?: number;
  maxRequestsPerMinute?: number;
  enforceJitterInTest?: boolean;
}

export class UpskyCooldownError extends Error {
  readonly status: number | "challenge";
  readonly reason: string;
  readonly cooldownUntilIso: string;

  constructor(params: {
    status: number | "challenge";
    reason: string;
    cooldownUntilIso: string;
    message?: string;
  }) {
    super(
      params.message ??
        `UpSky portal cooldown active until ${params.cooldownUntilIso} (${String(params.status)}: ${params.reason}). Zero retries performed.`,
    );
    this.name = "UpskyCooldownError";
    this.status = params.status;
    this.reason = params.reason;
    this.cooldownUntilIso = params.cooldownUntilIso;
  }
}

export function isUpskyCircuitBreakerStatus(status: number): boolean {
  return (
    UPSKY_CIRCUIT_BREAKER_STATUSES.has(status) ||
    (status >= 520 && status <= 530)
  );
}

const PersistedSlotSchema = z.object({
  lastSlotAtMs: z.number().finite().nonnegative(),
  recentTimestampsMs: z.array(z.number().finite().nonnegative()).max(30).optional(),
});

const lastSlotAtByPath = new Map<string, number>();
const recentTimestampsByPath = new Map<string, number[]>();
const pacingTailByPath = new Map<string, Promise<void>>();
const trackedSlotPaths = new Set<string>();

function slotFilePathFor(cooldownFilePath: string): string {
  return `${resolve(cooldownFilePath)}.slot.json`;
}

function readPersistedSlotState(
  cooldownFilePath: string,
  nowMs: number,
): { lastSlotAtMs: number | undefined; recentTimestampsMs: number[] } {
  const key = resolve(cooldownFilePath);
  const inMemLast = lastSlotAtByPath.get(key);
  const inMemRecent = recentTimestampsByPath.get(key) ?? [];
  const slotPath = slotFilePathFor(key);
  let diskLast: number | undefined;
  let diskRecent: number[] = [];

  if (existsSync(slotPath)) {
    try {
      const parsed = PersistedSlotSchema.safeParse(
        JSON.parse(readFileSync(slotPath, "utf8")),
      );
      if (parsed.success && parsed.data.lastSlotAtMs <= nowMs + 1_000) {
        diskLast = parsed.data.lastSlotAtMs;
        diskRecent = (parsed.data.recentTimestampsMs ?? []).filter(
          (ts) => ts <= nowMs + 1_000,
        );
      }
    } catch {
      diskLast = undefined;
    }
  }

  const lastSlotAtMs =
    inMemLast !== undefined && diskLast !== undefined
      ? Math.max(inMemLast, diskLast)
      : (inMemLast ?? diskLast);
  const recentTimestampsMs = Array.from(
    new Set([...inMemRecent, ...diskRecent]),
  ).sort((a, b) => a - b);

  return { lastSlotAtMs, recentTimestampsMs };
}

function persistSlotState(
  cooldownFilePath: string,
  slotAtMs: number,
  recentTimestampsMs: readonly number[],
): void {
  const key = resolve(cooldownFilePath);
  const pruned = recentTimestampsMs
    .filter(
      (ts) => Number.isFinite(ts) && slotAtMs - ts < UPSKY_SLIDING_WINDOW_MS,
    )
    .slice(-20);
  lastSlotAtByPath.set(key, slotAtMs);
  recentTimestampsByPath.set(key, pruned);
  const slotPath = slotFilePathFor(key);
  trackedSlotPaths.add(slotPath);
  try {
    atomicWriteFileSync(
      slotPath,
      JSON.stringify({
        lastSlotAtMs: slotAtMs,
        recentTimestampsMs: pruned.slice(-15),
      }),
      0o600,
    );
  } catch {
    // Non-fatal: in-memory pacing slot still guards single-process cadence
  }
}

export function resetUpskyPacingState(cooldownFilePath?: string): void {
  if (cooldownFilePath) {
    const key = resolve(cooldownFilePath);
    lastSlotAtByPath.delete(key);
    recentTimestampsByPath.delete(key);
    pacingTailByPath.delete(key);
    const slotPath = slotFilePathFor(key);
    trackedSlotPaths.delete(slotPath);
    try {
      rmSync(slotPath, { force: true });
    } catch {
      // Ignore cleanup errors
    }
    return;
  }
  lastSlotAtByPath.clear();
  recentTimestampsByPath.clear();
  pacingTailByPath.clear();
  for (const slotPath of trackedSlotPaths) {
    try {
      rmSync(slotPath, { force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
  trackedSlotPaths.clear();
}

export function readUpskyCooldownState(options?: {
  cooldownFilePath?: string;
  nowFn?: () => number;
}): UpskyCooldownState | null {
  const filePath = options?.cooldownFilePath ?? defaultUpskyCooldownFilePath();
  if (!existsSync(filePath)) return null;

  let rawText: string;
  try {
    rawText = readFileSync(filePath, "utf8");
  } catch {
    return null;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    return null;
  }

  const parsed = PersistedCooldownSchema.safeParse(parsedJson);
  if (!parsed.success) return null;

  const nowMs = (options?.nowFn ?? Date.now)();
  const untilMs = Date.parse(parsed.data.cooldownUntilIso);
  if (!Number.isFinite(untilMs) || untilMs <= nowMs) {
    try {
      rmSync(filePath, { force: true });
    } catch {
      // Ignore cleanup errors on expired cooldown files
    }
    return null;
  }

  const remainingSeconds = Math.max(1, Math.ceil((untilMs - nowMs) / 1_000));
  return UpskyCooldownStateSchema.parse({
    active: true,
    status: parsed.data.status,
    reason: parsed.data.reason,
    trippedAtIso: parsed.data.trippedAtIso,
    cooldownUntilIso: parsed.data.cooldownUntilIso,
    remainingSeconds,
  });
}

export function assertUpskyCircuitClosed(options?: {
  cooldownFilePath?: string;
  nowFn?: () => number;
}): void {
  const state = readUpskyCooldownState(options);
  if (state?.active) {
    throw new UpskyCooldownError({
      status: state.status,
      reason: state.reason,
      cooldownUntilIso: state.cooldownUntilIso,
    });
  }
}

export function tripUpskyCircuitBreaker(input: {
  status: number | "challenge";
  reason: string;
  cooldownMs?: number;
  cooldownFilePath?: string;
  nowFn?: () => number;
}): UpskyCooldownState {
  const filePath = input.cooldownFilePath ?? defaultUpskyCooldownFilePath();
  const nowMs = (input.nowFn ?? Date.now)();
  const cooldownMs = Math.max(1_000, input.cooldownMs ?? UPSKY_COOLDOWN_DURATION_MS);
  const trippedAtIso = new Date(nowMs).toISOString();
  const cooldownUntilIso = new Date(nowMs + cooldownMs).toISOString();
  const safeReason = redactSecrets(input.reason.trim() || "Rate limit or challenge");

  const persisted = PersistedCooldownSchema.parse({
    status: input.status,
    reason: safeReason,
    trippedAtIso,
    cooldownUntilIso,
  });

  atomicWriteFileSync(
    filePath,
    JSON.stringify(persisted, null, 2),
    0o600,
  );

  logger.warn("UpSky circuit breaker tripped (60-minute anti-ban cooldown)", {
    status: persisted.status,
    cooldownUntilIso: persisted.cooldownUntilIso,
    reason: persisted.reason,
  });

  return UpskyCooldownStateSchema.parse({
    ...persisted,
    active: true,
    remainingSeconds: Math.ceil(cooldownMs / 1_000),
  });
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

export function resolveJitterBounds(options?: UpskyPacingOptions): {
  minMs: number;
  maxMs: number;
} {
  const isTestEnv = Boolean(process.env.VITEST);
  const explicitlyTestingPacing =
    options?.enforceJitterInTest === true ||
    options?.sleepFn !== undefined ||
    options?.minDelayMs !== undefined ||
    options?.maxDelayMs !== undefined;

  if (isTestEnv && !explicitlyTestingPacing) {
    return { minMs: 0, maxMs: 0 };
  }

  const minMs = Math.max(0, options?.minDelayMs ?? UPSKY_PACING_MIN_JITTER_MS);
  const maxMs = Math.max(minMs, options?.maxDelayMs ?? UPSKY_PACING_MAX_JITTER_MS);
  return { minMs, maxMs };
}

/**
 * Enforces strict concurrency=1 pacing and 5,000..9,000ms randomized human jitter
 * between consecutive UpSky PHP page loads (CONST-SYNC-02 / Spec 0044).
 */
export async function waitForUpskyPacingSlot(
  options?: UpskyPacingOptions,
): Promise<number> {
  const filePath = options?.cooldownFilePath ?? defaultUpskyCooldownFilePath();
  const key = resolve(filePath);
  const prevTail = pacingTailByPath.get(key) ?? Promise.resolve();

  let release!: () => void;
  const currentTail = new Promise<void>((resolvePromise) => {
    release = resolvePromise;
  });
  const chained = prevTail.then(() => currentTail);
  pacingTailByPath.set(key, chained);

  await prevTail;
  try {
    assertUpskyCircuitClosed({
      cooldownFilePath: filePath,
      nowFn: options?.nowFn,
    });

    const nowFn = options?.nowFn ?? Date.now;
    const sleepFn = options?.sleepFn ?? defaultSleep;
    const randomFn = options?.randomFn ?? Math.random;
    const { minMs, maxMs } = resolveJitterBounds(options);

    const currentNow = nowFn();
    const { lastSlotAtMs: lastAt, recentTimestampsMs } =
      readPersistedSlotState(key, currentNow);
    const maxReqPerMin =
      options?.maxRequestsPerMinute ?? UPSKY_MAX_REQUESTS_PER_MINUTE;
    let waitedMs = 0;

    if (maxMs > 0) {
      if (lastAt !== undefined) {
        const clampedRandom = Math.min(0.999_999, Math.max(0, randomFn()));
        const targetSpacingMs =
          minMs + Math.floor(clampedRandom * (maxMs - minMs + 1));
        const elapsedMs = Math.max(0, currentNow - lastAt);
        waitedMs = Math.max(waitedMs, targetSpacingMs - elapsedMs);
      }

      const activeRecent = recentTimestampsMs.filter(
        (ts) =>
          Number.isFinite(ts) &&
          currentNow - ts < UPSKY_SLIDING_WINDOW_MS &&
          ts <= currentNow + 1_000,
      );
      if (maxReqPerMin > 0 && activeRecent.length >= maxReqPerMin) {
        const oldestRelevant = activeRecent[activeRecent.length - maxReqPerMin];
        if (oldestRelevant !== undefined) {
          waitedMs = Math.max(
            waitedMs,
            oldestRelevant + UPSKY_SLIDING_WINDOW_MS - currentNow + 250,
          );
        }
      }

      if (waitedMs > 0) {
        await sleepFn(waitedMs);
      }
    }

    const recordedNow = nowFn();
    const nextRecent = [
      ...recentTimestampsMs.filter(
        (ts) =>
          Number.isFinite(ts) && recordedNow - ts < UPSKY_SLIDING_WINDOW_MS,
      ),
      recordedNow,
    ];
    persistSlotState(key, recordedNow, nextRecent);
    return waitedMs;
  } finally {
    release();
    if (pacingTailByPath.get(key) === chained) {
      pacingTailByPath.delete(key);
    }
  }
}
