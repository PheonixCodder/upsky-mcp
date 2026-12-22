import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  BROWSER_UI_EXCLUDED_AUTO_ATTACH_FILTER,
  createCdpFilteringProxy,
  createChrome158CdpFilterSession,
  openLoopbackWebSocket,
  prepareHealthyCdpTargets,
  resumeTargetsWaitingForDebugger,
} from "../src/chrome.js";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeServerTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  let headerLen = 2;
  if (len >= 65_536) headerLen = 10;
  else if (len >= 126) headerLen = 4;

  const frame = Buffer.allocUnsafe(headerLen + len);
  frame[0] = 0x81;
  if (len < 126) {
    frame[1] = len;
  } else if (len < 65_536) {
    frame[1] = 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
  }
  payload.copy(frame, headerLen);
  return frame;
}

function decodeMaskedClientFrames(
  bufferState: { buf: Buffer },
  chunk: Buffer,
  onText: (text: string) => void,
): void {
  bufferState.buf = Buffer.concat([bufferState.buf, chunk]);
  while (bufferState.buf.length >= 2) {
    const b0 = bufferState.buf[0] ?? 0;
    const b1 = bufferState.buf[1] ?? 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let offset = 2;
    if (payloadLen === 126) {
      if (bufferState.buf.length < 4) return;
      payloadLen = bufferState.buf.readUInt16BE(2);
      offset = 4;
    } else if (payloadLen === 127) {
      if (bufferState.buf.length < 10) return;
      payloadLen = Number(bufferState.buf.readBigUInt64BE(2));
      offset = 10;
    }
    const maskStart = offset;
    if (masked) offset += 4;
    if (bufferState.buf.length < offset + payloadLen) return;

    const payload = Buffer.from(
      bufferState.buf.subarray(offset, offset + payloadLen),
    );
    if (masked) {
      for (let i = 0; i < payload.length; i++) {
        payload[i] =
          (payload[i] ?? 0) ^ (bufferState.buf[maskStart + (i & 3)] ?? 0);
      }
    }
    bufferState.buf = bufferState.buf.subarray(offset + payloadLen);
    if (opcode === 0x01) {
      onText(payload.toString("utf8"));
    }
  }
}

interface MockCdpServer {
  httpUrl: string;
  wsUrl: string;
  receivedCommands: Array<Record<string, unknown>>;
  broadcastEvent: (payload: Record<string, unknown>) => void;
  close: () => Promise<void>;
}

async function startMockCdpServer(
  targets: Array<{ id: string; type: string; url: string }>,
  options?: { wedgedPageIds?: Set<string> },
): Promise<MockCdpServer> {
  const sockets = new Set<Socket>();
  const wsSockets = new Set<Socket>();
  const receivedCommands: Array<Record<string, unknown>> = [];
  let port = 0;

  const server: Server = createServer((req, res) => {
    if (req.url === "/json/version") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          Browser: "Chrome/158.0.8127.108",
          webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/mock-158`,
        }),
      );
      return;
    }
    if (req.url === "/json/list") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(targets));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on("connection", (sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
  });

  server.on("upgrade", (req: IncomingMessage, socket: Socket, head: Buffer) => {
    const key = String(req.headers["sec-websocket-key"] ?? "");
    const accept = createHash("sha1")
      .update(`${key}${WS_GUID}`, "utf8")
      .digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n",
      ].join("\r\n"),
    );
    wsSockets.add(socket);
    socket.on("close", () => wsSockets.delete(socket));

    const state = { buf: Buffer.alloc(0) };
    const handleText = (raw: string): void => {
      const msg = JSON.parse(raw) as Record<string, unknown>;
      receivedCommands.push(msg);
      const id = msg.id;
      const method = msg.method;

      if (method === "Target.attachToTarget") {
        const params = (msg.params ?? {}) as Record<string, unknown>;
        const tid = String(params.targetId ?? "unknown");
        socket.write(
          encodeServerTextFrame(
            JSON.stringify({
              id,
              result: { sessionId: `sess-${tid}` },
            }),
          ),
        );
        return;
      }

      if (method === "Echo.largePayload") {
        const params = (msg.params ?? {}) as Record<string, unknown>;
        socket.write(
          encodeServerTextFrame(
            JSON.stringify({
              id,
              result: { echoed: params.blob },
            }),
          ),
        );
        return;
      }

      if (method === "Runtime.evaluate") {
        const sid = String(msg.sessionId ?? "");
        const targetId = sid.startsWith("sess-") ? sid.slice(5) : "";
        if (options?.wedgedPageIds?.has(targetId)) {
          // Simulate deadlocked renderer main thread: never respond to Runtime.evaluate
          return;
        }
        socket.write(
          encodeServerTextFrame(
            JSON.stringify({ id, result: { result: { type: "number", value: 1 } } }),
          ),
        );
        return;
      }

      if (typeof id === "number") {
        socket.write(encodeServerTextFrame(JSON.stringify({ id, result: {} })));
      }
    };

    if (head.length > 0) {
      decodeMaskedClientFrames(state, head, handleText);
    }
    socket.on("data", (chunk: Buffer) =>
      decodeMaskedClientFrames(state, chunk, handleText),
    );
  });

  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const addr = server.address();
  port = typeof addr === "object" && addr !== null ? addr.port : 0;

  return {
    httpUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/devtools/browser/mock-158`,
    receivedCommands,
    broadcastEvent(payload) {
      const frame = encodeServerTextFrame(JSON.stringify(payload));
      for (const s of wsSockets) {
        if (!s.destroyed) s.write(frame);
      }
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        sockets.clear();
        wsSockets.clear();
        server.close(() => resolve());
      }),
  };
}

