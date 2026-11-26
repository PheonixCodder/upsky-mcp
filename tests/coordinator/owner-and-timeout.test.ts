import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Core, StatusResult } from "../../src/core.js";
import { TaskTracker } from "../../src/patience.js";
import { RemoteCore } from "../../src/remote.js";
import { startCoordinatorServer } from "../../src/server.js";

// covers: Spec 0001 AC-2, AC-3 (CONST-SEC-05)
describe("single-owner coordinator (:8788 pattern) & 45s TaskTracker shield", () => {
  it("elects first server as owner, second as client, enforces Host & x-upsky-token, and proxies RemoteCore", async () => {
    const dir = mkdtempSync(join(tmpdir(), "upsky-coord-test-"));
    const tokenFile = join(dir, "token");

    const stubStatus: StatusResult = {
      signedIn: true,
      inPortal: true,
      agencyName: "Al Ramlah Travels",
      currentUrl: "https://upsky.pk/package2/index.php",
      cdpUp: true,
      cdpPort: 9334,
      profileDir: dir,
      autoLoginConfigured: false,
      reauthenticated: false,
      checkedAtPkt: "2026-11-25 12:00:00 PKT",
    };

    const fakeCore: Core = {
      status: async () => stubStatus,
    };

    const owner = await startCoordinatorServer(fakeCore, {
      port: 0,
      tokenFile,
    });
    try {
      expect(owner.role).toBe("owner");

      const sibling = await startCoordinatorServer(fakeCore, {
        port: owner.port,
        tokenFile,
        probeRetries: 2,
      });
      expect(sibling.role).toBe("client");

      // Unauthenticated call must fail with 401
      const unauth = await fetch(
        `http://127.0.0.1:${owner.port}/api/status`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        },
      );
      expect(unauth.status).toBe(401);

      // Valid RemoteCore call succeeds with tokenFile
      const remote = new RemoteCore(owner.port, tokenFile);
      const proxied = await remote.status({ detailed: false });
      expect(proxied.agencyName).toBe("Al Ramlah Travels");
      expect(proxied.signedIn).toBe(true);
    } finally {
      await owner.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("hands back still_working + task_id when slow work exceeds patienceMs and resolves via waitForTasks", async () => {
    const tracker = new TaskTracker(60);

    const fast = await tracker.runPatient(
      "upsky_status",
      Promise.resolve({ ok: true }),
    );
    expect(fast).toEqual({ ok: true });

    const slowPromise = new Promise<{ count: number }>((resolve) => {
      setTimeout(() => resolve({ count: 77 }), 180);
    });

    const handoff = await tracker.runPatient("upsky_packages_search", slowPromise);
    expect(handoff).toMatchObject({ still_working: true });
    const taskId = (handoff as { task_id: string }).task_id;
    expect(taskId).toMatch(/^task-/);

    const waited = await tracker.waitForTasks([taskId], 5, 2_000);
    expect(waited.finished).toBe(true);
    expect(waited.tasks[0]).toMatchObject({
      task_id: taskId,
      status: "done",
      result: { count: 77 },
    });
  });
});
