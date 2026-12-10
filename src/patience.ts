import { randomUUID } from "node:crypto";

export interface TrackedTask {
  task_id: string;
  tool: string;
  started: string;
  status: "running" | "done" | "failed";
  result?: unknown;
  error?: string;
}

export interface TaskTrackerOptions {
  maxCompleted?: number;
  completedTtlMs?: number;
  nowFn?: () => number;
}

const DEFAULT_MAX_COMPLETED_TASKS = 50;
const DEFAULT_COMPLETED_TTL_MS = 15 * 60 * 1_000;

export class TaskTracker {
  private readonly tasks = new Map<string, TrackedTask>();
  private readonly completedAtMs = new Map<string, number>();
  private readonly maxCompleted: number;
  private readonly completedTtlMs: number;
  private readonly nowFn: () => number;

  constructor(
    private readonly patienceMs: number = 45_000,
    options?: TaskTrackerOptions,
  ) {
    this.maxCompleted = Math.max(
      1,
      options?.maxCompleted ?? DEFAULT_MAX_COMPLETED_TASKS,
    );
    this.completedTtlMs = Math.max(
      1,
      options?.completedTtlMs ?? DEFAULT_COMPLETED_TTL_MS,
    );
    this.nowFn = options?.nowFn ?? Date.now;
  }

  private pruneCompletedTasks(): void {
    const now = this.nowFn();
    for (const [id, doneAt] of this.completedAtMs.entries()) {
      const task = this.tasks.get(id);
      if (!task || task.status === "running") {
        this.completedAtMs.delete(id);
        continue;
      }
      if (now - doneAt >= this.completedTtlMs) {
        this.tasks.delete(id);
        this.completedAtMs.delete(id);
      }
    }

    while (this.completedAtMs.size > this.maxCompleted) {
      const oldest = this.completedAtMs.keys().next().value;
      if (!oldest) break;
      this.completedAtMs.delete(oldest);
      this.tasks.delete(oldest);
    }
  }

  listSummaries(): Omit<TrackedTask, "result">[] {
    this.pruneCompletedTasks();
    return [...this.tasks.values()].map(({ result: _result, ...rest }) => rest);
  }

  async runPatient<T>(tool: string, work: Promise<T>): Promise<T | {
    still_working: true;
    task_id: string;
    note: string;
  }> {
    this.pruneCompletedTasks();
    const task: TrackedTask = {
      task_id: `task-${randomUUID().slice(0, 8)}`,
      tool,
      started: new Date(this.nowFn()).toISOString(),
      status: "running",
    };

    const settled = work.then(
      (result) => {
        task.status = "done";
        task.result = result;
        if (this.tasks.has(task.task_id)) {
          this.completedAtMs.set(task.task_id, this.nowFn());
          this.pruneCompletedTasks();
        }
      },
      (err: unknown) => {
        task.status = "failed";
        task.error = err instanceof Error ? err.message : String(err);
        if (this.tasks.has(task.task_id)) {
          this.completedAtMs.set(task.task_id, this.nowFn());
          this.pruneCompletedTasks();
        }
      },
    );

    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), this.patienceMs);
    });

    const winner = await Promise.race([
      settled.then(() => "settled" as const),
      late,
    ]);
    if (timer) clearTimeout(timer);

    if (winner === "settled") {
      return work;
    }

    this.tasks.set(task.task_id, task);
    if (task.status !== "running") {
      this.completedAtMs.set(task.task_id, this.nowFn());
      this.pruneCompletedTasks();
    }
    return {
      still_working: true,
      task_id: task.task_id,
      note: `UpSky portal call is still working. Call upsky_wait with task_ids ["${task.task_id}"] to collect the result; do not repeat ${tool}.`,
    };
  }

  async waitForTasks(
    taskIds: string[] | undefined,
    timeoutSeconds: number,
    maxWaitMs: number = Math.max(1_000, this.patienceMs - 5_000),
  ): Promise<{
    finished: boolean;
    tasks: (TrackedTask | { task_id: string; status: "unknown"; note: string })[];
  }> {
    this.pruneCompletedTasks();
    const ids =
      taskIds && taskIds.length > 0
        ? taskIds
        : [...this.tasks.keys()];

    const deadline = Date.now() + Math.min(timeoutSeconds * 1_000, maxWaitMs);
    while (
      Date.now() < deadline &&
      ids.some((id) => this.tasks.get(id)?.status === "running")
    ) {
      await new Promise((r) => setTimeout(r, 200));
    }

    const resolved = ids.map((id) => {
      const found = this.tasks.get(id);
      if (found) {
        if (found.status !== "running") {
          // Touch LRU recency order on read
          this.completedAtMs.delete(id);
          this.completedAtMs.set(id, this.nowFn());
        }
        return found;
      }
      return {
        task_id: id,
        status: "unknown" as const,
        note: "This upsky-mcp process restarted since that task_id was issued (or completed task expired).",
      };
    });
    const finished = resolved.every((t) => t.status !== "running");
    return { finished, tasks: resolved };
  }
}
