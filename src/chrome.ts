import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
} from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { HOME_DIR, chromeExecutable } from "./platform.js";

export const UPSKY_BASE_URL = "https://upsky.pk";
export const UPSKY_LOGIN_URL = `${UPSKY_BASE_URL}/agent-login.php`;
export const UPSKY_DASHBOARD_URL = `${UPSKY_BASE_URL}/index.php`;
export const UPSKY_PACKAGES_URL = `${UPSKY_BASE_URL}/package2/index.php`;
export const UPSKY_TICKETS_V2_URL = `${UPSKY_BASE_URL}/groups-by-filter-new.php`;

const UPSKY_HOST_RE = /^https:\/\/(www\.)?upsky\.pk(\/|$)/i;
const INTERNAL_PAGE_URL_RE = /^(?:chrome|devtools|chrome-extension|edge):\/\//i;
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export const PROFILE_DIR = join(HOME_DIR, "chrome-profile");
export const CDP_PORT = Number(process.env.UPSKY_MCP_CDP_PORT ?? 9334);
export const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;

/**
 * Chrome 158+ exposes `type: "browser_ui"` targets (`chrome://omnibox-popup.top-chrome/`)
 * that hang `playwright-core`'s unfiltered `Target.setAutoAttach({ waitForDebuggerOnStart: true })`.
 * Note: Chromium forbids allowing both `"tab"` and `"page"` in the same filter, so `"tab"` must
 * also be excluded ahead of the `{}` catch-all entry.
 */
export const BROWSER_UI_EXCLUDED_AUTO_ATTACH_FILTER = [
  { type: "browser_ui", exclude: true },
  { type: "tab", exclude: true },
  {},
] as const;

let browser: Browser | null = null;
let activeCdpProxyClose: (() => Promise<void>) | null = null;
let pageLockTail: Promise<void> = Promise.resolve();
const dialogGuardedPages = new WeakSet<Page>();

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