// covers: Chrome 158 browser_ui CDP auto-attach hang mitigation in src/chrome.ts
describe("Chrome 158 browser_ui CDP Filter & Debugger Resume Hardening", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it("injects browser_ui + tab exclusions into root Target.setAutoAttach and suppresses leaked browser_ui sessions", () => {
    const filter = createChrome158CdpFilterSession();

    // 1. Root Target.setAutoAttach without filter gets BROWSER_UI_EXCLUDED_AUTO_ATTACH_FILTER
    const rewrittenRoot = JSON.parse(
      filter.transformClientToBrowser(
        JSON.stringify({
          id: 1,
          method: "Target.setAutoAttach",
          params: {
            autoAttach: true,
            waitForDebuggerOnStart: true,
            flatten: true,
          },
        }),
      ),
    ) as { params: { filter: unknown } };
    expect(rewrittenRoot.params.filter).toEqual(
      BROWSER_UI_EXCLUDED_AUTO_ATTACH_FILTER,
    );

    // 2. Child session Target.setAutoAttach (sessionId present) is left untouched
    const childCmd = JSON.stringify({
      id: 2,
      sessionId: "page-session-1",
      method: "Target.setAutoAttach",
      params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
    });
    expect(filter.transformClientToBrowser(childCmd)).toBe(childCmd);

    // 3. Defense-in-depth: leaked browser_ui Target.attachedToTarget triggers resume + detach and hides session
    const attachedDecision = filter.transformBrowserToClient(
      JSON.stringify({
        method: "Target.attachedToTarget",
        params: {
          sessionId: "omnibox-ui-sess",
          waitingForDebugger: true,
          targetInfo: {
            targetId: "TID-UI-1",
            type: "browser_ui",
            url: "chrome://omnibox-popup.top-chrome/omnibox_popup_aim.html",
          },
        },
      }),
    );
    expect(attachedDecision.forwardToClient).toBe(false);
    expect(attachedDecision.upstreamCommands).toHaveLength(2);

    const resumeCmd = JSON.parse(
      attachedDecision.upstreamCommands[0]!,
    ) as Record<string, unknown>;
    const detachCmd = JSON.parse(
      attachedDecision.upstreamCommands[1]!,
    ) as Record<string, unknown>;
    expect(resumeCmd.method).toBe("Runtime.runIfWaitingForDebugger");
    expect(resumeCmd.sessionId).toBe("omnibox-ui-sess");
    expect(detachCmd.method).toBe("Target.detachFromTarget");
    expect(detachCmd.params).toEqual({ sessionId: "omnibox-ui-sess" });

    // Internal command acks and events on ignored session are suppressed downstream
    expect(
      filter.transformBrowserToClient(
        JSON.stringify({ id: resumeCmd.id, result: {} }),
      ).forwardToClient,
    ).toBe(false);
    expect(
      filter.transformBrowserToClient(
        JSON.stringify({
          sessionId: "omnibox-ui-sess",
          method: "Runtime.executionContextCreated",
          params: {},
        }),
      ).forwardToClient,
    ).toBe(false);
    expect(
      filter.transformBrowserToClient(
        JSON.stringify({ id: detachCmd.id, result: {} }),
      ).forwardToClient,
    ).toBe(false);
    expect(
      filter.transformBrowserToClient(
        JSON.stringify({
          method: "Target.detachedFromTarget",
          params: { sessionId: "omnibox-ui-sess", targetId: "TID-UI-1" },
        }),
      ).forwardToClient,
    ).toBe(false);

    // Normal page attachment forwards cleanly
    const pageDecision = filter.transformBrowserToClient(
      JSON.stringify({
        method: "Target.attachedToTarget",
        params: {
          sessionId: "upsky-page-sess",
          waitingForDebugger: true,
          targetInfo: {
            targetId: "TID-PAGE-1",
            type: "page",
            url: "https://upsky.pk/index.php",
          },
        },
      }),
    );
    expect(pageDecision.forwardToClient).toBe(true);
    expect(pageDecision.upstreamCommands).toEqual([]);
  });

  it("resumes paused page and browser_ui targets and proxies >70KB RFC 6455 64-bit frames end-to-end", async () => {
    const mockCdp = await startMockCdpServer([
      {
        id: "PAGE-UPSKY",
        type: "page",
        url: "https://upsky.pk/package2/index.php",
      },
      {
        id: "UI-OMNIBOX",
        type: "browser_ui",
        url: "chrome://omnibox-popup.top-chrome/",
      },
      {
        id: "SW-IGNORED",
        type: "service_worker",
        url: "https://upsky.pk/sw.js",
      },
    ]);
    cleanups.push(mockCdp.close);

    // 1. resumeTargetsWaitingForDebugger attaches + resumes + detaches page and browser_ui targets
    const resumed = await resumeTargetsWaitingForDebugger(mockCdp.httpUrl);
    expect(resumed).toBe(2);
    const methods = mockCdp.receivedCommands.map((c) => c.method);
    expect(methods).toEqual([
      "Target.attachToTarget",
      "Runtime.runIfWaitingForDebugger",
      "Runtime.evaluate",
      "Target.detachFromTarget",
      "Target.attachToTarget",
      "Runtime.runIfWaitingForDebugger",
      "Target.detachFromTarget",
    ]);

    mockCdp.receivedCommands.length = 0;

    // 2. End-to-end loopback proxy filtering + >70KB 64-bit WebSocket payload round-trip
    const proxy = await createCdpFilteringProxy(mockCdp.wsUrl);
    cleanups.push(proxy.close);

    const client = await openLoopbackWebSocket(proxy.wsEndpoint);
    cleanups.push(async () => client.close());

    const clientMessages: Array<Record<string, unknown>> = [];
    let notifyMessage: (() => void) | null = null;
    client.onText((raw) => {
      clientMessages.push(JSON.parse(raw) as Record<string, unknown>);
      notifyMessage?.();
    });

    const waitForClientCount = async (expectedCount: number): Promise<void> => {
      const deadline = Date.now() + 3_000;
      while (clientMessages.length < expectedCount) {
        if (Date.now() > deadline) {
          throw new Error(
            `Timed out waiting for ${expectedCount} messages (got ${clientMessages.length})`,
          );
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 40);
          notifyMessage = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
    };

    client.sendText(
      JSON.stringify({
        id: 10,
        method: "Target.setAutoAttach",
        params: {
          autoAttach: true,
          waitForDebuggerOnStart: true,
          flatten: true,
        },
      }),
    );
    await waitForClientCount(1);

    expect(mockCdp.receivedCommands[0]).toEqual({
      id: 10,
      method: "Target.setAutoAttach",
      params: {
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true,
        filter: BROWSER_UI_EXCLUDED_AUTO_ATTACH_FILTER,
      },
    });

    // Upstream broadcasts a browser_ui attachment followed by a 75KB payload response
    mockCdp.broadcastEvent({
      method: "Target.attachedToTarget",
      params: {
        sessionId: "leaked-browser-ui",
        waitingForDebugger: true,
        targetInfo: {
          targetId: "UI-OMNIBOX",
          type: "browser_ui",
          url: "chrome://omnibox-popup.top-chrome/",
        },
      },
    });

    const largeBlob = "U".repeat(75_000);
    client.sendText(
      JSON.stringify({
        id: 11,
        method: "Echo.largePayload",
        params: { blob: largeBlob },
      }),
    );
    await waitForClientCount(2);

    // Client only saw responses for id:10 and id:11 — never the leaked browser_ui event
    expect(clientMessages.map((m) => m.id)).toEqual([10, 11]);
    expect(
      (clientMessages[1]?.result as { echoed?: string } | undefined)?.echoed,
    ).toBe(largeBlob);
  });

  it("opens replacement about:blank tab first, evicts deadlocked page renderers, and suppresses evicted targetIds", async () => {
    const mockCdp = await startMockCdpServer(
      [
        {
          id: "WEDGED-PAGE-1",
          type: "page",
          url: "https://upsky.pk/package2/index.php",
        },
      ],
      { wedgedPageIds: new Set(["WEDGED-PAGE-1"]) },
    );
    cleanups.push(mockCdp.close);

    const prepared = await prepareHealthyCdpTargets(mockCdp.httpUrl, 120);
    expect(prepared.resumedCount).toBe(0);
    expect(prepared.evictedTargetIds).toEqual(["WEDGED-PAGE-1"]);

    const methods = mockCdp.receivedCommands.map((c) => c.method);
    const createIdx = methods.indexOf("Target.createTarget");
    const closeIdx = methods.indexOf("Target.closeTarget");
    expect(createIdx).toBeGreaterThan(-1);
    expect(closeIdx).toBeGreaterThan(createIdx);

    // Filter session suppresses any lingering Target.attachedToTarget for WEDGED-PAGE-1
    const filter = createChrome158CdpFilterSession({
      excludedTargetIds: prepared.evictedTargetIds,
    });
    const decision = filter.transformBrowserToClient(
      JSON.stringify({
        method: "Target.attachedToTarget",
        params: {
          sessionId: "wedged-sess",
          waitingForDebugger: false,
          targetInfo: {
            targetId: "WEDGED-PAGE-1",
            type: "page",
            url: "https://upsky.pk/package2/index.php",
          },
        },
      }),
    );
    expect(decision.forwardToClient).toBe(false);
    expect(decision.upstreamCommands).toHaveLength(1);
    expect(
      (JSON.parse(decision.upstreamCommands[0]!) as { method: string }).method,
    ).toBe("Target.detachFromTarget");
  });
});
