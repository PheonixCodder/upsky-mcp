import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";

export const IS_MAC = process.platform === "darwin";
export const IS_WIN = process.platform === "win32";

export const HOME_DIR =
  process.env.UPSKY_MCP_HOME ?? join(homedir(), ".upsky-mcp");
export const OUTPUT_ROOT =
  process.env.UPSKY_MCP_OUTPUT ?? join(homedir(), "upsky-mcp-out");

/**
 * Atomically writes UTF-8 text to disk via a temporary sibling file + rename,
 * falling back to copyFileSync + unlinkSync when Windows AV/readers raise EPERM/EACCES/EBUSY.
 */
export function atomicWriteFileSync(
  filePath: string,
  content: string,
  mode: number = 0o600,
): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const suffix = `${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}.tmp`;
  const tmpPath = `${filePath}.${suffix}`;
  writeFileSync(tmpPath, content, { encoding: "utf8", mode });
  try {
    renameSync(tmpPath, filePath);
  } catch (err: unknown) {
    const code = (err as { code?: string } | null)?.code;
    if (code === "EPERM" || code === "EACCES" || code === "EBUSY") {
      copyFileSync(tmpPath, filePath);
      try {
        unlinkSync(tmpPath);
      } catch {
        // Best-effort temp cleanup
      }
      return;
    }
    try {
      unlinkSync(tmpPath);
    } catch {
      // Best-effort temp cleanup
    }
    throw err;
  }
}

export function getTodayPktIsoDate(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

export function formatPktTimestamp(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  const rawHour = Number.parseInt(pick("hour"), 10);
  const hour = Number.isFinite(rawHour)
    ? String(rawHour % 24).padStart(2, "0")
    : "00";
  return `${pick("year")}-${pick("month")}-${pick("day")} ${hour}:${pick("minute")}:${pick("second")} PKT`;
}

export function chromeExecutable(): string {
  const candidates = [
    process.env.UPSKY_MCP_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    process.env.LOCALAPPDATA
      ? `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`
      : undefined,
  ].filter((p): p is string => Boolean(p));

  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    throw new Error(
      "Google Chrome executable not found. Set UPSKY_MCP_CHROME to your chrome.exe path.",
    );
  }
  return found;
}

const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

export function moveToSystemBin(target: string): string {
  if (!existsSync(target)) return target;
  if (IS_MAC) {
    const bin = join(homedir(), ".Trash");
    const name = basename(target);
    const ext = extname(name);
    const dest = existsSync(join(bin, name))
      ? join(bin, `${name.slice(0, name.length - ext.length)}-${Date.now()}${ext}`)
      : join(bin, name);
    renameSync(target, dest);
    return dest;
  }
  if (IS_WIN) {
    const kind = statSync(target).isDirectory()
      ? "DeleteDirectory"
      : "DeleteFile";
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::${kind}(${psQuote(target)}, 'OnlyErrorDialogs', 'SendToRecycleBin')`,
      ],
      { encoding: "utf8", timeout: 30_000, windowsHide: true },
    );
    return "Recycle Bin";
  }
  const bin = join(homedir(), ".local", "share", "Trash", "files");
  mkdirSync(bin, { recursive: true });
  const dest = join(bin, `${basename(target)}-${Date.now()}`);
  renameSync(target, dest);
  return dest;
}