export async function isCdpUp(cdpBaseUrl: string = CDP_URL): Promise<boolean> {
  try {
    const res = await fetch(`${cdpBaseUrl}/json/version`, {
      signal: AbortSignal.timeout(1_500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function launchDedicatedChrome(
  initialUrl: string = "about:blank",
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
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-features=CalculateNativeWinOcclusion",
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

function computeWsAccept(secKey: string): string {
  return createHash("sha1")
    .update(`${secKey}${WS_GUID}`, "utf8")
    .digest("base64");
}

function encodeWsFrame(
  opcode: number,
  payload: Buffer,
  maskClient: boolean,
): Buffer {
  const len = payload.length;
  let headerLen = 2;
  if (len >= 65_536) {
    headerLen = 10;
  } else if (len >= 126) {
    headerLen = 4;
  }
  const maskLen = maskClient ? 4 : 0;
  const frame = Buffer.allocUnsafe(headerLen + maskLen + len);
  frame[0] = 0x80 | (opcode & 0x0f);

  const maskBit = maskClient ? 0x80 : 0x00;
  if (len < 126) {
    frame[1] = maskBit | len;
  } else if (len < 65_536) {
    frame[1] = maskBit | 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = maskBit | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
  }

  if (maskClient) {
    const mask = randomBytes(4);
    mask.copy(frame, headerLen);
    const dataStart = headerLen + 4;
    for (let i = 0; i < len; i++) {
      frame[dataStart + i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0);
    }
  } else {
    payload.copy(frame, headerLen);
  }

  return frame;
}

class WsFrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private fragmentOpcode = 0x01;

  constructor(
    private readonly handlers: {
      onDataFrame: (opcode: number, payload: Buffer) => void;
      onPing: (payload: Buffer) => void;
      onClose: () => void;
    },
  ) {}

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.buffer =
      this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0] ?? 0;
      const b1 = this.buffer[1] ?? 0;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      const len7 = b1 & 0x7f;

      let offset = 2;
      let payloadLen = len7;
      if (len7 === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (len7 === 127) {
        if (this.buffer.length < 10) return;
        payloadLen = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskOffset = offset;
      if (masked) offset += 4;
      if (this.buffer.length < offset + payloadLen) return;

      const payload = Buffer.from(
        this.buffer.subarray(offset, offset + payloadLen),
      );
      if (masked) {
        const m0 = this.buffer[maskOffset] ?? 0;
        const m1 = this.buffer[maskOffset + 1] ?? 0;
        const m2 = this.buffer[maskOffset + 2] ?? 0;
        const m3 = this.buffer[maskOffset + 3] ?? 0;
        const maskBytes = [m0, m1, m2, m3];
        for (let i = 0; i < payload.length; i++) {
          payload[i] = (payload[i] ?? 0) ^ (maskBytes[i & 3] ?? 0);
        }
      }

      this.buffer = this.buffer.subarray(offset + payloadLen);

      if (opcode === 0x08) {
        this.handlers.onClose();
        return;
      }
      if (opcode === 0x09) {
        this.handlers.onPing(payload);
        continue;
      }
      if (opcode === 0x0a) {
        continue;
      }

      if (opcode === 0x01 || opcode === 0x02) {
        this.fragmentOpcode = opcode;
        this.fragments = [payload];
      } else if (opcode === 0x00) {
        this.fragments.push(payload);
      }

      if (fin && this.fragments.length > 0) {
        const complete =
          this.fragments.length === 1
            ? this.fragments[0]!
            : Buffer.concat(this.fragments);
        this.fragments = [];
        this.handlers.onDataFrame(this.fragmentOpcode, complete);
      }
    }
  }
}

export interface LoopbackWsClient {
  sendText: (text: string) => void;
  onText: (listener: (text: string) => void) => void;
  onClose: (listener: () => void) => void;
  close: () => void;
}

export function openLoopbackWebSocket(
  wsUrl: string,
  timeoutMs: number = 5_000,
): Promise<LoopbackWsClient> {
  return new Promise<LoopbackWsClient>((resolve, reject) => {
    const parsed = new URL(wsUrl);
    const secKey = randomBytes(16).toString("base64");
    const expectedAccept = computeWsAccept(secKey);
    const textListeners = new Set<(text: string) => void>();
    const closeListeners = new Set<() => void>();
    let settled = false;
    let closed = false;
    let upgradedSocket: Socket | null = null;

    const emitClose = (): void => {
      if (closed) return;
      closed = true;
      for (const fn of closeListeners) fn();
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        req.destroy();
        upgradedSocket?.destroy();
        reject(new Error(`CDP WebSocket connect timeout (${wsUrl})`));
      }
    }, timeoutMs);

    const req = httpRequest({
      hostname: parsed.hostname,
      port: parsed.port || 80,
      path: `${parsed.pathname}${parsed.search}`,
      method: "GET",
      headers: {
        Host: parsed.host,
        Upgrade: "websocket",
        Connection: "Upgrade",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": secKey,
      },
    });

    req.on("error", (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      } else {
        emitClose();
      }
    });

    req.on(
      "upgrade",
      (res: IncomingMessage, socket: Socket, head: Buffer): void => {
        clearTimeout(timer);
        const acceptHeader = String(res.headers["sec-websocket-accept"] ?? "");
        if (acceptHeader !== expectedAccept) {
          socket.destroy();
          if (!settled) {
            settled = true;
            reject(new Error("Invalid Sec-WebSocket-Accept from CDP endpoint"));
          }
          return;
        }

        upgradedSocket = socket;
        socket.setNoDelay(true);

        const decoder = new WsFrameDecoder({
          onDataFrame: (_opcode, payload) => {
            const text = payload.toString("utf8");
            for (const fn of textListeners) fn(text);
          },
          onPing: (payload) => {
            if (!socket.destroyed) {
              socket.write(encodeWsFrame(0x0a, payload, true));
            }
          },
          onClose: () => {
            if (!socket.destroyed) {
              socket.end(encodeWsFrame(0x08, Buffer.alloc(0), true));
            }
            emitClose();
          },
        });

        socket.on("data", (chunk: Buffer) => decoder.push(chunk));
        socket.on("close", emitClose);
        socket.on("end", emitClose);
        socket.on("error", emitClose);

        const client: LoopbackWsClient = {
          sendText(text: string) {
            if (!closed && !socket.destroyed) {
              socket.write(
                encodeWsFrame(0x01, Buffer.from(text, "utf8"), true),
              );
            }
          },
          onText(listener) {
            textListeners.add(listener);
          },
          onClose(listener) {
            closeListeners.add(listener);
          },
          close() {
            if (!closed && !socket.destroyed) {
              try {
                socket.end(encodeWsFrame(0x08, Buffer.alloc(0), true));
              } catch {
                socket.destroy();
              }
            }
            emitClose();
          },
        };

        settled = true;
        resolve(client);

        if (head.length > 0) {
          decoder.push(head);
        }
      },
    );

    req.end();
  });
}

export interface Chrome158CdpFilterSession {
  transformClientToBrowser: (rawJson: string) => string;
  transformBrowserToClient: (rawJson: string) => {
    forwardToClient: boolean;
    upstreamCommands: string[];
  };
}

export interface Chrome158CdpFilterOptions {
  excludedTargetIds?: Iterable<string>;
}

/**
 * Stateful CDP message filter shielding `playwright-core` from Chrome 158+ `type: "browser_ui"`
 * WebUI targets (`chrome://omnibox-popup.top-chrome/`) and any evicted wedged `page` targets:
 * 1. Injects `[{ type: "browser_ui", exclude: true }, { type: "tab", exclude: true }, {}]`
 *    into root-session `Target.setAutoAttach` calls.
 * 2. Defense-in-depth: if Chrome still emits `Target.attachedToTarget` for a `browser_ui` target
 *    or an `excludedTargetIds` entry, resumes `Runtime.runIfWaitingForDebugger` (when
 *    `waitingForDebugger` is true), detaches it upstream, and suppresses its session lifecycle
 *    events from reaching Playwright.
 */
export function createChrome158CdpFilterSession(
  options?: Chrome158CdpFilterOptions,
): Chrome158CdpFilterSession {
  const excludedTargetIds = new Set<string>(options?.excludedTargetIds ?? []);
  const ignoredBrowserUiSessions = new Set<string>();
  const ignoredInternalCommandIds = new Set<number>();
  let nextInternalCommandId = 900_000_001;

  return {
    transformClientToBrowser(rawJson: string): string {
      if (!rawJson.includes('"Target.setAutoAttach"')) {
        return rawJson;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawJson);
      } catch {
        return rawJson;
      }
      if (typeof parsed !== "object" || parsed === null) {
        return rawJson;
      }

      const record = parsed as Record<string, unknown>;
      if (record.sessionId !== undefined || record.method !== "Target.setAutoAttach") {
        return rawJson;
      }

      const rawParams =
        typeof record.params === "object" && record.params !== null
          ? (record.params as Record<string, unknown>)
          : {};

      let nextFilter: Array<Record<string, unknown>>;
      if (Array.isArray(rawParams.filter)) {
        const entries = rawParams.filter.filter(
          (item): item is Record<string, unknown> =>
            typeof item === "object" && item !== null,
        );
        const hasBrowserUi = entries.some((e) => e.type === "browser_ui");
        const hasTabOrPageRule = entries.some(
          (e) => e.type === "tab" || e.type === "page",
        );
        nextFilter = [
          ...(hasBrowserUi ? [] : [{ type: "browser_ui", exclude: true }]),
          ...(hasTabOrPageRule ? [] : [{ type: "tab", exclude: true }]),
          ...entries,
        ];
      } else {
        nextFilter = BROWSER_UI_EXCLUDED_AUTO_ATTACH_FILTER.map((e) => ({
          ...e,
        }));
      }

      return JSON.stringify({
        ...record,
        params: {
          ...rawParams,
          filter: nextFilter,
        },
      });
    },

    transformBrowserToClient(rawJson: string): {
      forwardToClient: boolean;
      upstreamCommands: string[];
    } {
      if (
        ignoredBrowserUiSessions.size === 0 &&
        ignoredInternalCommandIds.size === 0 &&
        excludedTargetIds.size === 0 &&
        !rawJson.includes('"browser_ui"')
      ) {
        return { forwardToClient: true, upstreamCommands: [] };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawJson);
      } catch {
        return { forwardToClient: true, upstreamCommands: [] };
      }
      if (typeof parsed !== "object" || parsed === null) {
        return { forwardToClient: true, upstreamCommands: [] };
      }

      const record = parsed as Record<string, unknown>;

      if (
        typeof record.id === "number" &&
        ignoredInternalCommandIds.has(record.id)
      ) {
        ignoredInternalCommandIds.delete(record.id);
        return { forwardToClient: false, upstreamCommands: [] };
      }

      if (
        typeof record.sessionId === "string" &&
        ignoredBrowserUiSessions.has(record.sessionId)
      ) {
        return { forwardToClient: false, upstreamCommands: [] };
      }

      const params =
        typeof record.params === "object" && record.params !== null
          ? (record.params as Record<string, unknown>)
          : null;

      if (record.method === "Target.detachedFromTarget" && params) {
        const detSid = params.sessionId;
        if (typeof detSid === "string" && ignoredBrowserUiSessions.has(detSid)) {
          ignoredBrowserUiSessions.delete(detSid);
          return { forwardToClient: false, upstreamCommands: [] };
        }
      }

      if (record.method === "Target.attachedToTarget" && params) {
        const targetInfo =
          typeof params.targetInfo === "object" && params.targetInfo !== null
            ? (params.targetInfo as Record<string, unknown>)
            : null;
        const attachedSid = params.sessionId;
        const attachedTargetId =
          typeof targetInfo?.targetId === "string" ? targetInfo.targetId : "";
        const shouldSuppressTarget =
          targetInfo?.type === "browser_ui" ||
          (attachedTargetId.length > 0 &&
            excludedTargetIds.has(attachedTargetId));
        if (
          shouldSuppressTarget &&
          typeof attachedSid === "string" &&
          attachedSid.length > 0
        ) {
          ignoredBrowserUiSessions.add(attachedSid);
          const upstreamCommands: string[] = [];

          if (params.waitingForDebugger === true) {
            const resumeId = nextInternalCommandId++;
            ignoredInternalCommandIds.add(resumeId);
            upstreamCommands.push(
              JSON.stringify({
                id: resumeId,
                sessionId: attachedSid,
                method: "Runtime.runIfWaitingForDebugger",
                params: {},
              }),
            );
          }

          const detachId = nextInternalCommandId++;
          ignoredInternalCommandIds.add(detachId);
          upstreamCommands.push(
            JSON.stringify({
              id: detachId,
              method: "Target.detachFromTarget",
              params: { sessionId: attachedSid },
            }),
          );

          return { forwardToClient: false, upstreamCommands };
        }
      }

      return { forwardToClient: true, upstreamCommands: [] };
    },
  };
}

