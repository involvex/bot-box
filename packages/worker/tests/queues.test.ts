import { beforeEach, describe, expect, test } from "bun:test";
import worker, { resetMemoryTasks, type Env } from "../src/index.ts";

type TaskRow = {
  id: string;
  agent_id: string;
  status: string;
  detail: string;
  team_id: string;
  created_at: string;
  updated_at: string;
};

function store() {
  return { tasks: [] as TaskRow[] };
}

describe("POST /v1/queues/:id/approve|reject", () => {
  beforeEach(() => {
    resetMemoryTasks();
  });

  test("forwards approve to the runner", async () => {
    const forwarded: string[] = [];
    const env = fakeEnv(forwarded, 200);
    const res = await worker.fetch(
      new Request("https://worker.test/v1/queues/perm_1/approve", { method: "POST", body: "{}" }),
      env,
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, taskId: "perm_1", status: "approved" });
    expect(JSON.parse(forwarded[0]!)).toEqual({ kind: "queue_approve", taskId: "perm_1" });
  });

  test("forwards reject to the runner", async () => {
    const forwarded: string[] = [];
    const env = fakeEnv(forwarded, 200);
    const res = await worker.fetch(
      new Request("https://worker.test/v1/queues/perm_2/reject", { method: "POST", body: "{}" }),
      env,
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, taskId: "perm_2", status: "rejected" });
    expect(JSON.parse(forwarded[0]!)).toEqual({ kind: "queue_reject", taskId: "perm_2" });
  });

  test("returns 503 when the runner is down", async () => {
    const env = fakeEnv([], 503);
    const res = await worker.fetch(
      new Request("https://worker.test/v1/queues/perm_1/approve", { method: "POST", body: "{}" }),
      env,
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "runner_unavailable" });
  });
});

describe("GET /v1/queues", () => {
  beforeEach(() => {
    resetMemoryTasks();
  });

  test("lists pending tasks for the selected team", async () => {
    const s = store();
    const env = d1Env(s);
    const created = await worker.fetch(
      new Request("https://worker.test/v1/queues", {
        method: "POST",
        body: JSON.stringify({ agentId: "agent_1", detail: "bash", teamId: "ops" }),
      }),
      env,
    );
    expect(created.status).toBe(201);
    const event = (await created.json()) as { taskId: string };

    await worker.fetch(
      new Request("https://worker.test/v1/queues", {
        method: "POST",
        body: JSON.stringify({ agentId: "agent_2", detail: "edit", teamId: "global" }),
      }),
      env,
    );

    const listed = await worker.fetch(
      new Request("https://worker.test/v1/queues?status=pending&teamId=ops"),
      env,
    );
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as {
      items: Array<{ taskId: string; status: string; detail: string; teamId: string }>;
    };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.taskId).toBe(event.taskId);
    expect(body.items[0]?.status).toBe("pending");
    expect(body.items[0]?.detail).toBe("bash");
    expect(body.items[0]?.teamId).toBe("ops");
  });

  test("hides approved items when filtering pending", async () => {
    const s = store();
    const env = d1Env(s, 200);
    const created = await worker.fetch(
      new Request("https://worker.test/v1/queues", {
        method: "POST",
        body: JSON.stringify({ agentId: "agent_1", detail: "bash" }),
      }),
      env,
    );
    const event = (await created.json()) as { taskId: string };
    const approved = await worker.fetch(
      new Request(`https://worker.test/v1/queues/${event.taskId}/approve`, {
        method: "POST",
        body: "{}",
      }),
      env,
    );
    expect(approved.status).toBe(202);

    const pending = await worker.fetch(
      new Request("https://worker.test/v1/queues?status=pending"),
      env,
    );
    const pendingBody = (await pending.json()) as { items: unknown[] };
    expect(pendingBody.items).toHaveLength(0);

    const all = await worker.fetch(new Request("https://worker.test/v1/queues"), env);
    const allBody = (await all.json()) as { items: Array<{ status: string }> };
    expect(allBody.items).toHaveLength(1);
    expect(allBody.items[0]?.status).toBe("approved");
  });

  test("rejects an invalid teamId or status", async () => {
    const env = d1Env(store());
    const badTeam = await worker.fetch(
      new Request("https://worker.test/v1/queues?teamId=../evil"),
      env,
    );
    expect(badTeam.status).toBe(400);
    const badStatus = await worker.fetch(
      new Request("https://worker.test/v1/queues?status=nope"),
      env,
    );
    expect(badStatus.status).toBe(400);
  });
});

function fakeEnv(forwarded: string[], forwardStatus: number): Env {
  return {
    DB: {
      prepare() {
        throw new Error("no d1");
      },
    },
    SESSION_HUB: hub(forwarded, forwardStatus),
  } as unknown as Env;
}

function d1Env(s: ReturnType<typeof store>, forwardStatus = 200): Env {
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              if (sql.includes("INSERT INTO tasks")) {
                const id = String(args[0]);
                const existing = s.tasks.find((row) => row.id === id);
                if (existing) {
                  existing.status = String(args[2]);
                  existing.detail = String(args[3]);
                  existing.team_id = String(args[4]);
                  existing.updated_at = String(args[6]);
                } else {
                  s.tasks.push({
                    id,
                    agent_id: String(args[1]),
                    status: String(args[2]),
                    detail: String(args[3]),
                    team_id: String(args[4]),
                    created_at: String(args[5]),
                    updated_at: String(args[6]),
                  });
                }
              }
              if (sql.includes("UPDATE tasks SET status")) {
                const row = s.tasks.find((item) => item.id === String(args[2]));
                if (row) {
                  row.status = String(args[0]);
                  row.updated_at = String(args[1]);
                }
              }
              return { success: true };
            },
            async all<T>() {
              if (!sql.includes("FROM tasks")) return { results: [] as T[] };
              const teamId = String(args[0]);
              const hasStatus = sql.includes("AND status = ?");
              const status = hasStatus ? String(args[1]) : "";
              const limit = Number(args[hasStatus ? 2 : 1] ?? 50);
              const results = s.tasks
                .filter((row) => row.team_id === teamId && (!status || row.status === status))
                .slice()
                .sort((a, b) => b.created_at.localeCompare(a.created_at))
                .slice(0, limit);
              return { results: results as T[] };
            },
          };
        },
      };
    },
  } as unknown as D1Database;

  return {
    DB: db,
    SESSION_HUB: hub([], forwardStatus),
  } as unknown as Env;
}

function hub(forwarded: string[], forwardStatus: number) {
  return {
    idFromName() {
      return "global";
    },
    get() {
      return {
        fetch: async (input: Request | string, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input.url;
          if (url.includes("/runner/forward")) {
            const body = init?.body ?? (typeof input === "string" ? "" : await input.text());
            forwarded.push(String(body));
            return new Response(JSON.stringify({ ok: true }), { status: forwardStatus });
          }
          return new Response(JSON.stringify({ ok: true }));
        },
      };
    },
  };
}
