/** Approval queue rows persisted in D1 `tasks` (and memory when D1 is unbound). */

import type { QueueStatus, QueueStatusEvent } from "@botbox/protocol";

export type QueueTask = {
  taskId: string;
  agentId: string;
  status: string;
  detail: string;
  teamId: string;
  createdAt: string;
  updatedAt: string;
};

const QUEUE_STATUSES = new Set<string>([
  "pending",
  "approved",
  "running",
  "done",
  "failed",
  "rejected",
]);

/** In-memory fallback when D1 is unbound (unit tests). */
export const MEMORY_TASKS: QueueTask[] = [];

export function resetMemoryTasks(): void {
  MEMORY_TASKS.length = 0;
}

export function isQueueStatus(value: string): value is QueueStatus {
  return QUEUE_STATUSES.has(value);
}

export function clampQueueLimit(raw: string | null): number {
  const n = Number(raw ?? 50);
  if (!Number.isFinite(n)) return 50;
  return Math.min(200, Math.max(1, Math.floor(n)));
}

export function taskFromRow(row: Record<string, unknown>): QueueTask {
  return {
    taskId: String(row.taskId ?? row.id ?? ""),
    agentId: String(row.agentId ?? row.agent_id ?? ""),
    status: String(row.status ?? ""),
    detail: String(row.detail ?? ""),
    teamId: String(row.teamId ?? row.team_id ?? "global"),
    createdAt: String(row.createdAt ?? row.created_at ?? ""),
    updatedAt: String(row.updatedAt ?? row.updated_at ?? ""),
  };
}

export function rememberTask(task: QueueTask): void {
  const index = MEMORY_TASKS.findIndex((row) => row.taskId === task.taskId);
  if (index >= 0) {
    MEMORY_TASKS[index] = {
      ...task,
      createdAt: MEMORY_TASKS[index]!.createdAt || task.createdAt,
    };
  } else {
    MEMORY_TASKS.push(task);
  }
}

export function listMemoryTasks(opts: {
  teamId: string;
  status?: string;
  limit: number;
}): QueueTask[] {
  return MEMORY_TASKS.filter((row) => {
    if (row.teamId !== opts.teamId) return false;
    if (opts.status && row.status !== opts.status) return false;
    return true;
  })
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, opts.limit);
}

export function setMemoryTaskStatus(taskId: string, status: string, now: string): void {
  const row = MEMORY_TASKS.find((item) => item.taskId === taskId);
  if (row) {
    row.status = status;
    row.updatedAt = now;
  }
}

export async function persistQueueStatus(
  db: D1Database | undefined,
  event: Pick<QueueStatusEvent, "taskId" | "agentId" | "status" | "detail">,
  teamId: string,
  now = new Date().toISOString(),
): Promise<void> {
  const task: QueueTask = {
    taskId: event.taskId,
    agentId: event.agentId,
    status: event.status,
    detail: event.detail ?? "",
    teamId,
    createdAt: now,
    updatedAt: now,
  };
  rememberTask(task);
  if (!db) return;
  try {
    await db
      .prepare(
        `INSERT INTO tasks (id, agent_id, status, detail, team_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status,
           detail = excluded.detail,
           team_id = excluded.team_id,
           updated_at = excluded.updated_at`,
      )
      .bind(task.taskId, task.agentId, task.status, task.detail, task.teamId, now, now)
      .run();
  } catch {
    /* D1 unbound or migration pending */
  }
}

export async function updateQueueTaskStatus(
  db: D1Database | undefined,
  taskId: string,
  status: string,
  now = new Date().toISOString(),
): Promise<void> {
  setMemoryTaskStatus(taskId, status, now);
  if (!db) return;
  try {
    await db
      .prepare(`UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?`)
      .bind(status, now, taskId)
      .run();
  } catch {
    /* ok without D1 */
  }
}

export async function listQueueTasks(
  db: D1Database | undefined,
  opts: { teamId: string; status?: string; limit: number },
): Promise<QueueTask[]> {
  if (db) {
    try {
      const stmt = opts.status
        ? db
            .prepare(
              `SELECT id, agent_id, status, detail, team_id, created_at, updated_at
               FROM tasks
               WHERE team_id = ? AND status = ?
               ORDER BY created_at DESC LIMIT ?`,
            )
            .bind(opts.teamId, opts.status, opts.limit)
        : db
            .prepare(
              `SELECT id, agent_id, status, detail, team_id, created_at, updated_at
               FROM tasks
               WHERE team_id = ?
               ORDER BY created_at DESC LIMIT ?`,
            )
            .bind(opts.teamId, opts.limit);
      const { results } = await stmt.all<Record<string, unknown>>();
      return (results ?? []).map((row) => taskFromRow(row));
    } catch {
      /* D1 unbound or migration pending */
    }
  }
  return listMemoryTasks(opts);
}