/**
 * Starts a loopback `127.0.0.1` RFC 6455 WebSocket proxy bridging Playwright's `connectOverCDP`
 * to Chrome's browser `webSocketDebuggerUrl` while filtering Chrome 158 `browser_ui` targets.
 */
export async function createCdpFilteringProxy(
  upstreamWsUrl: string,
  options?: Chrome158CdpFilterOptions,
): Promise<{ wsEndpoint: string; close: () => Promise<void> }> {
  const activeSockets = new Set<Socket>();
  const activeUpstreamClients = new Set<LoopbackWsClient>();

  const server: Server = createServer((_req, res) => {
    res.writeHead(426, { "content-type": "text/plain; charset=utf-8" });
    res.end("Upgrade Required");
  });

  server.on(
    "upgrade",
    (req: IncomingMessage, clientSocket: Socket, head: Buffer): void => {
      const secKey = req.headers["sec-websocket-key"];
      if (typeof secKey !== "string" || secKey.trim().length === 0) {
        clientSocket.destroy();
        return;
      }

      activeSockets.add(clientSocket);
      clientSocket.setNoDelay(true);
      clientSocket.on("close", () => activeSockets.delete(clientSocket));

      const acceptVal = computeWsAccept(secKey.trim());
      clientSocket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${acceptVal}`,
          "\r\n",
        ].join("\r\n"),
      );

      const filterSession = createChrome158CdpFilterSession(options);
      const pendingToUpstream: string[] = [];
      let upstream: LoopbackWsClient | null = null;
      let closed = false;

      const closeBoth = (): void => {
        if (closed) return;
        closed = true;
        if (upstream) {
          activeUpstreamClients.delete(upstream);
          upstream.close();
          upstream = null;
        }
        if (!clientSocket.destroyed) {
          try {
            clientSocket.end(encodeWsFrame(0x08, Buffer.alloc(0), false));
          } catch {
            clientSocket.destroy();
          }
        }
      };

      const clientDecoder = new WsFrameDecoder({
        onDataFrame: (opcode, payload) => {
          if (closed) return;
          if (opcode !== 0x01) {
            return;
          }
          const rewritten = filterSession.transformClientToBrowser(
            payload.toString("utf8"),
          );
          if (upstream) {
            upstream.sendText(rewritten);
          } else {
            pendingToUpstream.push(rewritten);
          }
        },
        onPing: (payload) => {
          if (!closed && !clientSocket.destroyed) {
            clientSocket.write(encodeWsFrame(0x0a, payload, false));
          }
        },
        onClose: closeBoth,
      });

      clientSocket.on("data", (chunk: Buffer) => clientDecoder.push(chunk));
      clientSocket.on("error", closeBoth);
      clientSocket.on("end", closeBoth);
      clientSocket.on("close", closeBoth);

      if (head.length > 0) {
        clientDecoder.push(head);
      }

      void openLoopbackWebSocket(upstreamWsUrl, 8_000)
        .then((wsClient) => {
          if (closed) {
            wsClient.close();
            return;
          }
          upstream = wsClient;
          activeUpstreamClients.add(wsClient);

          wsClient.onText((rawText) => {
            if (closed || clientSocket.destroyed) return;
            const decision = filterSession.transformBrowserToClient(rawText);
            for (const cmd of decision.upstreamCommands) {
              wsClient.sendText(cmd);
            }
            if (decision.forwardToClient && !clientSocket.destroyed) {
              clientSocket.write(
                encodeWsFrame(0x01, Buffer.from(rawText, "utf8"), false),
              );
            }
          });

          wsClient.onClose(closeBoth);

          while (pendingToUpstream.length > 0) {
            const nextMsg = pendingToUpstream.shift();
            if (nextMsg !== undefined) {
              wsClient.sendText(nextMsg);
            }
          }
        })
        .catch(() => {
          closeBoth();
        });
    },
  );

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;

  return {
    wsEndpoint: `ws://127.0.0.1:${port}/devtools/browser`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const wsClient of activeUpstreamClients) {
          wsClient.close();
        }
        activeUpstreamClients.clear();
        for (const sock of activeSockets) {
          sock.destroy();
        }
        activeSockets.clear();
        server.close(() => resolve());
      }),
  };
}

interface CdpVersionJson {
  webSocketDebuggerUrl?: string;
}

interface CdpTargetListItem {
  id?: string;
  type?: string;
  url?: string;
}

async function resolveBrowserWsDebuggerUrl(
  cdpBaseUrl: string = CDP_URL,
): Promise<string> {
  const res = await fetch(`${cdpBaseUrl}/json/version`, {
    signal: AbortSignal.timeout(3_000),
  });
  if (!res.ok) {
    throw new Error(`CDP /json/version returned HTTP ${res.status}`);
  }
  const data = (await res.json()) as CdpVersionJson;
  if (
    typeof data.webSocketDebuggerUrl !== "string" ||
    data.webSocketDebuggerUrl.trim().length === 0
  ) {
    throw new Error(
      `CDP /json/version on ${cdpBaseUrl} omitted webSocketDebuggerUrl`,
    );
  }
  return data.webSocketDebuggerUrl.trim();
}

export interface PreparedCdpTargetsResult {
  resumedCount: number;
  evictedTargetIds: string[];
}

/**
 * Preflights open CDP targets over the Browser WebSocket before Playwright's `connectOverCDP`:
 * 1. Issues `Runtime.runIfWaitingForDebugger` on `browser_ui` and `page` targets left paused by
 *    any aborted prior debugger session.
 * 2. Probes `page` renderer main-thread responsiveness (`Runtime.evaluate("1")`). If an open
 *    `page` tab's renderer is deadlocked/frozen (which causes Playwright's `Page.getFrameTree` /
 *    `Runtime.enable` during `connectOverCDP` to hang for 300s), opens a fresh `about:blank` tab
 *    first (preserving the Chrome window and all profile `PHPSESSID` cookies) and evicts/closes
 *    only the wedged tab.
 */
export async function prepareHealthyCdpTargets(
  cdpBaseUrl: string = CDP_URL,
  probeTimeoutMs: number = 2_000,
): Promise<PreparedCdpTargetsResult> {
  const [browserWsUrl, listRes] = await Promise.all([
    resolveBrowserWsDebuggerUrl(cdpBaseUrl),
    fetch(`${cdpBaseUrl}/json/list`, { signal: AbortSignal.timeout(3_000) }),
  ]);
  if (!listRes.ok) return { resumedCount: 0, evictedTargetIds: [] };

  const rawTargets = (await listRes.json()) as unknown;
  if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
    return { resumedCount: 0, evictedTargetIds: [] };
  }

  const candidates = (rawTargets as CdpTargetListItem[]).filter(
    (t): t is { id: string; type: string; url?: string } =>
      typeof t?.id === "string" &&
      t.id.length > 0 &&
      (t.type === "page" || t.type === "browser_ui"),
  );
  if (candidates.length === 0) {
    return { resumedCount: 0, evictedTargetIds: [] };
  }

  const wsClient = await openLoopbackWebSocket(browserWsUrl, 3_000);
  let nextId = 1;
  const pending = new Map<
    number,
    {
      resolve: (result: Record<string, unknown>) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  wsClient.onText((rawText) => {
    let msg: unknown;
    try {
      msg = JSON.parse(rawText);
    } catch {
      return;
    }
    if (typeof msg !== "object" || msg === null) return;
    const record = msg as Record<string, unknown>;
    if (typeof record.id !== "number") return;
    const waiter = pending.get(record.id);
    if (!waiter) return;
    pending.delete(record.id);
    clearTimeout(waiter.timer);
    if (record.error) {
      waiter.reject(new Error(JSON.stringify(record.error)));
    } else {
      const resObj =
        typeof record.result === "object" && record.result !== null
          ? (record.result as Record<string, unknown>)
          : {};
      waiter.resolve(resObj);
    }
  });

  const callCdp = (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
    timeoutMs: number = 1_500,
  ): Promise<Record<string, unknown>> =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout on ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      wsClient.sendText(
        JSON.stringify(
          sessionId ? { id, sessionId, method, params } : { id, method, params },
        ),
      );
    });

  let resumedCount = 0;
  let healthyPageCount = 0;
  const wedgedPages: Array<{ targetId: string; sessionId: string }> = [];
  const evictedTargetIds: string[] = [];

  try {
    for (const target of candidates) {
      try {
        const attached = await callCdp(
          "Target.attachToTarget",
          {
            targetId: target.id,
            flatten: true,
          },
          undefined,
          1_000,
        );
        const sid = attached.sessionId;
        if (typeof sid !== "string" || sid.length === 0) continue;

        if (target.type === "browser_ui") {
          await callCdp("Runtime.runIfWaitingForDebugger", {}, sid, 500).catch(
            () => undefined,
          );
          await callCdp(
            "Target.detachFromTarget",
            { sessionId: sid },
            undefined,
            600,
          ).catch(() => undefined);
          resumedCount += 1;
          continue;
        }

        await callCdp("Runtime.runIfWaitingForDebugger", {}, sid, 600).catch(
          () => undefined,
        );

        let pageResponsive = true;
        try {
          await callCdp(
            "Runtime.evaluate",
            { expression: "1", returnByValue: true },
            sid,
            probeTimeoutMs,
          );
        } catch (probeErr) {
          if (
            probeErr instanceof Error &&
            probeErr.message.startsWith("Timeout on ")
          ) {
            pageResponsive = false;
          }
        }

        if (pageResponsive) {
          healthyPageCount += 1;
          resumedCount += 1;
          await callCdp(
            "Target.detachFromTarget",
            { sessionId: sid },
            undefined,
            600,
          ).catch(() => undefined);
        } else {
          wedgedPages.push({ targetId: target.id, sessionId: sid });
        }
      } catch {
        // Ignore non-attachable or already-closed targets
      }
    }

    if (wedgedPages.length > 0) {
      if (healthyPageCount === 0) {
        await callCdp(
          "Target.createTarget",
          { url: "about:blank" },
          undefined,
          2_500,
        ).catch(() => undefined);
      }

      for (const wedged of wedgedPages) {
        evictedTargetIds.push(wedged.targetId);
        await callCdp("Page.crash", {}, wedged.sessionId, 400).catch(
          () => undefined,
        );
        await callCdp(
          "Target.detachFromTarget",
          { sessionId: wedged.sessionId },
          undefined,
          400,
        ).catch(() => undefined);
        await callCdp(
          "Target.closeTarget",
          { targetId: wedged.targetId },
          undefined,
          1_500,
        ).catch(() => undefined);
      }
    }
  } finally {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
    }
    pending.clear();
    wsClient.close();
  }

  return { resumedCount, evictedTargetIds };
}

/**
 * Resumes any paused `page` or `browser_ui` targets and evicts deadlocked `page` tabs
 * before Playwright attaches over CDP.
 */
export async function resumeTargetsWaitingForDebugger(
  cdpBaseUrl: string = CDP_URL,
): Promise<number> {
  const res = await prepareHealthyCdpTargets(cdpBaseUrl);
  return res.resumedCount;
}

function attachSafeDialogDismissGuard(page: Page): Page {
  if (!dialogGuardedPages.has(page)) {
    dialogGuardedPages.add(page);
    page.on("dialog", (dialog) => {
      void dialog.dismiss().catch(() => undefined);
    });
  }
  return page;
}

export async function getBrowser(initialUrl?: string): Promise<Browser> {
  if (browser?.isConnected()) return browser;
  browser = null;
  if (activeCdpProxyClose) {
    await activeCdpProxyClose().catch(() => undefined);
    activeCdpProxyClose = null;
  }

  if (!(await isCdpUp())) {
    await launchDedicatedChrome(initialUrl);
  }

  const prepared = await prepareHealthyCdpTargets(CDP_URL).catch(() => ({
    resumedCount: 0,
    evictedTargetIds: [] as string[],
  }));
  const upstreamWsUrl = await resolveBrowserWsDebuggerUrl(CDP_URL);
  const proxy = await createCdpFilteringProxy(upstreamWsUrl, {
    excludedTargetIds: prepared.evictedTargetIds,
  });
  activeCdpProxyClose = proxy.close;

  try {
    const connected = await chromium.connectOverCDP(proxy.wsEndpoint, {
      timeout: 25_000,
    });
    browser = connected;
    connected.on("disconnected", () => {
      if (browser === connected) {
        browser = null;
      }
      const closeFn = activeCdpProxyClose;
      activeCdpProxyClose = null;
      if (closeFn) {
        void closeFn().catch(() => undefined);
      }
    });
    return connected;
  } catch (err) {
    activeCdpProxyClose = null;
    await proxy.close().catch(() => undefined);
    throw err;
  }
}

export async function getUpskyPage(
  initialLaunchUrl: string = "about:blank",
  allowReconnect: boolean = true,
): Promise<Page> {
  let b = await getBrowser(initialLaunchUrl);
  let context = b.contexts()[0];
  if (!context) {
    browser = null;
    b = await getBrowser(initialLaunchUrl);
    context = b.contexts()[0];
  }
  if (!context) {
    throw new Error(
      "Dedicated Chrome has no default browser context; reopen with `npm run login`.",
    );
  }

  const openPages = context
    .pages()
    .filter((p) => !p.isClosed() && !INTERNAL_PAGE_URL_RE.test(p.url()));

  const existing = openPages.find((p) => UPSKY_HOST_RE.test(p.url()));
  if (existing) {
    if (allowReconnect) {
      const alive = await Promise.race([
        existing.evaluate(() => 1).then(
          () => true,
          () => false,
        ),
        new Promise<boolean>((resolve) =>
          setTimeout(() => resolve(false), 2_500),
        ),
      ]);
      if (!alive) {
        browser = null;
        if (activeCdpProxyClose) {
          await activeCdpProxyClose().catch(() => undefined);
          activeCdpProxyClose = null;
        }
        return getUpskyPage(initialLaunchUrl, false);
      }
    }
    return attachSafeDialogDismissGuard(existing);
  }

  const blankTab = openPages.find((p) => p.url() === "about:blank");
  if (blankTab) return attachSafeDialogDismissGuard(blankTab);

  return attachSafeDialogDismissGuard(await context.newPage());
}
